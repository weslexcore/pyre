// The store behind the Subscribers view (/admin/subscribers): segments of the
// mailing list, and everyone on it or off it. Who a segment holds is worked out
// in Postgres each time (see the newsletter_segments migration). Server-only.

import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import { allRows, type Pageable } from '@/lib/all-rows';
import { isUuid } from '@/lib/http/json';
import type {
  AudienceCount,
  PeopleResponse,
  PeopleSort,
  PersonDto,
  PersonStatus,
  SegmentDto,
  SegmentOptions,
  SegmentPersonDto,
} from './api-types';
import { SEGMENT_LIMITS, type SegmentRules } from './segment-rules';

export const PEOPLE_PER_PAGE = 50;

export async function loadSegments(db: SupabaseClient): Promise<SegmentDto[]> {
  const { data, error } = await db.rpc('newsletter_segment_list');
  if (error) throw new Error(`Could not read the segments: ${error.message}`);
  type Row = Omit<SegmentDto, 'addedByHand'> & { added_by_hand: number };
  return ((data ?? []) as Row[]).map(({ added_by_hand, ...row }) => ({
    ...row,
    addedByHand: added_by_hand,
  }));
}

/** Every segment's name by id, removed ones too: a sent issue still names its segment. */
export async function loadSegmentNames(db: SupabaseClient): Promise<Record<string, string>> {
  const { data, error } = await db.from('newsletter_segments').select('id, name');
  if (error) throw new Error(`Could not read the segments: ${error.message}`);
  return Object.fromEntries((data ?? []).map((row) => [row.id as string, row.name as string]));
}

/** Whether an issue may be pointed at this segment: it exists and wasn't removed. */
export async function isLiveSegment(db: SupabaseClient, id: string): Promise<boolean> {
  const { data, error } = await db
    .from('newsletter_segments')
    .select('id')
    .eq('id', id)
    .is('archived_at', null)
    .maybeSingle();
  if (error) throw new Error(`Could not read the segment: ${error.message}`);
  return data !== null;
}

/**
 * Why a segment can't be changed (or removed) now, or null when it can. An
 * admin approved a scheduled send for the people it had then, so it stays as
 * it is until that issue has gone out or been unscheduled. Removing one is
 * also refused while a draft is pointed at it.
 */
export async function segmentInUse(
  db: SupabaseClient,
  id: string,
  change: 'edit' | 'remove'
): Promise<string | null> {
  const { data, error } = await db
    .from('newsletters')
    .select('status, subject:content->>subject')
    .eq('segment_id', id)
    .in('status', change === 'remove' ? ['draft', 'sending'] : ['sending'])
    .limit(1);
  if (error) throw new Error(`Could not check the segment's newsletters: ${error.message}`);
  const issue = data?.[0] as { status: string; subject: string | null } | undefined;
  if (!issue) return null;
  const subject = `"${issue.subject || 'Untitled'}"`;
  return issue.status === 'draft'
    ? `The draft ${subject} goes to this segment. Choose another audience for it first.`
    : `${subject} is scheduled or sending to this segment. Unschedule it first, or wait until it has gone out.`;
}

/** How many a set of rules matches, with those added by hand to `segmentId`. */
export async function audienceSize(
  db: SupabaseClient,
  rules: SegmentRules,
  segmentId: string | null
): Promise<AudienceCount> {
  const { data, error } = await db
    .rpc('newsletter_audience_size', { p_rules: rules, p_segment: segmentId })
    .single();
  if (error) throw new Error(`Could not count the segment: ${error.message}`);
  return data as AudienceCount;
}

/** Subscriber ids from a request, or null when they aren't a list of ids. */
export function readSubscriberIds(value: unknown): string[] | null {
  return Array.isArray(value) && value.length <= SEGMENT_LIMITS.addAtOnce && value.every(isUuid)
    ? [...new Set(value)]
    : null;
}

