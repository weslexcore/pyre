import { escapeEmailHtml, isHtml } from '@/lib/email/custom-html';
import {
  contentTokens,
  EVENT_FIELDS,
  type EventFieldKey,
  encodeForAddress,
  inAddress,
  isEventFieldKey,
  TOKEN_RE,
} from '@/lib/email/journeys/merge-fields';
import type {
  BlockContent,
  EmailBlock,
  EventBlock,
  EventDetails,
} from '@/lib/email/journeys/schema';
import { isPlain, markdownToPlain } from '@/lib/email/plain-text';
import { markdownFills } from '@/lib/email/templates/markdown';

// Event blocks and {{event...}} fields, turned into the ordinary blocks and
// words an email is drawn from. Runs before the per-person fields are filled,
// so an event's button is tracked, and its text drawn, like any other. Works
// from the details held in each block; ./source brings those up to date.
// Pure, so the editor can use it too.

type EventValues = Record<EventFieldKey, string>;

/** The details for the event the block names; none if they are for another one. */
export function detailsOf(block: EventBlock): EventDetails | undefined {
  return block.event && block.event.id === block.eventId ? block.event : undefined;
}

/** Every event the block shows, in order: the one picked, or those found by tag. */
export function eventsOf(block: EventBlock): EventDetails[] {
  if (block.tags) return block.tags.length > 0 ? (block.events ?? []) : [];
  const event = detailsOf(block);
  return event ? [event] : [];
}

/** True until someone says which event, or which tags, the block is for. */
export const isUnpicked = (block: EventBlock) =>
  block.tags ? block.tags.length === 0 : block.eventId === null;

const tagKey = (tag: string) => tag.trim().toLowerCase();

/**
 * What makes two rows of the schedule the same event at different times.
 * Momence gives each time its own id, so it goes by the title.
 */
export const eventKey = (title: string) => title.trim().replace(/\s+/g, ' ').toLowerCase();

/** Other days named before the rest are only counted. */
const MORE_DATES_SHOWN = 4;

/** Its hours that day, or just its own time when they were never worked out. */
const hoursOf = (event: EventDetails) => event.hours ?? event.time;

/** "Also Friday, January 9, 4:00 PM – 8:00 PM EST; Saturday, January 10, ...; and 3 more". */
function moreDates(soonest: EventDetails, others: readonly EventDetails[]): string {
  const days = new Map<string, string>();
  for (const event of others) {
    if (event.date !== soonest.date && !days.has(event.date)) days.set(event.date, hoursOf(event));
  }
  const parts = [...days].slice(0, MORE_DATES_SHOWN).map(([date, hours]) => `${date}, ${hours}`);
  if (days.size > MORE_DATES_SHOWN) parts.push(`and ${days.size - MORE_DATES_SHOWN} more`);
  return parts.length > 0 ? `Also ${parts.join('; ')}` : '';
}

/**
 * The next events with any of the block's tags, leaving out `taken` ones
 * (eventKey). Each is there once, at its soonest slot, with its other days.
 */
export function eventsByTag(
  upcoming: readonly { details: EventDetails; tags: readonly string[] }[],
  { tags, limit }: Pick<EventBlock, 'tags' | 'limit'>,
  taken: ReadonlySet<string> = new Set()
): EventDetails[] {
  const wanted = new Set((tags ?? []).map(tagKey));
  const times = new Map<string, EventDetails[]>();
  const matching = upcoming
    .filter((e) => e.tags.some((tag) => wanted.has(tagKey(tag))))
    .map((e) => e.details)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  for (const event of matching) {
    const key = eventKey(event.title);
    if (!taken.has(key)) times.set(key, [...(times.get(key) ?? []), event]);
  }
  return [...times.values()].slice(0, limit).map(([soonest, ...others]) => {
    const more = moreDates(soonest, others);
    return more ? { ...soonest, moreDates: more } : soonest;
  });
}

/**
 * The event blocks an email draws on, with their places in it. Custom HTML
 * doesn't show its blocks, but the first event among them fills its fields.
 */
export function eventBlocksIn(content: BlockContent): { index: number; block: EventBlock }[] {
  const all = content.blocks.flatMap((block, index) =>
    block.type === 'event' ? [{ index, block }] : []
  );
  if (!isHtml(content)) return all;
  return contentTokens(content).some(({ key }) => isEventFieldKey(key)) ? all.slice(0, 1) : [];
}

export const hasEventBlocks = (content: BlockContent): boolean => eventBlocksIn(content).length > 0;

/**
 * Text from Momence, safe to put in an email that still has fields to fill:
 * a description with "{{firstName}}" typed in it must not become one.
 */
const clean = (text: string) => text.replace(/[{}]/g, '').replace(/\r\n?/g, '\n').trim();

function valuesOf(event: EventDetails): EventValues {
  return {
    eventTitle: clean(event.title),
    eventDate: clean(event.date),
    eventTime: clean(event.time),
    eventHours: clean(hoursOf(event)),
    eventDuration: clean(event.duration ?? ''),
    eventMoreDates: clean(event.moreDates ?? ''),
    eventLocation: clean(event.location),
    eventDescription: clean(event.description),
    eventLink: event.url,
    eventImage: event.imageUrl ?? '',
  };
}

const NO_VALUES = Object.fromEntries(
  Object.keys(EVENT_FIELDS).map((key) => [key, ''])
) as EventValues;

const SAMPLE_VALUES = Object.fromEntries(
  Object.entries(EVENT_FIELDS).map(([key, field]) => [key, field.sample])
) as EventValues;

