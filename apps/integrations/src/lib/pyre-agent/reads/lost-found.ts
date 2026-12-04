// What Pyre Agent reads of Lost & Found (/admin/lost-found), on behalf of the
// person in the conversation: the items guests left behind, where each one
// is kept, whose it is when we know, whether the guests who might own it were
// asked, the claim, the pickup, and the 30-day run to Furbish Thrift.
//
// Visibility is the page's own (api/admin/lost-found.ts): anyone granted
// /admin/lost-found reads the whole log, so there is no per-row filter — the
// floor staff who are asked at the desk are exactly who needs to search it.
// lost-found:manage only adds acts (emailing guests, recording donations),
// which this read does not do; it says whether the asker holds it.
//
// What never leaves: guest emails, member ids and claim tokens (the notices
// table is read for counts and the session names only), storage paths and
// signed photo URLs (a photo count and the item's dashboard link instead),
// and staff emails (display names). Free text is scrubbed of any address
// typed into it. Server-only; the shaping is pure so lost-found.test.ts pins
// it down without a database.

import { addDays, easternToUtc, todayEastern, utcToEastern } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, hasLostFoundManage, type PageAccess } from '@/components/admin/adminTools';
import type {
  LostFoundAttachmentRow,
  LostFoundEventRow,
  LostFoundItemRow,
  LostFoundNoticeRow,
} from '@/lib/db';
import { isUuid } from '@/lib/http/json';
import {
  CLAIM_STATUSES,
  CLOSED_STATUSES,
  DONATION_PARTNER,
  DONATION_WINDOW_DAYS,
  daysUntilDonation,
  isLostFoundStatus,
  type LostFoundStatus,
  ON_HAND_STATUSES,
  statusLabel,
} from '@/lib/lost-found/types';
import type { PeopleNames } from '@/lib/sops/names';
import { getPeopleNames } from '@/lib/sops/people';
import type { AgentRead, AgentReader, ReadError } from './types';

export const LOST_FOUND_HREF = '/admin/lost-found';
export const lostFoundItemUrl = (id: string): string => `${LOST_FOUND_HREF}/${id}`;

/** Rows a list returns by default, and at most. */
export const DEFAULT_LIMIT = 25;
export const MAX_LIMIT = 100;
/** Rows read before the word filter: the page's own list cap. */
export const SCAN_LIMIT = 300;
/** Longest window a found-date filter takes, in days. */
export const MAX_WINDOW_DAYS = 366;
/** Audit lines one full item carries, newest kept. */
const MAX_EVENTS = 30;
const MAX_QUERY = 100;
const TEXT_PREVIEW = 300;

// --- Input ---

/** The status filter: a group the page's tabs use, one status, or everything. */
export const STATUS_FILTERS = [
  'on_hand',
  'claims',
  'closed',
  'all',
  'unclaimed',
  'claim_pending',
  'claimed',
  'due_for_donation',
  'picked_up',
  'donated',
  'discarded',
] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