/** Adds people by hand; anyone already added stays as they were. Returns what went wrong, if anything. */
export async function addPeople(
  db: SupabaseClient,
  segmentId: string,
  subscriberIds: string[],
  actor: string
): Promise<PostgrestError | null> {
  if (subscriberIds.length === 0) return null;
  const { error } = await db.from('newsletter_segment_people').upsert(
    subscriberIds.map((id) => ({
      segment_id: segmentId,
      subscriber_id: id,
      added_by: actor,
    })),
    { onConflict: 'segment_id,subscriber_id', ignoreDuplicates: true }
  );
  return error;
}

/** The people added to a segment by hand, by email. */
export async function peopleAddedByHand(
  db: SupabaseClient,
  segmentId: string
): Promise<SegmentPersonDto[]> {
  const { data, error } = await db
    .from('newsletter_segment_people')
    .select('newsletter_subscribers!inner(id, email, first_name, last_name)')
    .eq('segment_id', segmentId)
    .order('newsletter_subscribers(email)')
    .limit(1000);
  if (error) throw new Error(`Could not read the segment: ${error.message}`);
  type Person = { id: string; email: string; first_name: string | null; last_name: string | null };
  return ((data ?? []) as unknown as { newsletter_subscribers: Person }[]).map(
    ({ newsletter_subscribers: p }) => ({ id: p.id, email: p.email, name: fullName(p) })
  );
}

function fullName(p: { first_name: string | null; last_name: string | null }): string {
  return [p.first_name, p.last_name].filter(Boolean).join(' ');
}

/** The table's columns, and what each sorts by. */
const SORT_COLUMNS = {
  firstName: 'first_key',
  lastName: 'last_key',
  email: 'email',
  phone: 'phone_key',
  joined: 'joined_at',
  source: 'source',
  lastContacted: 'last_contacted_at',
  status: 'status',
} as const satisfies Record<PeopleSort, string>;

export const isPeopleSort = (value: string): value is PeopleSort => value in SORT_COLUMNS;

export interface PeopleFilter {
  status: PersonStatus | null;
  segmentId: string | null;
  /** Every word of it has to be in the name, email, phone number or source. */
  search: string;
  sort: PeopleSort;
  descending: boolean;
  /** From 0. */
  page: number;
}

interface PersonRow {
  email: string;
  subscriber_id: string | null;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  source: string | null;
  joined_at: string | null;
  last_contacted_at: string | null;
  status: PersonStatus;
  left_reason: PersonDto['leftReason'];
  left_via: string | null;
  left_at: string | null;
}

const toPerson = (row: PersonRow): PersonDto => ({
  email: row.email,
  subscriberId: row.subscriber_id,
  firstName: row.first_name ?? '',
  lastName: row.last_name ?? '',
  phone: row.phone,
  source: row.source,
  joinedAt: row.joined_at,
  lastContactedAt: row.last_contacted_at,
  status: row.status,
  leftReason: row.left_reason,
  leftVia: row.left_via,
  leftAt: row.left_at,
});

/** The person at this address, or null when they are on neither list. */
export async function findPerson(db: SupabaseClient, email: string): Promise<PersonDto | null> {
  const { data, error } = await db
    .rpc('newsletter_people_table', { p_segment: null })
    .eq('email', email)
    .maybeSingle();
  if (error) throw new Error(`Could not read the subscriber: ${error.message}`);
  return data ? toPerson(data as PersonRow) : null;
}

/** A search term as a LIKE pattern that matches it literally, in lower case. */
export function likePattern(term: string): string {
  return `%${term.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * What was typed in the search box, as PostgREST `or` filters: one a word, and
 * a person has to match them all. A word is found in any column; one that could
 * be part of a phone number is compared by its digits.
 */
export function searchFilters(search: string): string[] {
  return search
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
    .map((word) => {
      // Quoted, so that commas and brackets are only text.
      const pattern = `"${likePattern(word).replace(/[\\"]/g, (c) => `\\${c}`)}"`;
      const matches = ['first_key', 'last_key', 'email', 'source'].map(
        (column) => `${column}.like.${pattern}`
      );
      if (/^[\d()+.-]*\d[\d()+.-]*$/.test(word)) {
        matches.push(`phone_key.like."%${word.replace(/\D/g, '')}%"`);
      }
      return matches.join(',');
    });
}

