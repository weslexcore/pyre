// What Pyre Agent reads of Guests (/admin/guests), on behalf of the person in
// the conversation. Three slices, each its own op, so a question pulls in
// only what it needs:
//
//   guest_sessions  Who's coming (/admin/guests/sessions): a day's sessions
//                   with booking counts and, for the few a question names,
//                   who is booked — with the profile highlights and latest
//                   note the roster shows.
//   guest_checkins  Check Ins (/admin/guests/check-ins): who is checked in,
//                   how much of their session is left, which check-ins are
//                   due or overdue, who is still to arrive.
//   guest_profile   One guest's profile (/admin/guests/{memberId}): the
//                   summary, preferences, staff notes, and — from Momence —
//                   their visit history, upcoming bookings and what they are on.
//
// Visibility is the dashboard's: every slice needs the /admin/guests grant
// (canViewPage, as requirePage checks — guests:manage implies it), and
// everyone holding it reads the same thing, so nothing here varies by who is
// asking. guest_sessions and guest_profile also need guest profiles switched
// on in Settings (`guests.profiles`), as their pages do; Check Ins is open
// either way. guests:manage only governs the profile *questions*, which no
// read here changes.
//
// Contact details never leave: no guest emails or phone numbers (a booking
// with no name is "Guest", never its email), no Momence custom fields, no
// money balances, and free text (summaries, notes) has email addresses and
// phone numbers masked. Staff are named by display name, never by email.
//
// Momence is asked as little as the question allows: the day's sessions come
// from the cached schedule feed, a roster costs one bookings call per
// session (only for sessions that have bookings), and per-guest Momence
// lookups (first visit, member or pack) run only with `detail`. Nothing here
// writes — the floor's move carry-over is applied in memory, not saved.
//
// Pure shaping is split from the reads so guests.test.ts pins it down
// without a database. Server-only.

import { addDays, todayEastern, utcToEastern } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, type PageAccess } from '@/components/admin/adminTools';
import type {
  GuestFloorCheckinRow,
  GuestProfileFieldRow,
  GuestProfileNoteRow,
  GuestProfileRow,
} from '@/lib/db';
import {
  type FloorSeat,
  findMoves,
  floorGuests,
  loadFloorSessions,
  movedRow,
} from '@/lib/guests/floor';
import { loadFloorMembers } from '@/lib/guests/floor-members';
import {
  type Checkpoint,
  compareFloor,
  type FloorGuest,
  type FloorSession,
  type FloorTiming,
  type FloorView,
  floorTiming,
  MINUTE_MS,
  onFloor,
} from '@/lib/guests/floor-timing';
import { habitLine, STANDING_LABELS } from '@/lib/guests/insights';
import { type GuestMomenceSnapshot, loadMomenceSnapshot } from '@/lib/guests/momence';
import type { FloorMember } from '@/lib/guests/plan';
import {
  collapseBookings,
  indexProfiles,
  type RosterGuest,
  type RosterSession,
  rosterForSession,
  type SessionRoster,
  sessionsOnDate,
} from '@/lib/guests/roster';
import { loadFields, loadNotes, loadProfileByMemberId } from '@/lib/guests/store';
import {
  formatAnswer,
  GUESTS_PAGE,
  groupFields,
  hasAnswer,
  rosterHighlights,
} from '@/lib/guests/types';
import {
  fetchMembersFiltered,
  fetchSessionBookings,
  type SessionBooking,
} from '@/lib/momence/host-api';
import { getSetting } from '@/lib/settings/store';
import type { PeopleNames } from '@/lib/sops/names';
import { getPeopleNames } from '@/lib/sops/people';
import type { AgentRead, AgentReader, ReadError } from './types';

export const SESSIONS_HREF = '/admin/guests/sessions';
export const CHECKINS_HREF = '/admin/guests/check-ins';
export const GUESTS_HREF = GUESTS_PAGE;

export function profileHref(memberId: string): string {
  return `${GUESTS_HREF}/${encodeURIComponent(memberId)}`;
}

/** Sessions listed per day at most. */
const DEFAULT_SESSIONS = 30;
const MAX_SESSIONS = 60;
/** Rosters loaded without being asked: when the filters leave this few sessions. */
const AUTO_ROSTER_SESSIONS = 3;
/** Rosters loaded at most per call (one Momence call each). */
const MAX_ROSTER_SESSIONS = 6;
/** Sessions searched for a named guest at most (one Momence call each). */
const MAX_GUEST_SCAN_SESSIONS = 12;
/** Per-guest Momence enrichment (`detail`) runs for at most this many sessions. */
const MAX_DETAIL_SESSIONS = 2;
const DEFAULT_GUESTS = 30;
const MAX_GUESTS = 80;
const DEFAULT_CHECKIN_GUESTS = 40;
const MAX_CHECKIN_GUESTS = 100;
/** Per-guest plan lookups on Check Ins (`detail`) run for at most this many guests. */
const MAX_DETAIL_GUESTS = 25;
const DEFAULT_MATCHES = 8;
const MAX_MATCHES = 20;
const MOMENCE_SEARCH_LIMIT = 8;
const LOCAL_SEARCH_LIMIT = 20;
const DEFAULT_NOTES = 10;
const MAX_NOTES = 50;
const MAX_TEXT_INPUT = 80;
const NOTE_PREVIEW = 400;
const SUMMARY_PREVIEW = 500;

const PROFILES_OFF =
  'Guest profiles are switched off in Settings (Guest profiles), so profiles and Who’s coming are closed on the dashboard. Check Ins still works: use guest_checkins (view "day" with a date lists everyone booked that day).';

// --- Input parsing: the model's JSON is untrusted ---

/** A trimmed string, capped; anything else is ''. */
export function text(raw: unknown, max = MAX_TEXT_INPUT): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw).slice(0, max);
  return typeof raw === 'string' ? raw.trim().slice(0, max) : '';
}

/** true / false from a boolean or its spelling; anything else undefined. */
export function flag(raw: unknown): boolean | undefined {
  if (typeof raw === 'boolean') return raw;
  if (raw === 'true' || raw === 'yes' || raw === 1) return true;
  if (raw === 'false' || raw === 'no' || raw === 0) return false;
  return undefined;
}