function replaceFields(
  text: string,
  values: EventValues,
  write: (key: EventFieldKey, value: string, before: string) => string,
  /** The whole text is an address. */
  isAddress = false
): string {
  return text.replace(TOKEN_RE, (token, key: string, fallback: string | undefined, at: number) => {
    if (!isEventFieldKey(key)) return token;
    const before = text.slice(0, at);
    if (inAddress(before, isAddress)) return encodeForAddress(values[key] || (fallback ?? ''));
    return values[key] ? write(key, values[key], before) : (fallback ?? '').trim();
  });
}

export interface FilledEvents {
  /** No event blocks left, and every event field filled that has an event to fill it. */
  content: BlockContent;
  /** Values held out of the Markdown (lib/email/templates/markdown), for the template's `fills`. */
  fills: string[];
}

/**
 * The content with its events written in: a block found by tag is repeated for
 * each. A block with no event, or no details for it, is left out; with
 * `samples` (previews) an unpicked one shows made-up details instead, so its
 * layout can be judged. When no block has an event, the fields outside them
 * stay as they are, so a journey can use their fallback or skip the step; with
 * `fallbacks` they are given their fallback here.
 */
export function fillEvents(
  content: BlockContent,
  { samples = false, fallbacks = false }: { samples?: boolean; fallbacks?: boolean } = {}
): FilledEvents {
  const fromMarkdown = markdownFills();
  const fills = fromMarkdown.values;
  // A plain text email is never read as Markdown, so its values go straight in.
  const isText = isPlain(content);
  const hold = isText ? (value: string) => value : fromMarkdown.hold;
  const plain = (text: string, values: EventValues) =>
    replaceFields(text, values, (_, value) => value.replace(/\s+/g, ' '));
  const address = (text: string, values: EventValues) =>
    replaceFields(text, values, (_, value) => value, true);
  // Paragraphs keep their breaks, except inside a tag (an image's alt text).
  const markup = (text: string, values: EventValues) =>
    replaceFields(text, values, (_, value, before) =>
      escapeEmailHtml(value).replace(
        /\s*\n\s*/g,
        before.lastIndexOf('<') > before.lastIndexOf('>') ? ' ' : '<br>'
      )
    );
  // Held out of the Markdown so a title reads as written, except the link,
  // which should work as one. A description keeps its paragraphs.
  const markdown = (text: string, values: EventValues) =>
    replaceFields(text, values, (key, value) => {
      if (key === 'eventLink') return value;
      return key === 'eventDescription'
        ? value
            .split(/\n\s*\n/)
            .map(hold)
            .join('\n\n')
        : hold(value);
    });
  const inline = (text: string, values: EventValues) =>
    replaceFields(text, values, (key, value) => (key === 'eventLink' ? value : hold(value)));

  const valuesFor = (block: EventBlock): EventValues[] =>
    samples && isUnpicked(block) ? [SAMPLE_VALUES] : eventsOf(block).map(valuesOf);

  const expand = (block: EventBlock, values: EventValues): EmailBlock[] => {
    const title = plain(block.title, values).trim();
    // A field with nothing to say leaves its line empty: close the gap.
    const text = markdown(isText ? markdownToPlain(block.text) : block.text, values)
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const label = plain(block.buttonLabel, values).trim();
    const out: EmailBlock[] = [];
    if (block.image && values.eventImage) {
      out.push({
        type: 'image',
        src: values.eventImage,
        alt: values.eventTitle.slice(0, 200),
        href: values.eventLink,
      });
    }
    if (title) out.push({ type: 'heading', text: title });
    if (text) out.push({ type: 'paragraph', text });
    if (label) {
      out.push({
        type: 'button',
        label,
        url: values.eventLink,
        color: block.buttonColor,
        style: 'filled',
        fullWidth: false,
      });
    }
    return out;
  };

  let first: EventValues | null = null;
  for (const { block } of eventBlocksIn(content)) first ??= valuesFor(block)[0] ?? null;
  if (fallbacks && hasEventBlocks(content)) first ??= NO_VALUES;

  const outside = (block: Exclude<EmailBlock, EventBlock>): EmailBlock => {
    if (!first) return block;
    const values = first;
    switch (block.type) {
      case 'heading':
        return { ...block, text: plain(block.text, values) };
      case 'paragraph':
        return { ...block, text: markdown(block.text, values) };
      case 'signoff':
        return { ...block, text: inline(block.text, values) };
      case 'list':
        return { ...block, items: block.items.map((item) => inline(item, values)) };
      case 'button':
        return {
          ...block,
          label: plain(block.label, values),
          url: address(block.url, values),
        };
      case 'image':
        return {
          ...block,
          src: address(block.src, values),
          alt: plain(block.alt, values),
          ...(block.href !== undefined && { href: address(block.href, values) }),
        };
      case 'divider':
        return block;
    }
  };

  if (isHtml(content)) {
    if (!first) return { content, fills: [] };
    return {
      content: {
        ...content,
        subject: plain(content.subject, first),
        preview: plain(content.preview, first),
        html: markup(content.html ?? '', first),
      },
      fills: [],
    };
  }

  return {
    content: {
      ...content,
      subject: first ? plain(content.subject, first) : content.subject,
      preview: first ? plain(content.preview, first) : content.preview,
      blocks: content.blocks.flatMap((b) =>
        b.type === 'event' ? valuesFor(b).flatMap((values) => expand(b, values)) : [outside(b)]
      ),
    },
    fills,
  };
}