/** One page of the table. */
export async function listPeople(
  db: SupabaseClient,
  filter: PeopleFilter
): Promise<Pick<PeopleResponse, 'people' | 'total'>> {
  let query = db.rpc(
    'newsletter_people_table',
    { p_segment: filter.segmentId },
    { count: 'exact' }
  );
  if (filter.status) query = query.eq('status', filter.status);
  for (const word of searchFilters(filter.search)) query = query.or(word);
  const from = filter.page * PEOPLE_PER_PAGE;
  const { data, error, count } = await query
    .order(SORT_COLUMNS[filter.sort], { ascending: !filter.descending, nullsFirst: false })
    // Within a tie, whoever left or joined last comes first.
    .order('left_at', { ascending: false, nullsFirst: false })
    .order('joined_at', { ascending: false, nullsFirst: false })
    .order('email')
    .range(from, from + PEOPLE_PER_PAGE - 1);
  // A page past the end (people left since) is an empty one.
  if (error?.code === 'PGRST103') return { people: [], total: count ?? 0 };
  if (error) throw new Error(`Could not read the subscribers: ${error.message}`);
  return {
    people: ((data ?? []) as PersonRow[]).map(toPerson),
    total: count ?? 0,
  };
}

/** How many stand where, and every source people joined through (commonest first). */
export async function peopleSummary(
  db: SupabaseClient
): Promise<Pick<PeopleResponse, 'counts'> & Pick<SegmentOptions, 'sources'>> {
  const { data, error } = await db.rpc('newsletter_people_summary');
  if (error) throw new Error(`Could not count the subscribers: ${error.message}`);
  const counts: PeopleResponse['counts'] = {
    subscribed: 0,
    unsubscribed: 0,
    bounced: 0,
    complained: 0,
  };
  const bySource = new Map<string, number>();
  for (const row of (data ?? []) as {
    status: PersonStatus;
    source: string | null;
    people: number;
  }[]) {
    counts[row.status] += row.people;
    if (row.source) bySource.set(row.source, (bySource.get(row.source) ?? 0) + row.people);
  }
  const sources = [...bySource].sort((a, b) => b[1] - a[1]).map(([source]) => source);
  return { counts, sources };
}

/** Every tag of our own that someone on the list has. */
export async function ownTags(db: SupabaseClient): Promise<string[]> {
  const { data, error } = await db.rpc('newsletter_own_tags');
  if (error) throw new Error(`Could not read the tags: ${error.message}`);
  return (data ?? []) as string[];
}

/** Every tag a Momence event has had since we began keeping them. */
export async function eventTags(db: SupabaseClient): Promise<string[]> {
  const { data, error } = await db.rpc('event_tags');
  if (error) throw new Error(`Could not read the event tags: ${error.message}`);
  return (data ?? []) as string[];
}

/** A segment by its id or its name, in any case. */
export function findSegment(segments: SegmentDto[], wanted: string): SegmentDto | undefined {
  const name = wanted.trim().toLowerCase();
  return segments.find((s) => s.id === name || s.name.toLowerCase() === name);
}

/** The ids of everyone on the list these rules match, with those added by hand to `segmentId`. */
export async function matchingIds(
  db: SupabaseClient,
  rules: SegmentRules,
  segmentId: string | null
): Promise<string[]> {
  // The client can't tell that an untyped function returns rows, not one.
  const { data, error } = await allRows<{ id: string }>(
    () =>
      db
        .rpc('newsletter_subscribers_matching', { p_rules: rules, p_segment: segmentId })
        .select('id')
        .order('id') as unknown as Pageable<{ message: string }>
  );
  if (error) throw new Error(`Could not read who matches: ${error.message}`);
  return data.map((row) => row.id);
}
