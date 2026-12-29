import { escapeEmailHtml, isHtml } from '@/lib/email/custom-html';
import type { EmailBlock } from './schema';

// Merge fields: {{firstName}} in a subject, paragraph, button or list item is
// filled from live Momence data at send time (sample values in the preview).
// {{field|fallback}} uses the fallback when the value is empty. A field with no
// fallback and no value makes the step skip rather than send a broken
// sentence ("your credits expire on ."). Pure — shared by the editor and the
// engine.

export const MERGE_FIELDS = {
  firstName: { label: 'First name', sample: 'Julien' },
  creditsLeft: { label: 'Credits left (number)', sample: '3' },
  creditsLabel: { label: 'Credits left ("3 credits")', sample: '3 credits' },
  creditsExpireOn: { label: 'Soonest credit expiry date', sample: 'November 2' },
  daysUntilCreditsExpire: { label: 'Days until credits expire', sample: '3' },
  introExpiresOn: { label: 'Intro offer expiry date', sample: 'October 27' },
  daysUntilIntroExpiry: { label: 'Days until intro expires', sample: '2' },
} as const;

/**
 * Fields an event fills in (lib/email/events/fill). Inside an event block they
 * are that block's event; anywhere else in the email (the subject, a text
 * block), the email's first event.
 */
export const EVENT_FIELDS = {
  eventTitle: { label: 'Title', sample: 'Full Moon Sauna' },
  eventDate: { label: 'Date', sample: 'Saturday, January 10' },
  eventHours: {
    label: 'Hours',
    help: 'From its first slot that day to the end of its last.',
    sample: '4:00 PM – 8:00 PM EST',
  },
  eventDuration: {
    label: 'Length',
    help: 'How long those hours come to.',
    sample: '4 hours',
  },
  eventTime: {
    label: 'Slot time',
    help: 'Only the one slot. For an event booked in several, use the hours.',
    sample: '4:00 PM – 5:00 PM EST',
  },
  eventMoreDates: {
    label: 'Other days',
    help: 'When else it runs, for events brought in by tag. Blank when there are no more days.',
    example: 'Also Sunday, January 11, 4:00 PM – 8:00 PM EST',
    sample: '',
  },
  eventLocation: { label: 'Location', sample: 'Pyre Sauna' },
  eventDescription: {
    label: 'Description',
    help: 'As written for the event in Momence.',
    sample: 'The description written for the event in Momence goes here.',
  },
  eventLink: {
    label: 'Link',
    help: "The event's page, where people book. Works in a link or button address.",
    sample: 'https://pyresauna.com/events',
  },
  eventImage: {
    label: 'Picture address',
    help: "For an image block's address.",
    sample: '',
  },
} as const satisfies Record<
  string,
  {
    label: string;
    /** What it says, where the name isn't enough. */
    help?: string;
    /** Shown in previews before an event is picked. */
    sample: string;
    /** Shown where the field is explained, when the sample is blank. */
    example?: string;
  }
>;

export type EventFieldKey = keyof typeof EVENT_FIELDS;
export const EVENT_FIELD_KEYS = Object.keys(EVENT_FIELDS) as EventFieldKey[];

export function isEventFieldKey(key: string): key is EventFieldKey {
  return (EVENT_FIELD_KEYS as string[]).includes(key);
}

export type MergeFieldKey = keyof typeof MERGE_FIELDS;
export type MergeValues = Partial<Record<MergeFieldKey, string>>;

export const MERGE_FIELD_KEYS = Object.keys(MERGE_FIELDS) as MergeFieldKey[];

export function sampleMergeValues(): MergeValues {
  return Object.fromEntries(MERGE_FIELD_KEYS.map((k) => [k, MERGE_FIELDS[k].sample]));
}

export const TOKEN_RE = /\{\{\s*([a-zA-Z]+)\s*(?:\|([^}]*))?\}\}/g;

export function isMergeFieldKey(key: string): key is MergeFieldKey {
  return key in MERGE_FIELDS;
}

/**
 * Values to fill in, by field name. Journeys fill MergeValues from Momence;
 * the coded templates moved into the database (lib/email/templates) fill
 * their own fields from each send's props.
 */
export type FieldValues = Readonly<Partial<Record<string, string>>>;

/**
 * A block as the fill and token helpers read it: an email block, or one these
 * helpers pass over untouched (a template's slot block, which has no text).
 */
type AnyBlock = EmailBlock | { type: string };

/** Content the helpers read: a subject, a preview line and blocks. */
export interface FillableContent<B extends AnyBlock = AnyBlock> {
  subject: string;
  preview: string;
  blocks: readonly B[];
  format?: string;
  html?: string;
}

/** Fields whose value is itself an address. */
const ADDRESS_KEYS = ['eventLink', 'eventImage'];

/**
 * Whether what follows `before` is part of an address: a link in Markdown, in
 * HTML or typed out. `field` is for an input that holds only an address. A
 * value put there is encoded, so a name with a space can't break the link.
 */