export interface LostFoundInput {
  /** One item in full, by its id (uuid) or case number (LF-2026-0001). */
  id: string | null;
  /** Words that must all appear in the title, description, storage spot or case number. */
  query: string[];
  status: StatusFilter;
  /** Found on or after / on or before these Eastern dates. */
  from: string | null;
  to: string | null;
  /**
   * The Furbish run: items still unclaimed (or already flagged) whose 30 days
   * are up by the end of this Eastern date.
   */
  donateBy: string | null;
  /** asked = at least one guest was emailed about it; not_asked = nobody yet. */
  asked: 'asked' | 'not_asked' | 'any';
  limit: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const REFERENCE_RE = /^LF-\d{4}-\d{1,6}$/i;

function isDate(value: unknown): value is string {
  return typeof value === 'string' && DATE_RE.test(value) && !Number.isNaN(Date.parse(value));
}

function str(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function limitOf(raw: unknown): number {
  const n = typeof raw === 'string' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n)
    ? Math.min(Math.max(Math.trunc(n), 1), MAX_LIMIT)
    : DEFAULT_LIMIT;
}

/** Search words, lowercased; a phrase's words must all match, in any order. */
export function queryWords(raw: unknown): string[] {
  return str(raw, MAX_QUERY)
    .toLowerCase()
    .split(/[^\p{L}\p{N}-]+/u)
    .filter((w) => w.length > 0)
    .slice(0, 8);
}

/** The model's input, defensively: anything unknown falls back to the default. */
export function parseLostFoundInput(input: Record<string, unknown>): LostFoundInput {
  const rawId = str(input.id ?? input.reference, 40);
  const id = REFERENCE_RE.test(rawId) ? rawId.toUpperCase() : isUuid(rawId) ? rawId : null;
  const query = queryWords(input.query);
  const donateBy = isDate(input.donateBy) ? input.donateBy : null;
  const rawStatus = str(input.status, 30).toLowerCase();
  // A search for a thing ("a black water bottle") should find it whether it is
  // still here or was handed back; a bare list means what is on the shelf.
  const status: StatusFilter = (STATUS_FILTERS as readonly string[]).includes(rawStatus)
    ? (rawStatus as StatusFilter)
    : query.length > 0
      ? 'all'
      : 'on_hand';
  let from = isDate(input.from) ? input.from : null;
  let to = isDate(input.to) ? input.to : null;
  if (from && to && from > to) [from, to] = [to, from];
  if (from && to && to > addDays(from, MAX_WINDOW_DAYS - 1))
    to = addDays(from, MAX_WINDOW_DAYS - 1);
  const asked = input.asked === 'asked' || input.asked === 'not_asked' ? input.asked : 'any';
  return { id, query, status, from, to, donateBy, asked, limit: limitOf(input.limit) };
}

/** The statuses a filter covers; null = every status. */
export function statusesFor(filter: StatusFilter): LostFoundStatus[] | null {
  switch (filter) {
    case 'all':
      return null;
    case 'on_hand':
      return ON_HAND_STATUSES;
    case 'claims':
      return CLAIM_STATUSES;
    case 'closed':
      return CLOSED_STATUSES;
    default:
      return isLostFoundStatus(filter) ? [filter] : null;
  }
}

/** The statuses the Furbish run picks from: nobody has spoken for it, and it is still here. */
const DONATABLE: LostFoundStatus[] = ['unclaimed', 'due_for_donation'];

// --- Shaping (pure) ---

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

/** Free text with any typed-in address taken out. */
export function scrub(text: string | null | undefined, max = TEXT_PREVIEW): string | null {
  if (!text) return null;
  const clean = text.replace(EMAIL_RE, '[email removed]').trim();
  if (!clean) return null;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** "2026-11-30 18:05" on the studio's clock. */
export function easternStamp(iso: string | null | undefined): string | null {
  if (!iso || Number.isNaN(Date.parse(iso))) return null;
  const { date, minutes } = utcToEastern(iso);
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${date} ${hh}:${mm}`;
}

function easternDay(iso: string | null | undefined): string | null {
  return iso && !Number.isNaN(Date.parse(iso)) ? utcToEastern(iso).date : null;
}

/** A staff member by roster name; never their address. */
function staffName(
  email: string | null | undefined,
  people: PeopleNames,
  fallback?: string | null
) {
  if (!email) return null;
  return people[email.trim().toLowerCase()] ?? scrub(fallback ?? null, 80) ?? 'a staff member';
}

/** Whether every query word appears in the item's searchable text. */
export function matchesQuery(item: LostFoundItemRow, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const haystack = [item.title, item.description, item.storage_location, item.reference]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return words.every((w) => haystack.includes(w));
}

/** Per-item counts read from the child tables: photos/videos, and guests asked. */
export interface ItemCounts {
  photos: Record<string, number>;
  asked: Record<string, number>;
}

/** One line per item for a list. */
export function itemSummary(
  item: LostFoundItemRow,
  counts: ItemCounts,
  people: PeopleNames,
  now: number
) {
  const donatable = (DONATABLE as string[]).includes(item.status);
  return {
    id: item.id,
    reference: item.reference,
    title: scrub(item.title, 120),
    status: statusLabel(item.status),
    found: easternStamp(item.found_at),
    keptAt: scrub(item.storage_location, 80),
    owner: item.owner_name
      ? `${scrub(item.owner_name, 80)}${item.owner_confirmed ? ' (they told us it is theirs)' : ' (thought to be theirs)'}`
      : null,
    claimedBy: item.claimed_by_name ? scrub(item.claimed_by_name, 80) : null,
    photos: counts.photos[item.id] ?? 0,
    guestsAsked: counts.asked[item.id] ?? 0,
    ...(donatable
      ? {
          donateOn: easternDay(item.donate_after),
          daysUntilDonation: daysUntilDonation(item.donate_after, now),
        }
      : {}),
    ...(item.status === 'picked_up' ? { pickedUp: easternDay(item.picked_up_at) } : {}),
    ...(item.status === 'donated' ? { donated: easternDay(item.donated_at) } : {}),
    loggedBy: staffName(item.logged_by, people, item.logged_by_name),
    url: lostFoundItemUrl(item.id),
  };
}

const ACTION_LABELS: Record<LostFoundEventRow['action'], string> = {
  created: 'Logged',
  updated: 'Edited',
  status_changed: 'Status changed',
  attachment_added: 'Photo added',
  attachment_removed: 'Photo removed',
  notified: 'Guests emailed',
  claim_received: 'Claim received',
  picked_up: 'Picked up',
  donated: 'Donated',
  discarded: 'Discarded',
  donation_due: `Due for ${DONATION_PARTNER}`,
};

function actorName(actor: string, people: PeopleNames): string {
  if (actor === 'guest') return 'a guest (claim link)';
  if (actor === 'cron') return 'the donation sweep';
  return staffName(actor, people) ?? 'a staff member';
}

/** One item in full: the list line plus who was asked, the claim, and the trail. */
export function itemDetail(
  item: LostFoundItemRow,
  attachments: readonly Pick<LostFoundAttachmentRow, 'kind'>[],
  notices: readonly Pick<
    LostFoundNoticeRow,
    'session_id' | 'session_name' | 'session_starts_at' | 'sent_at' | 'response'
  >[],
  events: readonly Pick<LostFoundEventRow, 'action' | 'actor' | 'note' | 'created_at'>[],
  people: PeopleNames,
  now: number
) {
  const photos = attachments.filter((a) => a.kind === 'photo').length;
  const videos = attachments.filter((a) => a.kind === 'video').length;
  const summary = itemSummary(
    item,
    { photos: { [item.id]: attachments.length }, asked: { [item.id]: notices.length } },
    people,
    now
  );

  // Who was asked, by session — the session's name and time, never a guest.
  const bySession = new Map<string, { session: string; startsAt: string | null; asked: number }>();
  let ownerAsked = 0;
  for (const n of notices) {
    if (!n.session_id) {
      ownerAsked += 1;
      continue;
    }
    const entry = bySession.get(n.session_id) ?? {
      session: scrub(n.session_name, 80) ?? 'a session',
      startsAt: easternStamp(n.session_starts_at),
      asked: 0,
    };
    entry.asked += 1;
    bySession.set(n.session_id, entry);
  }
  const lastSent =
    notices
      .map((n) => n.sent_at)
      .sort()
      .at(-1) ?? null;

  const trail = [...events]
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .slice(-MAX_EVENTS)
    .map((e) => ({
      what: ACTION_LABELS[e.action] ?? e.action,
      by: actorName(e.actor, people),
      at: easternStamp(e.created_at),
      ...(e.note ? { note: scrub(e.note, 200) } : {}),
    }));

  return {
    ...summary,
    description: scrub(item.description, 600),
    leftBetween: {
      from: easternStamp(item.left_window_start),
      to: easternStamp(item.left_window_end),
    },
    sessionsPicked: item.chosen_session_ids?.length ?? 0,
    media: { photos, videos, other: attachments.length - photos - videos },
    asked: {
      guests: notices.length,
      knownOwner: ownerAsked,
      sessions: [...bySession.values()],
      claimedIt: notices.filter((n) => n.response === 'claimed').length,
      saidNotMine: notices.filter((n) => n.response === 'not_mine').length,
      noReply: notices.filter((n) => !n.response).length,
      lastEmailed: easternStamp(lastSent),
    },
    claim: item.claimed_at
      ? { by: scrub(item.claimed_by_name, 80) ?? 'a guest', at: easternStamp(item.claimed_at) }
      : null,
    pickup: item.picked_up_at
      ? {
          at: easternStamp(item.picked_up_at),
          handedBackBy: staffName(item.picked_up_by, people),
          note: scrub(item.picked_up_note, 200),
        }
      : null,
    donation: item.donated_at
      ? { at: easternStamp(item.donated_at), recordedBy: staffName(item.donated_by, people) }
      : null,
    trail,
    ...(events.length > MAX_EVENTS ? { trailTruncated: true } : {}),
  };
}

/** The in-memory half of a list: the word and asked filters, then the limit. */
export function shapeList(
  rows: readonly LostFoundItemRow[],
  counts: ItemCounts,
  people: PeopleNames,
  input: LostFoundInput,
  now: number,
  scanFull: boolean
) {
  const matched = rows.filter((item) => {
    if (!matchesQuery(item, input.query)) return false;
    const asked = counts.asked[item.id] ?? 0;
    if (input.asked === 'asked' && asked === 0) return false;
    if (input.asked === 'not_asked' && asked > 0) return false;
    return true;
  });
  const shown = matched.slice(0, input.limit);
  return {
    count: matched.length,
    truncated: matched.length > shown.length || scanFull,
    items: shown.map((item) => itemSummary(item, counts, people, now)),
  };
}

// --- Reads ---

/** Ids → photo count, and ids → how many guests were emailed. */
async function loadCounts(db: SupabaseClient, ids: string[]): Promise<ItemCounts> {
  const photos: Record<string, number> = {};
  const asked: Record<string, number> = {};
  if (ids.length === 0) return { photos, asked };
  const [{ data: media, error: mediaError }, { data: notices, error: noticeError }] =
    await Promise.all([
      db.from('lost_found_attachments').select('item_id').in('item_id', ids),
      db.from('lost_found_notices').select('item_id').in('item_id', ids),
    ]);
  if (mediaError) throw new Error(mediaError.message);
  if (noticeError) throw new Error(noticeError.message);
  for (const row of (media ?? []) as { item_id: string }[]) {
    photos[row.item_id] = (photos[row.item_id] ?? 0) + 1;
  }
  for (const row of (notices ?? []) as { item_id: string }[]) {
    asked[row.item_id] = (asked[row.item_id] ?? 0) + 1;
  }
  return { photos, asked };
}

async function readOne(
  db: SupabaseClient,
  id: string,
  now: number
): Promise<Record<string, unknown> | ReadError> {
  let query = db.from('lost_found_items').select('*');
  query = isUuid(id) ? query.eq('id', id) : query.eq('reference', id);
  const { data, error } = await query.maybeSingle();
  if (error) throw new Error(error.message);
  const item = (data as LostFoundItemRow | null) ?? null;
  if (!item) return { error: `No lost & found item ${id}`, status: 404 };

  const [attachments, notices, events] = await Promise.all([
    db.from('lost_found_attachments').select('kind').eq('item_id', item.id),
    // Never the guest's address, name or member id: what session, when, and what they said.
    db
      .from('lost_found_notices')
      .select('session_id, session_name, session_starts_at, sent_at, response')
      .eq('item_id', item.id),
    db
      .from('lost_found_events')
      .select('action, actor, note, created_at')
      .eq('item_id', item.id)
      .order('created_at', { ascending: true }),
  ]);
  for (const r of [attachments, notices, events]) if (r.error) throw new Error(r.error.message);

  const eventRows = (events.data ?? []) as Pick<
    LostFoundEventRow,
    'action' | 'actor' | 'note' | 'created_at'
  >[];
  const people = await getPeopleNames(
    [item.logged_by, item.picked_up_by, item.donated_by, ...eventRows.map((e) => e.actor)].filter(
      (e): e is string => !!e && e.includes('@')
    )
  );
  return {
    item: itemDetail(
      item,
      (attachments.data ?? []) as Pick<LostFoundAttachmentRow, 'kind'>[],
      (notices.data ?? []) as Pick<
        LostFoundNoticeRow,
        'session_id' | 'session_name' | 'session_starts_at' | 'sent_at' | 'response'
      >[],
      eventRows,
      people,
      now
    ),
  };
}

export async function lostFoundForAgent(
  db: SupabaseClient,
  reader: AgentReader,
  raw: Record<string, unknown>
): Promise<Record<string, unknown> | ReadError> {
  const input = parseLostFoundInput(raw);
  const now = Date.now();
  const header = {
    today: todayEastern(),
    url: LOST_FOUND_HREF,
    canManage: hasLostFoundManage(reader.access),
    donation: `Unclaimed items go to ${DONATION_PARTNER} after ${DONATION_WINDOW_DAYS} days; someone with lost-found:manage records the drop-off.`,
  };
  if (input.id) {
    const one = await readOne(db, input.id, now);
    return 'error' in one ? one : { ...header, ...one };
  }

  let query = db
    .from('lost_found_items')
    .select('*')
    .order('found_at', { ascending: false })
    .limit(SCAN_LIMIT);
  const statuses = statusesFor(input.status);
  const allowed = input.donateBy
    ? (statuses ?? DONATABLE).filter((s) => DONATABLE.includes(s))
    : statuses;
  if (allowed) query = query.in('status', allowed);
  if (input.from) query = query.gte('found_at', easternToUtc(input.from, '00:00'));
  if (input.to) query = query.lt('found_at', easternToUtc(addDays(input.to, 1), '00:00'));
  if (input.donateBy) {
    query = query.lt('donate_after', easternToUtc(addDays(input.donateBy, 1), '00:00'));
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as LostFoundItemRow[];

  // Counts are needed for the "asked" filter, so they cover every candidate.
  const candidates = rows.filter((item) => matchesQuery(item, input.query));
  const counts = await loadCounts(
    db,
    candidates.map((i) => i.id)
  );
  const people = await getPeopleNames(candidates.map((i) => i.logged_by));
  const list = shapeList(candidates, counts, people, input, now, rows.length >= SCAN_LIMIT);
  return {
    ...header,
    filters: {
      status: input.status,
      ...(input.query.length ? { query: input.query.join(' ') } : {}),
      ...(input.from ? { from: input.from } : {}),
      ...(input.to ? { to: input.to } : {}),
      ...(input.donateBy ? { donateBy: input.donateBy } : {}),
      ...(input.asked !== 'any' ? { asked: input.asked } : {}),
    },
    ...list,
    ...(list.truncated
      ? { note: 'More items match; narrow by words, status or dates, or raise limit.' }
      : {}),
  };
}

export const LOST_FOUND_READ: AgentRead = {
  canRead: (access: PageAccess) => canViewPage(access, LOST_FOUND_HREF),
  noAccess:
    'This person does not hold the Lost & Found page, so the lost and found log is not theirs to see',
  read: lostFoundForAgent,
};