/** A whole number between 1 and `max`, else `fallback`. */
export function limitOf(raw: unknown, fallback: number, max: number): number {
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n)
    ? Math.min(Math.max(Math.trunc(n), 1), max)
    : fallback;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** YYYY-MM-DD, or today / tomorrow / yesterday; anything else is today. */
export function parseDay(raw: unknown, today: string): string {
  const value = text(raw, 20).toLowerCase();
  if (value === 'tomorrow') return addDays(today, 1);
  if (value === 'yesterday') return addDays(today, -1);
  if (DATE_RE.test(value) && Number.isFinite(Date.parse(`${value}T12:00:00Z`))) {
    // Round-trip so 2026-02-31 doesn't pass as a date.
    return new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value ? value : today;
  }
  return today;
}

export const PARTS_OF_DAY = ['morning', 'afternoon', 'evening'] as const;
export type PartOfDay = (typeof PARTS_OF_DAY)[number];

/** A start time to match: minutes after midnight, Eastern; hour-only matches the whole hour. */
export interface ClockFilter {
  minutes: number;
  hourOnly: boolean;
}

/**
 * "16:00", "4pm", "4:30 pm", "4" → a start time. A bare hour from 1 to 6
 * with no am/pm reads as the afternoon ("the 4" is 4pm): nobody books a
 * sauna at 4am. Null when it isn't a time.
 */
export function parseClock(raw: unknown): ClockFilter | null {
  const value = text(raw, 20).toLowerCase().replace(/\./g, '').replace(/\s+/g, '');
  const match = /^(\d{1,2})(?::(\d{2}))?(am|pm|a|p)?$/.exec(value);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] === undefined ? 0 : Number(match[2]);
  const meridiem = match[3]?.[0];
  if (minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === 'p' && hour !== 12) hour += 12;
    if (meridiem === 'a' && hour === 12) hour = 0;
  } else {
    if (hour > 23) return null;
    if (hour >= 1 && hour <= 6) hour += 12;
  }
  return { minutes: hour * 60 + minute, hourOnly: match[2] === undefined };
}

/** Which sessions a call is about: by id, words in the name, start time, part of the day. */
export interface SessionFilter {
  sessionId: string | null;
  words: string[];
  clock: ClockFilter | null;
  partOfDay: PartOfDay | null;
}

/** Lowercased words of at least one letter or digit, at most `max` of them. */
function wordsOf(value: string, max = 6): string[] {
  return value
    .toLowerCase()
    .split(/[^\p{L}\p{N}']+/u)
    .filter(Boolean)
    .slice(0, max);
}

export function parseSessionFilter(input: Record<string, unknown>): SessionFilter {
  const session = text(input.session);
  const isId = /^\d{4,20}$/.test(session);
  const part = text(input.partOfDay, 20).toLowerCase();
  return {
    sessionId: isId ? session : null,
    words: isId ? [] : wordsOf(session),
    clock: parseClock(input.time),
    partOfDay: (PARTS_OF_DAY as readonly string[]).includes(part) ? (part as PartOfDay) : null,
  };
}

export function hasSessionFilter(filter: SessionFilter): boolean {
  return (
    filter.sessionId !== null ||
    filter.words.length > 0 ||
    filter.clock !== null ||
    filter.partOfDay !== null
  );
}

function partOfDayOf(minutes: number): PartOfDay {
  if (minutes < 12 * 60) return 'morning';
  if (minutes < 17 * 60) return 'afternoon';
  return 'evening';
}

export function matchesSession(
  session: { id: string; name: string; startsAt: string },
  filter: SessionFilter
): boolean {
  if (filter.sessionId !== null && session.id !== filter.sessionId) return false;
  if (filter.words.length > 0) {
    const name = session.name.toLowerCase();
    if (!filter.words.every((w) => name.includes(w))) return false;
  }
  if (filter.clock || filter.partOfDay) {
    const start = utcToEastern(session.startsAt).minutes;
    if (filter.clock) {
      const from = filter.clock.minutes;
      const to = filter.clock.hourOnly ? from + 59 : from;
      if (start < from || start > to) return false;
    }
    if (filter.partOfDay && partOfDayOf(start) !== filter.partOfDay) return false;
  }
  return true;
}

/** Every word of the query appears somewhere in the name. */
export function nameMatches(name: string, words: string[]): boolean {
  if (words.length === 0) return true;
  const lower = name.toLowerCase();
  return words.every((w) => lower.includes(w));
}

// --- Output helpers ---

const ET_TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: 'numeric',
  minute: '2-digit',
});

/** "4:00 PM" Eastern, or null. */
export function etTime(at: string | number | null | undefined): string | null {
  if (at === null || at === undefined || at === '') return null;
  const ms = typeof at === 'number' ? at : Date.parse(at);
  return Number.isFinite(ms) ? ET_TIME.format(new Date(ms)) : null;
}

/** YYYY-MM-DD Eastern, or null. */
export function etDate(at: string | null | undefined): string | null {
  if (!at || !Number.isFinite(Date.parse(at))) return null;
  return utcToEastern(new Date(at).toISOString()).date;
}

function weekday(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'long',
    timeZone: 'UTC',
  });
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// 10+ digits with the usual separators: a phone number, not "3 rounds at 190".
const PHONE_RE = /\+?\d[\d\s().-]{8,}\d/g;

/** Free text with email addresses and phone numbers masked, cut to `max`. */
export function scrub(value: string | null | undefined, max = NOTE_PREVIEW): string | null {
  if (!value) return null;
  const masked = value
    .replace(EMAIL_RE, '[email removed]')
    .replace(PHONE_RE, (m) => (m.replace(/\D/g, '').length >= 10 ? '[phone removed]' : m))
    .trim();
  if (!masked) return null;
  return masked.length > max ? `${masked.slice(0, max - 1)}…` : masked;
}

/** A guest's display name; an email standing in for a name is never shown. */
export function guestName(...candidates: (string | null | undefined)[]): string {
  for (const candidate of candidates) {
    const name = (candidate ?? '').trim();
    if (name && !name.includes('@')) return name;
  }
  return 'Guest (no name on file)';
}