export function inAddress(before: string, field = false): boolean {
  const text = before.replace(TOKEN_RE, (_, key: string) =>
    ADDRESS_KEYS.includes(key) ? 'https://x' : 'x'
  );
  return field
    ? /^\s*(?:https?:\/\/[^\s/]|mailto:)/i.test(text)
    : /(?:(?:https?:\/\/|www\.)[^\s<>"')\]]+|mailto:[^\s<>"')\]]*|<(?:https?:\/\/|mailto:)[^<>\n]+)$/i.test(
        text
      );
}

/** Whether a field can go here in an address: anywhere past its start, which only an address can be. */
export const fitsAddress = (key: string, before: string): boolean =>
  ADDRESS_KEYS.includes(key) || inAddress(before, true);

/** A value as part of an address, with nothing left that Markdown or HTML would read. */
export const encodeForAddress = (value: string): string =>
  encodeURIComponent(value.replace(/\s+/g, ' ').trim()).replace(
    /[!'()*_~]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );

/** Field names used anywhere in a string. */
export function tokensIn(text: string): { key: string; hasFallback: boolean }[] {
  return [...text.matchAll(TOKEN_RE)].map((m) => ({ key: m[1], hasFallback: m[2] !== undefined }));
}

/**
 * The text with every {{field}} filled. `escapeValue` is applied to filled values
 * only (never to the text around them or a fallback the author wrote).
 * Inside an address both are encoded instead; `address` says the whole text is
 * one. A coded template's own fields are left alone there: some are addresses.
 */
export function fillText(
  text: string,
  values: FieldValues,
  missing: Set<string>,
  escapeValue?: (value: string) => string,
  address = false
): string {
  return text.replace(TOKEN_RE, (_, key: string, fallback: string | undefined, at: number) => {
    const encoded =
      (isMergeFieldKey(key) || isEventFieldKey(key)) && inAddress(text.slice(0, at), address);
    // biome-ignore lint/suspicious/noPrototypeBuiltins: the TS lib target predates Object.hasOwn
    const value = Object.prototype.hasOwnProperty.call(values, key)
      ? values[key]?.trim()
      : undefined;
    if (encoded && (value || fallback !== undefined)) {
      return encodeForAddress(value || (fallback ?? ''));
    }
    if (value) return escapeValue ? escapeValue(value) : value;
    if (fallback !== undefined) return fallback.trim();
    missing.add(key);
    return '';
  });
}

function blockStrings(anyBlock: AnyBlock): string[] {
  const block = anyBlock as EmailBlock;
  switch (block.type) {
    case 'heading':
    case 'paragraph':
    case 'signoff':
      return [block.text];
    case 'list':
      return block.items;
    case 'button':
      return [block.label, block.url];
    case 'image':
      return [block.src, block.alt, block.href ?? ''];
    case 'event':
      return [block.title, block.text, block.buttonLabel];
    default:
      return [];
  }
}

/**
 * Every string the email says, in order: subject, preview, then each block's.
 * A custom HTML email says its HTML, not the blocks it was before.
 */
export function contentStrings(content: FillableContent): string[] {
  if (isHtml(content)) return [content.subject, content.preview, content.html ?? ''];
  return [content.subject, content.preview, ...content.blocks.flatMap(blockStrings)];
}

/** Every token in the content, for save-time validation. */
export function contentTokens(content: FillableContent): { key: string; hasFallback: boolean }[] {
  return contentStrings(content).flatMap(tokensIn);
}

/**
 * Unknown field names — the editor refuses to save these. `known` is the
 * list of fields the content may use: the journey merge fields and the event
 * fields unless given.
 */
export function unknownTokens(
  content: FillableContent,
  known: readonly string[] = [...MERGE_FIELD_KEYS, ...EVENT_FIELD_KEYS]
): string[] {
  return [...new Set(contentTokens(content).map((t) => t.key))].filter((k) => !known.includes(k));
}

/** Fields this content needs from live data (used to skip loading what it doesn't). */
export function usedFields(content: FillableContent): Set<MergeFieldKey> {
  return new Set(
    contentTokens(content)
      .map((t) => t.key)
      .filter(isMergeFieldKey)
  );
}

/**
 * The content with every field filled, and the fields that had no value and
 * no fallback. `markdown` stands in for each value filled into Markdown text
 * (paragraphs, list items, sign-offs): templates hold the value out of the
 * Markdown so a name or a note reads as written (lib/email/templates/markdown).
 * Event blocks are passed over: fillEvents turns them into ordinary ones first.
 */
export function fillContent<C extends FillableContent>(
  content: C,
  values: FieldValues,
  options: { markdown?: (value: string) => string } = {}
): { content: C; missing: string[] } {
  const missing = new Set<string>();
  const fill = (s: string) => fillText(s, values, missing);
  const fillAddress = (s: string) => fillText(s, values, missing, undefined, true);
  const fillMarkdown = (s: string) => fillText(s, values, missing, options.markdown);
  if (isHtml(content)) {
    return {
      content: {
        ...content,
        subject: fill(content.subject),
        preview: fill(content.preview),
        html: fillText(content.html ?? '', values, missing, escapeEmailHtml),
      },
      missing: [...missing],
    };
  }
  const blocks = content.blocks.map((anyBlock) => {
    const block = anyBlock as EmailBlock;
    switch (block.type) {
      case 'heading':
        return { ...block, text: fill(block.text) };
      case 'paragraph':
      case 'signoff':
        return { ...block, text: fillMarkdown(block.text) };
      case 'list':
        return { ...block, items: block.items.map(fillMarkdown) };
      case 'button':
        return { ...block, label: fill(block.label), url: fillAddress(block.url) };
      case 'image':
        return {
          ...block,
          src: fillAddress(block.src),
          alt: fill(block.alt),
          ...(block.href !== undefined && { href: fillAddress(block.href) }),
        };
      default:
        return anyBlock;
    }
  });
  return {
    content: {
      ...content,
      subject: fill(content.subject),
      preview: fill(content.preview),
      blocks,
    } as C,
    missing: [...missing],
  };
}
