import { cachedQuery } from '@/lib/cached-query';
import { resolveDestination } from '@/lib/campaigns/links';
import { isHtml } from '@/lib/email/custom-html';
import {
  type BlockContent,
  EMAIL_IMAGE_URL_RE,
  type EventDetails,
} from '@/lib/email/journeys/schema';
import {
  fetchMomenceEvents,
  formatClockTime,
  formatZoneAbbrev,
  type MomenceEvent,
  SPECIAL_EVENT_TYPE,
  sessionTypeForTags,
  TIME_ZONE,
} from '@/lib/momence-events';
import { siteOrigin } from '@/lib/origins';
import {
  detailsOf,
  eventBlocksIn,
  eventKey,
  eventsByTag,
  type FilledEvents,
  fillEvents,
  isUnpicked,
} from './fill';

// The events an email can feature, from Momence, and what bringing an email's
// event blocks up to date finds: new details to show, or a reason the event
// shouldn't be promoted any more. Server-only.

const FEED_TTL_MS = 60_000;
/** A send waits on this; the details saved with the email stand in when it is slow. */
const FEED_TIMEOUT_MS = 8_000;

/**
 * Momence's calendar, briefly cached. Null when it can't be read. An empty one
 * counts as that too: Pyre always has sessions, and reading a hiccup as "every
 * event was cancelled" would stop newsletters.
 */
const feed = cachedQuery<MomenceEvent[]>(async () => {
  try {
    const events = await fetchMomenceEvents(AbortSignal.timeout(FEED_TIMEOUT_MS));
    return events.length > 0 ? events : null;
  } catch (error) {
    console.warn('[Email] Momence events not loaded:', error);
    return null;
  }
}, FEED_TTL_MS);

const isListed = (e: MomenceEvent) =>
  !e.isCancelled && !e.isDeleted && e.published !== false && e.type !== 'private';

const tagsOf = (e: MomenceEvent): string[] =>
  Array.isArray(e.tags) ? e.tags.filter((t): t is string => typeof t === 'string') : [];