/** A staff member's display name; never their email. */
function staffName(email: string | null | undefined, people: PeopleNames): string | null {
  if (!email) return null;
  return people[email.trim().toLowerCase()] ?? 'a staff member';
}

async function profilesEnabled(): Promise<boolean> {
  return (await getSetting('guests.profiles')) === true;
}

const canReadGuests = (access: PageAccess) => canViewPage(access, GUESTS_PAGE);
const NO_ACCESS =
  'Guests (/admin/guests) is only for people granted that page on /admin/users; this person has not been.';

// --- Who's coming ---

export interface SessionsInput {
  date: string;
  filter: SessionFilter;
  guestWords: string[];
  /** true = load rosters, false = counts only, null = when few sessions match. */
  roster: boolean | null;
  detail: boolean;
  limit: number;
  guestLimit: number;
}

export function parseSessionsInput(input: Record<string, unknown>, today: string): SessionsInput {
  return {
    date: parseDay(input.date, today),
    filter: parseSessionFilter(input),
    guestWords: wordsOf(text(input.guest)),
    roster: flag(input.roster) ?? null,
    detail: flag(input.detail) === true,
    limit: limitOf(input.limit, DEFAULT_SESSIONS, MAX_SESSIONS),
    guestLimit: limitOf(input.guestLimit, DEFAULT_GUESTS, MAX_GUESTS),
  };
}

/** Which sessions get a roster, and whether they get per-guest Momence detail. */
export function planRosters(
  shown: RosterSession[],
  input: Pick<SessionsInput, 'guestWords' | 'roster' | 'detail'>
): { ids: string[]; detail: boolean; notes: string[] } {
  const notes: string[] = [];
  let ids: string[];
  if (input.guestWords.length > 0) {
    const booked = shown.filter((s) => s.bookingCount > 0);
    ids = booked.slice(0, MAX_GUEST_SCAN_SESSIONS).map((s) => s.id);
    if (booked.length > ids.length) {
      notes.push(
        `Searched the first ${ids.length} sessions with bookings for that guest; narrow by time or session to search the rest.`
      );
    }
  } else if (input.roster === false) {
    ids = [];
  } else if (input.roster === true) {
    ids = shown.slice(0, MAX_ROSTER_SESSIONS).map((s) => s.id);
    if (shown.length > ids.length) {
      notes.push(
        `Rosters are shown for the first ${ids.length} sessions only; narrow by time or session for the others.`
      );
    }
  } else {
    ids = shown.length <= AUTO_ROSTER_SESSIONS ? shown.map((s) => s.id) : [];
    if (ids.length === 0 && shown.length > 0) {
      notes.push(
        'Booking counts only: pass time, partOfDay or session (or roster: true) to see who is booked.'
      );
    }
  }
  let detail = input.detail;
  if (detail && ids.length > MAX_DETAIL_SESSIONS) {
    detail = false;
    notes.push(
      `detail (first visit, member or pack) needs ${MAX_DETAIL_SESSIONS} sessions or fewer; narrow to one session.`
    );
  }
  return { ids, detail, notes };
}

/** One booked guest, as the model reads them. Pure. */
export function shapeRosterGuest(guest: RosterGuest, people: PeopleNames) {
  return {
    name: guestName(guest.name),
    memberId: guest.memberId || null,
    seats: guest.seats,
    checkedIn: guest.checkedIn,
    ...(guest.firstVisit !== null ? { firstVisit: guest.firstVisit } : {}),
    ...(guest.standing ? { standing: STANDING_LABELS[guest.standing] } : {}),
    ...(guest.visitsAttended !== null ? { visitsBefore: guest.visitsAttended } : {}),
    ...(guest.tags.length > 0 ? { tags: guest.tags } : {}),
    hasProfile: guest.profileId !== null,
    summary: scrub(guest.summary, SUMMARY_PREVIEW),
    preferences: guest.highlights.map((h) => `${h.label}: ${scrub(h.value, 200) ?? ''}`),
    latestNote: guest.latestNote
      ? {
          text: scrub(guest.latestNote.body),
          by: staffName(guest.latestNote.author, people),
          date: etDate(guest.latestNote.at),
        }
      : null,
    url: guest.memberId ? profileHref(guest.memberId) : null,
  };
}

export type RosterResult = SessionRoster | { error: string };

/** One session on the day, with its roster when one was loaded. Pure. */
export function shapeSession(
  session: RosterSession,
  roster: RosterResult | undefined,
  people: PeopleNames,
  opts: { guestWords: string[]; guestLimit: number }
) {
  const base = {
    id: session.id,
    name: session.name,
    start: etTime(session.startsAt),
    end: etTime(session.endsAt),
    booked: session.bookingCount,
    capacity: session.capacity,
    spotsLeft:
      session.capacity === null ? null : Math.max(0, session.capacity - session.bookingCount),
  };
  if (!roster) return base;
  if ('error' in roster) return { ...base, rosterError: roster.error };
  const guests = roster.guests.filter((g) => nameMatches(guestName(g.name), opts.guestWords));
  const shown = guests.slice(0, opts.guestLimit);
  return {
    ...base,
    roster: {
      people: roster.guests.length,
      seats: roster.guests.reduce((n, g) => n + g.seats, 0),
      checkedIn: roster.guests.filter((g) => g.checkedIn).length,
      ...(roster.enriched || roster.guests.some((g) => g.firstVisit !== null)
        ? { firstVisits: roster.guests.filter((g) => g.firstVisit).length }
        : {}),
      ...(roster.identityAvailable
        ? {}
        : { note: 'Momence returned bookings without names, so who is booked is unknown.' }),
      ...(opts.guestWords.length > 0 ? { matching: guests.length } : {}),
      guests: shown.map((g) => shapeRosterGuest(g, people)),
      truncated: guests.length > shown.length,
    },
  };
}

/** Profiles for everyone booked, by member id or (for email-only bookings) email. */
async function profilesFor(
  db: SupabaseClient,
  people: { memberId: string; email: string }[]
): Promise<GuestProfileRow[]> {
  const memberIds = people.map((p) => p.memberId).filter(Boolean);
  const emails = people.filter((p) => !p.memberId && p.email).map((p) => p.email);
  const profiles: GuestProfileRow[] = [];
  if (memberIds.length > 0) {
    const { data, error } = await db
      .from('guest_profiles')
      .select('*')
      .in('momence_member_id', memberIds);
    if (error) throw new Error(error.message);
    profiles.push(...((data ?? []) as GuestProfileRow[]));
  }
  if (emails.length > 0) {
    const known = new Set(profiles.map((p) => p.id));
    const { data, error } = await db.from('guest_profiles').select('*').in('email', emails);
    if (error) throw new Error(error.message);
    for (const row of (data ?? []) as GuestProfileRow[]) {
      if (!known.has(row.id)) profiles.push(row);
    }
  }
  return profiles;
}

/**
 * A roster without the per-guest Momence lookups: one bookings call, then
 * our own profiles and latest notes — what the roster shows, minus first
 * visit / member or pack / tags, which `detail` adds through rosterForSession.
 */
async function lightRoster(
  db: SupabaseClient,
  session: RosterSession,
  fields: GuestProfileFieldRow[]
): Promise<SessionRoster> {
  const bookings = await fetchSessionBookings(Number(session.id));
  const { people, identityAvailable } = collapseBookings(bookings);
  const profiles = await profilesFor(db, people);
  const { byMemberId, byEmail } = indexProfiles(profiles);

  const latest = new Map<string, GuestProfileNoteRow>();
  if (profiles.length > 0) {
    const { data, error } = await db
      .from('guest_profile_notes')
      .select('*')
      .in(
        'profile_id',
        profiles.map((p) => p.id)
      )
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    for (const note of (data ?? []) as GuestProfileNoteRow[]) {
      if (!latest.has(note.profile_id)) latest.set(note.profile_id, note);
    }
  }

  const guests: RosterGuest[] = people.map((person) => {
    const profile =
      (person.memberId ? byMemberId.get(person.memberId) : undefined) ??
      (person.email ? byEmail.get(person.email) : undefined) ??
      null;
    const note = profile ? (latest.get(profile.id) ?? null) : null;
    return {
      memberId: person.memberId,
      name: guestName(person.name, profile?.name),
      email: '',
      checkedIn: person.checkedIn,
      seats: person.seats,
      visitsAttended: null,
      firstVisit: null,
      standing: null,
      tags: [],
      profileId: profile?.id ?? null,
      summary: profile?.summary ?? null,
      highlights: profile ? rosterHighlights(fields, profile.field_values) : [],
      latestNote: note ? { body: note.body, author: note.author_email, at: note.created_at } : null,
    };
  });
  guests.sort((a, b) => a.name.localeCompare(b.name));
  return { session, guests, identityAvailable, enriched: false };
}

async function loadRosters(
  db: SupabaseClient,
  sessions: RosterSession[],
  detail: boolean
): Promise<Map<string, RosterResult>> {
  const rosters = new Map<string, RosterResult>();
  if (sessions.length === 0) return rosters;
  const fields = await loadFields(db);
  await Promise.all(
    sessions.map(async (session) => {
      if (session.bookingCount === 0) {
        rosters.set(session.id, {
          session,
          guests: [],
          identityAvailable: true,
          enriched: true,
        });
        return;
      }
      try {
        rosters.set(
          session.id,
          detail
            ? await rosterForSession(db, session, fields)
            : await lightRoster(db, session, fields)
        );
      } catch (e) {
        console.error('[pyre-agent/guests] roster failed:', e instanceof Error ? e.message : e);
        rosters.set(session.id, { error: "Momence is unreachable — can't see who is booked." });
      }
    })
  );
  return rosters;
}

export const guestSessionsRead: AgentRead = {
  canRead: canReadGuests,
  noAccess: NO_ACCESS,
  async read(db, _reader: AgentReader, input) {
    if (!(await profilesEnabled())) return { error: PROFILES_OFF, status: 403 };
    const today = todayEastern();
    const parsed = parseSessionsInput(input, today);

    let sessions: RosterSession[];
    try {
      sessions = await sessionsOnDate(parsed.date);
    } catch (e) {
      console.error('[pyre-agent/guests] sessions failed:', e instanceof Error ? e.message : e);
      return { error: "Momence is unreachable — can't list that day's sessions.", status: 502 };
    }

    const matched = sessions.filter((s) => matchesSession(s, parsed.filter));
    const shown = matched.slice(0, parsed.limit);
    const plan = planRosters(shown, parsed);
    const rosters = await loadRosters(
      db,
      shown.filter((s) => plan.ids.includes(s.id)),
      plan.detail
    );

    const authors = [...rosters.values()].flatMap((r) =>
      'error' in r ? [] : r.guests.map((g) => g.latestNote?.author ?? '').filter(Boolean)
    );
    const people = await getPeopleNames(authors);

    let listed = shown;
    if (parsed.guestWords.length > 0) {
      // Only the sessions the guest is on (or whose roster couldn't be read).
      listed = shown.filter((s) => {
        const roster = rosters.get(s.id);
        if (!roster) return false;
        if ('error' in roster) return true;
        return roster.guests.some((g) => nameMatches(guestName(g.name), parsed.guestWords));
      });
    }

    return {
      date: parsed.date,
      weekday: weekday(parsed.date),
      isToday: parsed.date === today,
      url: SESSIONS_HREF,
      totals: {
        sessions: matched.length,
        booked: matched.reduce((n, s) => n + s.bookingCount, 0),
        capacity: matched.every((s) => s.capacity !== null)
          ? matched.reduce((n, s) => n + (s.capacity ?? 0), 0)
          : null,
      },
      ...(hasSessionFilter(parsed.filter) ? { sessionsThatDay: sessions.length } : {}),
      count: listed.length,
      truncated: matched.length > shown.length,
      sessions: listed.map((s) =>
        shapeSession(s, rosters.get(s.id), people, {
          guestWords: parsed.guestWords,
          guestLimit: parsed.guestLimit,
        })
      ),
      ...(plan.notes.length > 0 ? { notes: plan.notes } : {}),
    };
  },
};

// --- Check Ins ---