function imageOf(event: MomenceEvent): string | undefined {
  if (!event.image1) return undefined;
  try {
    // Parentheses and quotes are legal in an address but not in ours.
    const url = new URL(event.image1).href.replace(
      /[()']/g,
      (c) => `%${c.charCodeAt(0).toString(16)}`
    );
    return EMAIL_IMAGE_URL_RE.test(url) && url.length <= 1000 ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Null for a row with no readable start time. */
export function toEventDetails(event: MomenceEvent): EventDetails | null {
  const start = new Date(event.dateTime);
  const id = Number(event.id);
  if (Number.isNaN(start.getTime()) || !Number.isInteger(id) || id <= 0) return null;
  const minutes = Number(event.duration);
  const end = minutes > 0 ? new Date(start.getTime() + minutes * 60_000) : null;
  const page = resolveDestination(siteOrigin(), 'event', String(id));
  if (!page.ok) return null;
  const imageUrl = imageOf(event);
  return {
    id,
    title: String(event.title ?? '').slice(0, 300),
    description: (event.description ?? '').slice(0, 10_000),
    startsAt: start.toISOString(),
    date: start.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      timeZone: TIME_ZONE,
    }),
    time: `${formatClockTime(start)}${end ? ` – ${formatClockTime(end)}` : ''} ${formatZoneAbbrev(start)}`,
    location: (event.location || 'Pyre Sauna').slice(0, 300),
    url: page.url,
    ...(imageUrl && { imageUrl }),
  };
}

/** Slots this close together are one stretch: time to turn the room over between them. */
const SLOT_GAP_MS = 60 * 60_000;

function inWords(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  const count = (n: number, unit: string) => (n > 0 ? [`${n} ${unit}${n === 1 ? '' : 's'}`] : []);
  return [...count(Math.floor(minutes / 60), 'hour'), ...count(minutes % 60, 'minute')].join(' ');
}

/**
 * The event's hours that day across every slot of it on the schedule: four
 * one-hour slots from 4 read "4:00 PM – 8:00 PM EST", "4 hours". Slots far
 * apart stay separate, and the length leaves the time between them out.
 */
function withHours(details: EventDetails, events: readonly MomenceEvent[]): EventDetails {
  const dayOf = (at: Date) => at.toLocaleDateString('en-CA', { timeZone: TIME_ZONE });
  const key = eventKey(details.title);
  const day = dayOf(new Date(details.startsAt));
  const slots = events
    .flatMap((e) => {
      const start = new Date(e.dateTime);
      const minutes = Number(e.duration);
      return !Number.isNaN(start.getTime()) &&
        minutes > 0 &&
        isListed(e) &&
        eventKey(String(e.title ?? '')) === key &&
        dayOf(start) === day
        ? [{ start: start.getTime(), end: start.getTime() + minutes * 60_000 }]
        : [];
    })
    .sort((a, b) => a.start - b.start);
  const stretches: { start: number; end: number }[] = [];
  for (const slot of slots) {
    const last = stretches.at(-1);
    if (last && slot.start - last.end <= SLOT_GAP_MS) last.end = Math.max(last.end, slot.end);
    else stretches.push({ ...slot });
  }
  if (stretches.length === 0) return details;
  const clock = (ms: number) => formatClockTime(new Date(ms));
  const ranges = stretches.map(({ start, end }) => `${clock(start)} – ${clock(end)}`);
  return {
    ...details,
    hours: `${ranges.join(', ')} ${formatZoneAbbrev(new Date(details.startsAt))}`.slice(0, 300),
    duration: inWords(stretches.reduce((sum, { start, end }) => sum + end - start, 0)),
  };
}

/** One event to choose from: what the block will hold, and what helps pick it. */
export interface EmailEventOption {
  details: EventDetails;
  tags: string[];
  /** Tagged as a special event in Momence, not a regular session. */
  special: boolean;
  /** Null when Momence doesn't say. */
  spotsLeft: number | null;
}

/** Public events still to come, special events first, each soonest first. Null when Momence can't be read. */
export async function listEmailEvents(now = new Date()): Promise<EmailEventOption[] | null> {
  const events = await feed.get();
  if (!events) return null;
  return events
    .flatMap((event): EmailEventOption[] => {
      const details = isListed(event) ? toEventDetails(event) : null;
      if (!details || Date.parse(details.startsAt) <= now.getTime()) return [];
      const tags = tagsOf(event);
      return [
        {
          details: withHours(details, events),
          tags,
          special: sessionTypeForTags(tags) === SPECIAL_EVENT_TYPE,
          spotsLeft: typeof event.spotsRemaining === 'number' ? event.spotsRemaining : null,
        },
      ];
    })
    .sort(
      (a, b) =>
        Number(b.special) - Number(a.special) ||
        a.details.startsAt.localeCompare(b.details.startsAt)
    );
}

const blockName = (content: BlockContent, index: number) =>
  isHtml(content) ? 'The event' : `Block ${index + 1} (event)`;

export interface EventProblem {
  /** The block's place in the content. */
  index: number;
  /** started: under way or over. unlisted: cancelled, deleted, unpublished or private. unknown: no details to show. */
  reason: 'started' | 'unlisted' | 'unknown';
  message: string;
}

/**
 * The content with each event block's details as Momence has them now, and what
 * is wrong with any event as of `at` (when the email goes out). When Momence
 * can't be read, the details saved with the block stand.
 *
 * A block that goes by tag gets the next events with one, each once however
 * often it runs, skipping any the email already features. Finding none is not a problem: it is left out.
 */
export async function refreshEvents(
  content: BlockContent,
  { at = new Date() }: { at?: Date } = {}
): Promise<{ content: BlockContent; problems: EventProblem[] }> {
  const used = new Set(eventBlocksIn(content).map(({ index }) => index));
  if (!eventBlocksIn(content).some(({ block }) => !isUnpicked(block))) {
    return { content, problems: [] };
  }
  const events = await feed.get();
  const upcoming = await listEmailEvents(at);
  const problems: EventProblem[] = [];
  const featured = new Set(
    eventBlocksIn(content).flatMap(({ block: b }) => {
      if (b.tags || b.eventId === null) return [];
      const title = events?.find((e) => Number(e.id) === b.eventId)?.title ?? detailsOf(b)?.title;
      return title ? [eventKey(title)] : [];
    })
  );
  const blocks = content.blocks.map((block, index) => {
    if (block.type !== 'event' || !used.has(index) || isUnpicked(block)) return block;
    if (block.tags) {
      const found = upcoming
        ? eventsByTag(upcoming, block, featured)
        : (block.events ?? []).filter((e) => Date.parse(e.startsAt) > at.getTime());
      for (const e of found) featured.add(eventKey(e.title));
      return { ...block, events: found };
    }
    const live = events?.find((e) => Number(e.id) === block.eventId);
    const now = live && toEventDetails(live);
    const event = now && events ? withHours(now, events) : detailsOf(block);
    const name = event ? `"${event.title}"` : `event ${block.eventId}`;
    const problem = (reason: EventProblem['reason'], what: string) =>
      problems.push({ index, reason, message: `${blockName(content, index)}: ${name} ${what}` });

    if (event && Date.parse(event.startsAt) <= at.getTime()) {
      problem('started', 'will already have started when this goes out. Pick another event.');
    } else if (live ? !isListed(live) : events) {
      problem('unlisted', 'is not on the public schedule in Momence any more. Pick another event.');
    } else if (!event) {
      problem('unknown', "couldn't be looked up in Momence. Try again in a few minutes.");
    }
    return { ...block, event };
  });
  return { content: { ...content, blocks }, problems };
}

/**
 * A journey step's content with its events written in, as it would send now.
 * Journeys run for months, so an event that has started or been cancelled
 * drops out of the email rather than stopping it. `empty` names the blocks
 * that found no event by tag.
 */
export async function fillJourneyEvents(
  content: BlockContent,
  { samples = false }: { samples?: boolean } = {}
): Promise<FilledEvents & { problems: EventProblem[]; empty: string[] }> {
  const { content: fresh, problems } = await refreshEvents(content);
  const empty = eventBlocksIn(fresh).flatMap(({ block: b, index }) =>
    b.tags?.length && !b.events?.length
      ? [`${blockName(fresh, index)}: no upcoming event is tagged ${b.tags.join(' or ')}.`]
      : []
  );
  const dropped = new Set(problems.map((p) => p.index));
  // In custom HTML only the first event counts, so no other takes its place.
  const none = isHtml(fresh) && dropped.size > 0;
  const blocks = fresh.blocks.filter((b, i) => !dropped.has(i) && !(none && b.type === 'event'));
  return { ...fillEvents({ ...fresh, blocks }, { samples }), problems, empty };
}