export const CHECKIN_STATUSES = [
  'here',
  'due',
  'over',
  'attention',
  'waiting',
  'earlier',
  'all',
] as const;
export type CheckinStatusFilter = (typeof CHECKIN_STATUSES)[number];

/** Where a guest stands, as Check Ins lists them. */
export type GuestStatus = 'due' | 'in' | 'over' | 'waiting' | 'checked_out' | 'gone' | 'no_show';

const STATUS_BUCKETS: Record<CheckinStatusFilter, readonly GuestStatus[]> = {
  here: ['due', 'in', 'over'],
  due: ['due'],
  over: ['over'],
  attention: ['due', 'over'],
  waiting: ['waiting'],
  earlier: ['checked_out', 'gone', 'no_show'],
  all: ['due', 'in', 'over', 'waiting', 'checked_out', 'gone', 'no_show'],
};

export const CHECKIN_VIEWS = ['floor', 'current', 'next', 'day'] as const;

export interface CheckinsInput {
  view: FloorView;
  filter: SessionFilter;
  guestWords: string[];
  status: CheckinStatusFilter;
  detail: boolean;
  limit: number;
}

export function parseCheckinsInput(input: Record<string, unknown>, today: string): CheckinsInput {
  const rawView = text(input.view, 20).toLowerCase();
  const hasDate = text(input.date, 20) !== '';
  let view: FloorView;
  if (rawView === 'current' || rawView === 'next') view = { kind: rawView };
  else if (rawView === 'day' || (rawView !== 'floor' && hasDate)) {
    view = { kind: 'day', date: parseDay(input.date, today) };
  } else view = { kind: 'floor' };
  const rawStatus = text(input.status, 20).toLowerCase();
  const status = (CHECKIN_STATUSES as readonly string[]).includes(rawStatus)
    ? (rawStatus as CheckinStatusFilter)
    : // Right now, who is in; for a whole day or a session, everyone booked.
      view.kind === 'floor'
      ? 'here'
      : 'all';
  return {
    view,
    filter: parseSessionFilter(input),
    guestWords: wordsOf(text(input.guest)),
    status,
    detail: flag(input.detail) === true,
    limit: limitOf(input.limit, DEFAULT_CHECKIN_GUESTS, MAX_CHECKIN_GUESTS),
  };
}

/** A guest's status and timing at `nowMs`, by the island's own rules. Pure. */
export function classifyGuest(
  guest: FloorGuest,
  session: FloorSession | undefined,
  checkpoints: Checkpoint[],
  nowMs: number
): { status: GuestStatus; timing: FloorTiming | null } {
  if (guest.checkedIn && !guest.checkedOutAt) {
    const timing = floorTiming(guest, checkpoints, nowMs);
    return { status: onFloor(timing, nowMs) ? timing.status : 'gone', timing };
  }
  if (guest.checkedOutAt) return { status: 'checked_out', timing: null };
  if (session && Date.parse(session.endsAt) > nowMs) return { status: 'waiting', timing: null };
  return { status: 'no_show', timing: null };
}

function planLine(member: FloorMember | undefined) {
  if (!member) return {};
  const { plan } = member;
  return {
    firstVisit: member.firstVisit,
    plan: {
      kind: plan.kind,
      name: plan.name,
      ...(plan.creditsLeft !== null ? { creditsLeft: plan.creditsLeft } : {}),
      ...(plan.frozen ? { frozen: true } : {}),
      ...(plan.intro
        ? {
            introDay: plan.intro.day,
            introDays: plan.intro.days,
            introDaysLeft: plan.intro.daysLeft,
          }
        : {}),
    },
  };
}

/** One guest on Check Ins, as the model reads them. Pure. */
export function shapeFloorGuest(
  guest: FloorGuest,
  session: FloorSession | undefined,
  status: GuestStatus,
  timing: FloorTiming | null,
  member?: FloorMember
) {
  const live =
    timing !== null && (status === 'in' || status === 'due' || status === 'over') ? timing : null;
  const minutesLeft = live ? Math.round(live.remainingMs / MINUTE_MS) : null;
  const due = live ? live.checkpoints.filter((c) => c.due) : [];
  const next = live ? live.checkpoints.find((c) => !c.done && !c.due) : undefined;
  return {
    name: guestName(guest.name),
    memberId: guest.memberId || null,
    seats: guest.seats,
    session: session?.name ?? null,
    sessionStart: etTime(session?.startsAt),
    status,
    checkedInAt: etTime(guest.checkedInAt),
    ...(guest.estimated ? { checkInTimeEstimated: true } : {}),
    lengthMinutes: guest.minutes,
    ...(guest.customMinutes ? { lengthAdjusted: true } : {}),
    ...(live
      ? {
          endsAt: etTime(live.endsAt),
          ...(minutesLeft !== null && minutesLeft > 0
            ? { minutesLeft }
            : { minutesOver: Math.abs(minutesLeft ?? 0) }),
          progressPct: Math.round(live.progress * 100),
          checkInsDue: due.map((c) => c.checkpoint.label),
          ...(due.some((c) => c.overdue) ? { overdue: true } : {}),
          nextCheckIn: next ? { label: next.checkpoint.label, at: etTime(next.dueAt) } : null,
        }
      : {}),
    ...(timing?.checkpoints.some((c) => c.done)
      ? { checkInsDone: timing.checkpoints.filter((c) => c.done).map((c) => c.checkpoint.label) }
      : {}),
    ...(guest.checkedOutAt ? { checkedOutAt: etTime(guest.checkedOutAt) } : {}),
    ...(guest.movedFrom ? { movedFrom: guest.movedFrom.sessionName ?? 'another session' } : {}),
    ...planLine(member),
    url: CHECKINS_HREF,
  };
}

const RANK: Record<GuestStatus, number> = {
  due: 0,
  over: 0,
  in: 0,
  waiting: 1,
  checked_out: 2,
  gone: 2,
  no_show: 2,
};

export interface ClassifiedGuest {
  guest: FloorGuest;
  session: FloorSession | undefined;
  status: GuestStatus;
  timing: FloorTiming | null;
}

/** Everyone on the floor classified, filtered by session, guest and status, in the island's order. Pure. */
export function selectFloorGuests(
  sessions: FloorSession[],
  guests: FloorGuest[],
  checkpoints: Checkpoint[],
  nowMs: number,
  input: Pick<CheckinsInput, 'filter' | 'guestWords' | 'status'>
): { all: ClassifiedGuest[]; selected: ClassifiedGuest[] } {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const inScope = new Set(sessions.filter((s) => matchesSession(s, input.filter)).map((s) => s.id));
  const all = guests
    .filter((g) => inScope.has(g.sessionId))
    .map((guest) => {
      const session = byId.get(guest.sessionId);
      return { guest, session, ...classifyGuest(guest, session, checkpoints, nowMs) };
    });
  const allowed = new Set(STATUS_BUCKETS[input.status]);
  const lastSeen = (c: ClassifiedGuest) =>
    c.guest.checkedOutAt ?? c.guest.checkedInAt ?? c.session?.startsAt ?? '';
  const selected = all
    .filter((c) => allowed.has(c.status) && nameMatches(guestName(c.guest.name), input.guestWords))
    .sort((a, b) => {
      const rank = RANK[a.status] - RANK[b.status];
      if (rank !== 0) return rank;
      if (RANK[a.status] === 0 && a.timing && b.timing) return compareFloor(a.timing, b.timing);
      if (RANK[a.status] === 1) {
        return (
          (a.session?.startsAt ?? '').localeCompare(b.session?.startsAt ?? '') ||
          a.guest.name.localeCompare(b.guest.name)
        );
      }
      return lastSeen(b).localeCompare(lastSeen(a)) || a.guest.name.localeCompare(b.guest.name);
    });
  return { all, selected };
}

function describeView(view: FloorView): string {
  switch (view.kind) {
    case 'floor':
      return 'Sessions from the last 4 hours and the next hour — who could be on the floor now.';
    case 'current':
      return 'The session running now, or the next to start when none is.';
    case 'next':
      return 'The next session to start.';
    case 'day':
      return `Every session on ${view.date}.`;
    default:
      return 'A custom range.';
  }
}

/**
 * Overlapping sessions matter to each other: a guest moved from one to
 * another carries their arrival time over (findMoves). When a call names
 * sessions, keep those and whatever overlaps them; skip the rest's bookings.
 */
export function sessionsToLoad(sessions: FloorSession[], filter: SessionFilter): FloorSession[] {
  if (!hasSessionFilter(filter)) return sessions;
  const wanted = sessions.filter((s) => matchesSession(s, filter));
  const overlaps = (a: FloorSession, b: FloorSession) =>
    Date.parse(a.startsAt) < Date.parse(b.endsAt) && Date.parse(b.startsAt) < Date.parse(a.endsAt);
  return sessions.filter((s) => wanted.some((w) => w === s || overlaps(w, s)));
}

/**
 * lib/guests/floor.ts loadFloor without its one write: a move into a
 * checked-in booking is carried over in memory here, and saved the next
 * time someone opens Check Ins.
 */
async function loadFloorReadOnly(
  db: SupabaseClient,
  nowMs: number,
  view: FloorView,
  filter: SessionFilter
): Promise<{ sessions: FloorSession[]; guests: FloorGuest[]; complete: boolean }> {
  const sessions = sessionsToLoad(await loadFloorSessions(nowMs, view), filter);
  if (sessions.length === 0) return { sessions, guests: [], complete: true };

  const results = await Promise.allSettled(sessions.map((s) => fetchSessionBookings(Number(s.id))));
  let complete = true;
  const bySession: { session: FloorSession; bookings: SessionBooking[] }[] = [];
  results.forEach((result, i) => {
    if (result.status === 'rejected') {
      complete = false;
      return;
    }
    bySession.push({ session: sessions[i], bookings: result.value });
  });
  const seats: FloorSeat[] = bySession.flatMap(({ session, bookings }) =>
    bookings.map((booking) => ({ session, booking }))
  );
  if (seats.length === 0) return { sessions, guests: [], complete };

  const { data, error } = await db
    .from('guest_floor_checkins')
    .select('*')
    .in(
      'booking_id',
      seats.map((s) => String(s.booking.id))
    );
  if (error) throw new Error(error.message);
  const rows = new Map(((data ?? []) as GuestFloorCheckinRow[]).map((r) => [r.booking_id, r]));

  const found = findMoves(seats, rows);
  const nowIso = new Date(nowMs).toISOString();
  for (const seat of seats) {
    const bookingId = String(seat.booking.id);
    const move = found.moves.get(bookingId);
    if (!move || !seat.booking.checkedIn) continue;
    rows.set(bookingId, movedRow(seat, move, rows.get(bookingId) ?? null, nowIso));
  }

  const byId = new Map(sessions.map((s) => [s.id, s]));
  const guests = bySession.flatMap(({ session, bookings }) =>
    floorGuests(session, bookings, rows, found, byId)
  );
  return { sessions, guests, complete };
}

export const guestCheckinsRead: AgentRead = {
  canRead: canReadGuests,
  noAccess: NO_ACCESS,
  async read(db, _reader: AgentReader, input) {
    const parsed = parseCheckinsInput(input, todayEastern());
    const nowMs = Date.now();
    const checkpoints = await getSetting('floor.checkpoints');

    let floor: Awaited<ReturnType<typeof loadFloorReadOnly>>;
    try {
      floor = await loadFloorReadOnly(db, nowMs, parsed.view, parsed.filter);
    } catch (e) {
      console.error('[pyre-agent/guests] floor failed:', e instanceof Error ? e.message : e);
      return { error: "Momence is unreachable — can't see who is checked in.", status: 502 };
    }

    const { all, selected } = selectFloorGuests(
      floor.sessions,
      floor.guests,
      checkpoints,
      nowMs,
      parsed
    );
    const shown = selected.slice(0, parsed.limit);
    const notes: string[] = [];
    let members: Record<string, FloorMember> = {};
    if (parsed.detail) {
      const lookups = shown.slice(0, MAX_DETAIL_GUESTS).map((c) => c.guest);
      members = await loadFloorMembers(lookups, nowMs);
      if (shown.length > lookups.length) {
        notes.push(
          `Plan and first visit are looked up for the first ${lookups.length} guests only.`
        );
      }
    }
    if (!floor.complete) notes.push('Some sessions’ bookings could not be read from Momence.');

    const count = (statuses: GuestStatus[]) =>
      all.filter((c) => statuses.includes(c.status)).length;
    const inScope = floor.sessions.filter((s) => matchesSession(s, parsed.filter));
    return {
      now: etTime(nowMs),
      today: todayEastern(),
      view: parsed.view.kind,
      ...(parsed.view.kind === 'day' ? { date: parsed.view.date } : {}),
      covers: describeView(parsed.view),
      status: parsed.status,
      url: CHECKINS_HREF,
      checkIns: checkpoints.map((c) => c.label),
      sessions: inScope.map((s) => ({
        id: s.id,
        name: s.name,
        start: etTime(s.startsAt),
        end: etTime(s.endsAt),
        minutes: s.minutes,
        booked: all.filter((c) => c.guest.sessionId === s.id).length,
      })),
      totals: {
        here: count(['in', 'due', 'over']),
        due: count(['due']),
        over: count(['over']),
        waiting: count(['waiting']),
        checkedOut: count(['checked_out']),
        noShow: count(['no_show']),
      },
      count: selected.length,
      truncated: selected.length > shown.length,
      guests: shown.map((c) =>
        shapeFloorGuest(
          c.guest,
          c.session,
          c.status,
          c.timing,
          c.guest.memberId ? members[c.guest.memberId] : undefined
        )
      ),
      ...(notes.length > 0 ? { notes } : {}),
    };
  },
};

// --- Guest profiles ---

export const PROFILE_PARTS = ['preferences', 'notes', 'visits', 'purchases'] as const;
export type ProfilePart = (typeof PROFILE_PARTS)[number];

export interface ProfileInput {
  memberId: string | null;
  name: string;
  include: Set<ProfilePart>;
  notesLimit: number;
  limit: number;
}

export function parseProfileInput(input: Record<string, unknown>): ProfileInput {
  const memberId = text(input.memberId, 20);
  const raw = Array.isArray(input.include)
    ? input.include
    : typeof input.include === 'string'
      ? input.include.split(',')
      : [];
  const include = new Set(
    raw
      .map((p) => text(p, 20).toLowerCase())
      .filter((p): p is ProfilePart => (PROFILE_PARTS as readonly string[]).includes(p))
  );
  return {
    memberId: /^\d{1,20}$/.test(memberId) ? memberId : null,
    name: text(input.name),
    include: include.size > 0 ? include : new Set(PROFILE_PARTS),
    notesLimit: limitOf(input.notesLimit, DEFAULT_NOTES, MAX_NOTES),
    limit: limitOf(input.limit, DEFAULT_MATCHES, MAX_MATCHES),
  };
}

/** One search hit: a Momence member, with or without a profile. */
export interface GuestHit {
  memberId: string;
  name: string;
  hasProfile: boolean;
  summary: string | null;
  lastSeen: string | null;
}

/** "%maria%" for ILIKE, without wildcards or PostgREST punctuation from the query. */
function likePattern(query: string): string {
  return `%${query.replace(/[%_\\,()]/g, ' ').trim()}%`;
}

/**
 * The guest a search means: the only hit, or the only one whose name is the
 * query exactly. Null = several (or none); the caller lists them.
 */
export function pickGuest(hits: GuestHit[], query: string): GuestHit | null {
  if (hits.length === 1) return hits[0];
  const q = query.trim().toLowerCase();
  const exact = hits.filter((h) => h.name.toLowerCase() === q);
  return exact.length === 1 ? exact[0] : null;
}

async function searchGuests(
  db: SupabaseClient,
  query: string
): Promise<{ hits: GuestHit[]; momenceAvailable: boolean }> {
  const { data, error } = await db
    .from('guest_profiles')
    .select('*')
    .ilike('name', likePattern(query))
    .limit(LOCAL_SEARCH_LIMIT);
  if (error) throw new Error(error.message);
  const local = new Map(
    ((data ?? []) as GuestProfileRow[]).map((p) => [p.momence_member_id, p] as const)
  );
  const fromProfile = (p: GuestProfileRow): GuestHit => ({
    memberId: p.momence_member_id,
    name: guestName(p.name, `Member ${p.momence_member_id}`),
    hasProfile: true,
    summary: p.summary,
    lastSeen: null,
  });

  // One profile named exactly that is the answer; Momence needn't be asked.
  const q = query.toLowerCase();
  const exact = [...local.values()].filter((p) => (p.name ?? '').trim().toLowerCase() === q);
  if (exact.length === 1) return { hits: [fromProfile(exact[0])], momenceAvailable: true };

  const hits: GuestHit[] = [];
  let momenceAvailable = true;
  try {
    const { members } = await fetchMembersFiltered({
      page: 0,
      pageSize: MOMENCE_SEARCH_LIMIT,
      query,
      sortBy: 'lastSeenAt',
      sortOrder: 'DESC',
    });
    for (const m of members) {
      const memberId = String(m.id);
      const profile = local.get(memberId) ?? null;
      hits.push({
        memberId,
        name: guestName([m.firstName, m.lastName].filter(Boolean).join(' '), profile?.name),
        hasProfile: profile !== null,
        summary: profile?.summary ?? null,
        lastSeen: etDate(m.lastSeen),
      });
      local.delete(memberId);
    }
  } catch (e) {
    console.error('[pyre-agent/guests] Momence search failed:', e instanceof Error ? e.message : e);
    momenceAvailable = false;
  }
  for (const profile of local.values()) hits.push(fromProfile(profile));
  return { hits, momenceAvailable };
}

export function shapeHit(hit: GuestHit) {
  return {
    memberId: hit.memberId,
    name: hit.name,
    hasProfile: hit.hasProfile,
    summary: scrub(hit.summary, 200),
    lastSeen: hit.lastSeen,
    url: profileHref(hit.memberId),
  };
}

export interface ProfileParts {
  memberId: string;
  fallbackName: string | null;
  profile: GuestProfileRow | null;
  fields: GuestProfileFieldRow[];
  notes: GuestProfileNoteRow[];
  snapshot: GuestMomenceSnapshot | null;
  people: PeopleNames;
}

/** One guest in full, as the model reads them — no contact details. Pure. */
export function shapeProfile(parts: ProfileParts, input: ProfileInput, nowMs: number) {
  const { profile, snapshot, people } = parts;
  const values = profile?.field_values ?? {};
  const account = snapshot?.account ?? null;
  const out: Record<string, unknown> = {
    memberId: parts.memberId,
    name: guestName(account?.name, profile?.name, parts.fallbackName),
    hasProfile: profile !== null,
    url: profileHref(parts.memberId),
    summary: scrub(profile?.summary, SUMMARY_PREVIEW),
    ...(profile
      ? {
          profileUpdated: {
            date: etDate(profile.updated_at),
            by: staffName(profile.updated_by ?? profile.created_by, people),
          },
        }
      : {}),
  };

  if (input.include.has('preferences')) {
    const answered = Object.keys(values).filter((k) => hasAnswer(values[k]));
    out.preferences = groupFields(parts.fields, answered).flatMap((group) =>
      group.fields
        .filter((f) => hasAnswer(values[f.key]))
        .map((f) => ({
          section: group.section,
          question: f.label,
          answer: scrub(formatAnswer(f, values[f.key]), 300),
        }))
    );
  }

  if (input.include.has('notes')) {
    const shown = parts.notes.slice(0, input.notesLimit);
    out.notes = shown.map((n) => ({
      text: scrub(n.body),
      by: staffName(n.author_email, people),
      date: etDate(n.created_at),
      ...(n.updated_at && n.updated_at !== n.created_at ? { edited: true } : {}),
    }));
    out.notesCount = parts.notes.length;
    out.notesTruncated = parts.notes.length > shown.length;
  }

  if (input.include.has('visits') || input.include.has('purchases')) {
    if (!snapshot) {
      out.momence = { available: false };
    } else {
      const momence: Record<string, unknown> = {
        ...(snapshot.errors.length > 0
          ? { couldNotRead: snapshot.errors.map((e) => (e === 'sessions' ? 'visits' : e)) }
          : {}),
      };
      if (account) {
        momence.visitsAttended = account.visitsAttended;
        momence.visitsBooked = account.visitsBooked;
        momence.firstSeen = etDate(account.firstSeen);
        momence.lastSeen = etDate(account.lastSeen);
        if (account.tags.length > 0) momence.tags = account.tags;
      }
      if (input.include.has('visits') && snapshot.history) {
        const h = snapshot.history;
        const entry = (e: (typeof h.recent)[number]) => ({
          session: e.name,
          type: e.type,
          date: etDate(e.startsAt),
          time: etTime(e.startsAt),
        });
        momence.usually = habitLine(h);
        momence.favouriteType = h.favouriteType;
        momence.byType = h.byType.slice(0, 6);
        momence.recentVisits = h.recent
          .filter((e) => Date.parse(e.startsAt) <= nowMs)
          .map((e) => ({ ...entry(e), attended: e.checkedIn }));
        momence.upcoming = h.recent
          .filter((e) => Date.parse(e.startsAt) > nowMs)
          .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
          .map(entry);
      }
      if (input.include.has('purchases')) {
        momence.standing = STANDING_LABELS[snapshot.standing];
        momence.activePurchases = snapshot.activePacks.map((p) => ({
          name: p.name,
          ...(p.creditsLeft !== null
            ? { sessionsLeft: p.creditsLeft, sessionsTotal: p.creditsTotal }
            : {}),
          ...(p.frozen ? { frozen: true } : {}),
          ...(p.recurring ? { recurring: true } : {}),
          endsOn: etDate(p.endDate),
        }));
      }
      out.momence = momence;
    }
  }
  return out;
}

export const guestProfileRead: AgentRead = {
  canRead: canReadGuests,
  noAccess: NO_ACCESS,
  async read(db, _reader: AgentReader, input): Promise<Record<string, unknown> | ReadError> {
    if (!(await profilesEnabled())) return { error: PROFILES_OFF, status: 403 };
    const parsed = parseProfileInput(input);

    let memberId = parsed.memberId;
    let fallbackName: string | null = null;
    if (!memberId) {
      if (parsed.name.length < 2) {
        return { error: 'Give the guest’s name (at least 2 letters) or their memberId.' };
      }
      const { hits, momenceAvailable } = await searchGuests(db, parsed.name);
      const picked = pickGuest(hits, parsed.name);
      if (!picked) {
        const shown = hits.slice(0, parsed.limit);
        return {
          query: parsed.name,
          url: GUESTS_HREF,
          count: hits.length,
          truncated: hits.length > shown.length,
          matches: shown.map(shapeHit),
          ...(momenceAvailable ? {} : { momenceAvailable: false }),
          note:
            hits.length === 0
              ? 'No guest by that name, in our profiles or in Momence.'
              : 'Several guests match; ask which one, then call again with their memberId.',
        };
      }
      memberId = picked.memberId;
      fallbackName = picked.name;
    }

    const wantMomence = parsed.include.has('visits') || parsed.include.has('purchases');
    const [profile, fields, snapshot] = await Promise.all([
      loadProfileByMemberId(db, memberId),
      parsed.include.has('preferences') ? loadFields(db) : Promise.resolve([]),
      wantMomence ? loadMomenceSnapshot(Number(memberId)) : Promise.resolve(null),
    ]);
    if (!profile && wantMomence && !snapshot?.account && !fallbackName) {
      return {
        error: `No guest with memberId ${memberId} in our profiles, and Momence didn't return one (it may be unreachable).`,
        status: 404,
      };
    }
    const notes = profile && parsed.include.has('notes') ? await loadNotes(db, profile.id) : [];
    const people = await getPeopleNames([
      profile?.created_by ?? '',
      profile?.updated_by ?? '',
      ...notes.slice(0, parsed.notesLimit).map((n) => n.author_email),
    ]);

    return shapeProfile(
      { memberId, fallbackName, profile, fields, notes, snapshot, people },
      parsed,
      Date.now()
    );
  },
};
