// What Pyre Agent reads for Find a Time (/admin/schedule/find-a-time): the
// times on which a group of staff are all free — for a meeting, a training,
// or a shift the group works together — across a date window, at a length
// and time of day the question names.
//
// Same gate as the page: schedule:manage (or an admin holding the schedule
// page). The page exists to end in "create shift + assign everyone", so it
// redirects everyone else to their own Availability tab.
//
// Same availability logic as the page's island (ScheduleFindTime): someone is
// busy during their time off (@pyre/schedule-core busyIntervalsFor — trip
// ranges and recurring weekly patterns) and during their existing shift
// assignments (the assignment's own times; cancelled shifts and drafts under
// review do not count). Where the page tests one fixed window per day, this
// finds every common free block inside earliest–latest that is at least the
// requested length, so "a 2-hour slot this weekend" and the page's "14:30–
// 20:30" (duration = the whole window) are both one call.
//
// A result says who is busy, never why beyond "time off" or the shift they
// are on: time-off notes stay on the Availability tab. People are named by
// display name; emails are read only to recognise "me".
//
// Pure computation (parseFindTimeInput, findCommonTime) is split from the
// reads so find-a-time.test.ts pins it down without a database. Server-only.

import {
  addDays,
  busyIntervalsFor,
  CONFIRMED_HORIZON_DAYS,
  canLeadShift,
  DOW_LABELS,
  firstTentativeDate,
  minutesToTime,
  type TimeOffRow,
  timeToMinutes,
  todayEastern,
  utcToEastern,
} from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { hasScheduleManage, type PageAccess } from '@/components/admin/adminTools';
import { normalizeEmail } from '@/lib/email/address';
import { getConfirmedHorizonDays } from '@/lib/schedule/settings';
import type { AgentRead, AgentReader, ReadError } from './types';

export const FIND_A_TIME_HREF = '/admin/schedule/find-a-time';

export const DEFAULT_FIND_DAYS = 7;
export const MAX_FIND_DAYS = 31;
export const DEFAULT_DURATION_MIN = 60;
export const MIN_DURATION_MIN = 15;
export const MAX_DURATION_MIN = 12 * 60;
export const DEFAULT_EARLIEST = '08:00';
export const DEFAULT_LATEST = '22:00';
export const DEFAULT_SLOT_LIMIT = 10;
export const MAX_SLOT_LIMIT = 50;
export const MAX_PEOPLE = 12;
/** Near misses listed when (almost) nothing fits everyone. */
const MAX_CLOSEST = 5;
const CLOSEST_WHEN_FEWER_THAN = 3;
/** Granularity of "now" on today and of near-miss start times. */
const STEP_MIN = 15;
const MAX_NAME = 60;
const DAY_MIN = 24 * 60;

/** Words in `people` that stand for a group rather than a name. */
const LEADS_WORDS = new Set(['leads', 'shift leads', 'all leads', 'the leads']);

export type DayFilter = 'any' | 'weekdays' | 'weekends';

export interface FindTimeInput {
  /** As asked: display names, "me", or "leads". */
  people: string[];
  from: string;
  to: string;
  durationMin: number;
  earliestMin: number;
  latestMin: number;
  /** 0 = Sunday .. 6 = Saturday; the days of the week searched. */
  weekdays: number[];
  limit: number;
}

// --- Input ---

/** Minutes past midnight → "HH:MM", with the end of the day as "24:00". */
const clock = (min: number) => (min >= DAY_MIN ? '24:00' : minutesToTime(min));

const text = (value: unknown, max = MAX_NAME): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

const isDate = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

/**
 * A time of day in minutes: "14:30", "9:00", "9", "2pm", "2:30 pm", "noon",
 * "midnight" (as an end, 24:00). Null when it is none of those.
 */
export function parseClock(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 24) {
    return value * 60;
  }
  const s = text(value, 12).toLowerCase().replace(/\s+/g, '');
  if (!s) return null;
  if (s === 'noon') return 12 * 60;
  if (s === 'midnight') return DAY_MIN;
  const m = /^(\d{1,2})(?::(\d{2}))?(am|pm|a|p)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    const pm = m[3].startsWith('p');
    h = (h % 12) + (pm ? 12 : 0);
  }
  const total = h * 60 + min;
  return total >= 0 && total <= DAY_MIN ? total : null;
}

const DAY_NAMES: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

/** "weekdays", "weekends", "any", or a list of day names ("sat", "Sunday"). */
export function parseDays(value: unknown): number[] {
  const all = [0, 1, 2, 3, 4, 5, 6];
  if (Array.isArray(value) || (typeof value === 'string' && value.includes(','))) {
    const list = (Array.isArray(value) ? value : (value as string).split(','))
      .map((v) => DAY_NAMES[text(v, 12).toLowerCase().slice(0, 3)])
      .filter((d): d is number => d !== undefined);
    return list.length > 0 ? [...new Set(list)].sort() : all;
  }
  const word = text(value, 12).toLowerCase();
  if (word === 'weekdays' || word === 'weekday') return [1, 2, 3, 4, 5];
  if (word === 'weekends' || word === 'weekend') return [0, 6];
  const one = DAY_NAMES[word.slice(0, 3)];
  return one !== undefined && word.length >= 3 ? [one] : all;
}

/**
 * The model's input, defensively. `people` is required; everything else
 * falls back: the next 7 days from today (at most 31, never before today),
 * 60 minutes between 08:00 and 22:00 any day, 10 slots.
 */
export function parseFindTimeInput(
  input: Record<string, unknown>,
  today: string
): FindTimeInput | ReadError {
  const rawPeople = Array.isArray(input.people)
    ? input.people
    : typeof input.people === 'string'
      ? input.people.split(/,|\band\b|&/)
      : [];
  const people = [...new Set(rawPeople.map((p) => text(p)).filter((p) => p.length > 0))].slice(
    0,
    MAX_PEOPLE
  );
  if (people.length === 0) {
    return { error: 'Name the people to find a time for (people: an array of display names).' };
  }

  let from = isDate(input.from) ? input.from : null;
  let to = isDate(input.to) ? input.to : null;
  if (!from && !to) {
    from = today;
    to = addDays(today, DEFAULT_FIND_DAYS - 1);
  } else if (from && !to) {
    to = addDays(from, DEFAULT_FIND_DAYS - 1);
  } else if (!from && to) {
    from = today;
  }
  if ((from as string) > (to as string)) [from, to] = [to, from];
  if ((from as string) < today) from = today;
  if ((to as string) < (from as string)) to = from;
  const maxTo = addDays(from as string, MAX_FIND_DAYS - 1);
  if ((to as string) > maxTo) to = maxTo;

  let earliestMin = parseClock(input.earliest) ?? timeToMinutes(DEFAULT_EARLIEST);
  const latestMin = parseClock(input.latest) ?? timeToMinutes(DEFAULT_LATEST);
  if (earliestMin >= DAY_MIN) earliestMin = 0;
  if (latestMin <= earliestMin) {
    return {
      error: `The latest time (${clock(latestMin)}) must be after the earliest (${minutesToTime(earliestMin)}).`,
    };
  }

  const rawDuration = input.durationMinutes ?? input.duration;
  const durationMin =
    typeof rawDuration === 'number' && Number.isFinite(rawDuration)
      ? Math.min(Math.max(Math.round(rawDuration), MIN_DURATION_MIN), MAX_DURATION_MIN)
      : DEFAULT_DURATION_MIN;
  if (durationMin > latestMin - earliestMin) {
    return {
      error: `${durationMin} minutes does not fit between ${minutesToTime(earliestMin)} and ${clock(latestMin)}; widen the times or shorten the duration.`,
    };
  }

  const limit =
    typeof input.limit === 'number' && Number.isFinite(input.limit)
      ? Math.min(Math.max(Math.trunc(input.limit), 1), MAX_SLOT_LIMIT)
      : DEFAULT_SLOT_LIMIT;

  return {
    people,
    from: from as string,
    to: to as string,
    durationMin,
    earliestMin,
    latestMin,
    weekdays: parseDays(input.days ?? input.weekdays),
    limit,
  };
}

// --- People ---

export interface GroupMember {
  id: string;
  display_name: string;
  email: string | null;
  active: boolean;
  is_founder: boolean;
  is_shift_lead: boolean;
}

/** Active roster rows matching a name: exact first, then a word starting with it, then anywhere. */
function matchName(roster: GroupMember[], name: string): GroupMember[] {
  const q = name.trim().toLowerCase();
  const lower = (s: GroupMember) => s.display_name.toLowerCase();
  const exact = roster.filter((s) => lower(s) === q);
  if (exact.length > 0) return exact;
  const word = roster.filter((s) =>
    lower(s)
      .split(/\s+/)
      .some((w) => w.startsWith(q))
  );
  if (word.length > 0) return word;
  return roster.filter((s) => lower(s).includes(q));
}

/**
 * The people a request names, from the active roster (the page offers only
 * active people). "me" is the asker; "leads" is every active founder and
 * shift lead. An unknown or ambiguous name is an error the model can relay.
 */
export function resolveGroup(
  staff: GroupMember[],
  names: string[],
  askerEmail: string
): GroupMember[] | ReadError {
  const active = staff.filter((s) => s.active);
  const chosen = new Map<string, GroupMember>();
  for (const name of names) {
    const q = name.toLowerCase();
    if (q === 'me' || q === 'myself' || q === 'i') {
      const wanted = normalizeEmail(askerEmail);
      const self = active.find((s) => s.email && normalizeEmail(s.email) === wanted);
      if (!self) return { error: 'No one on the active roster matches this person’s login.' };
      chosen.set(self.id, self);
      continue;
    }
    if (LEADS_WORDS.has(q)) {
      for (const s of active.filter(canLeadShift)) chosen.set(s.id, s);
      continue;
    }
    const matches = matchName(active, name);
    if (matches.length === 0) {
      const inactive = matchName(
        staff.filter((s) => !s.active),
        name
      );
      return {
        error:
          inactive.length > 0
            ? `${inactive[0].display_name} is not on the active roster.`
            : `No one on the roster is called "${name}".`,
      };
    }
    if (matches.length > 1) {
      return {
        error: `"${name}" matches ${matches.map((m) => m.display_name).join(', ')}; say which one.`,
      };
    }
    chosen.set(matches[0].id, matches[0]);
  }
  if (chosen.size === 0) return { error: 'No one on the active roster matched.' };
  return [...chosen.values()];
}

// --- The search ---

/** One existing shift assignment, on its shift's date, in wall-clock minutes. */
export interface AssignedBlock {
  staffId: string;
  date: string;
  startMin: number;
  endMin: number;
  shiftLabel: string;
}

interface Block {
  startMin: number;
  endMin: number;
  why: string;
}

export interface FindTimeData {
  group: Array<Pick<GroupMember, 'id' | 'display_name' | 'is_founder' | 'is_shift_lead'>>;
  timeOff: TimeOffRow[];
  assignments: AssignedBlock[];
  /** Active (non-draft, non-cancelled) shifts per date, for context. */
  shiftsByDate: Map<string, number>;
}

export interface FindTimeClock {
  today: string;
  /** Minutes past midnight ET right now; slots today start after it. */
  nowMin: number;
  /** First date whose schedule is still tentative. */
  tentativeFrom: string;
}

/** Time off and assignments for one person on one date, clipped to the day. */
function busyFor(data: FindTimeData, staffId: string, date: string): Block[] {
  const off = busyIntervalsFor(data.timeOff, staffId, date).map((b) => ({
    startMin: b.startMin,
    endMin: b.endMin,
    why: 'time off',
  }));
  const on = data.assignments
    .filter((a) => a.staffId === staffId && a.date === date)
    .map((a) => ({
      startMin: a.startMin,
      endMin: a.endMin,
      why: `on shift "${a.shiftLabel}" ${minutesToTime(a.startMin)}–${minutesToTime(a.endMin % DAY_MIN)}`,
    }));
  return [...off, ...on];
}

const overlaps = (b: { startMin: number; endMin: number }, start: number, end: number) =>
  b.startMin < end && b.endMin > start;

/** The gaps in [lo, hi) not covered by any block (ends exclusive, as coverageStatus). */
export function freeGaps(
  blocks: ReadonlyArray<{ startMin: number; endMin: number }>,
  lo: number,
  hi: number
): Array<{ startMin: number; endMin: number }> {
  const sorted = blocks.filter((b) => overlaps(b, lo, hi)).sort((a, b) => a.startMin - b.startMin);
  const gaps: Array<{ startMin: number; endMin: number }> = [];
  let cursor = lo;
  for (const b of sorted) {
    if (b.startMin > cursor) gaps.push({ startMin: cursor, endMin: Math.min(b.startMin, hi) });
    cursor = Math.max(cursor, b.endMin);
    if (cursor >= hi) break;
  }
  if (cursor < hi) gaps.push({ startMin: cursor, endMin: hi });
  return gaps;
}

const weekdayOf = (date: string) => DOW_LABELS[new Date(`${date}T00:00:00Z`).getUTCDay()];
const dowOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

export function scheduleDayUrl(date: string): string {
  return `/admin/schedule?view=week&date=${encodeURIComponent(date)}`;
}

/**
 * Every block in the window when the whole group is free for at least the
 * duration, soonest first; and, when that comes up (nearly) empty, the days
 * that came closest — the most people free for one stretch of the duration,
 * with who is busy and on what. Pure.
 */
export function findCommonTime(data: FindTimeData, input: FindTimeInput, now: FindTimeClock) {
  const slots: Array<{
    date: string;
    weekday: string;
    start: string;
    end: string;
    minutes: number;
    tentative: boolean;
    shiftsThatDay: number;
    url: string;
  }> = [];
  const near: Array<{
    date: string;
    weekday: string;
    start: string;
    end: string;
    freeCount: number;
    free: string[];
    busy: Array<{ person: string; why: string[] }>;
  }> = [];
  let daysSearched = 0;

  for (let date = input.from; date <= input.to; date = addDays(date, 1)) {
    if (!input.weekdays.includes(dowOf(date))) continue;
    let lo = input.earliestMin;
    if (date === now.today) {
      lo = Math.max(lo, Math.ceil(now.nowMin / STEP_MIN) * STEP_MIN);
    }
    const hi = input.latestMin;
    if (lo + input.durationMin > hi) continue;
    daysSearched += 1;

    const busyByPerson = data.group.map((p) => ({ person: p, blocks: busyFor(data, p.id, date) }));
    const gaps = freeGaps(
      busyByPerson.flatMap((b) => b.blocks),
      lo,
      hi
    ).filter((g) => g.endMin - g.startMin >= input.durationMin);

    for (const g of gaps) {
      slots.push({
        date,
        weekday: weekdayOf(date),
        start: clock(g.startMin),
        end: clock(g.endMin),
        minutes: g.endMin - g.startMin,
        tentative: date >= now.tentativeFrom,
        shiftsThatDay: data.shiftsByDate.get(date) ?? 0,
        url: scheduleDayUrl(date),
      });
    }
    if (gaps.length > 0) continue;

    // The best single stretch of the duration this day: most people free,
    // earliest on a tie. A day nobody is free on is no near miss.
    let best: { start: number; free: typeof busyByPerson } | null = null;
    for (let s = lo; s + input.durationMin <= hi; s += STEP_MIN) {
      const free = busyByPerson.filter(
        (b) => !b.blocks.some((x) => overlaps(x, s, s + input.durationMin))
      );
      if (!best || free.length > best.free.length) best = { start: s, free };
    }
    if (!best || best.free.length === 0) continue;
    const start = best.start;
    const end = start + input.durationMin;
    const freeIds = new Set(best.free.map((b) => b.person.id));
    near.push({
      date,
      weekday: weekdayOf(date),
      start: clock(start),
      end: clock(end),
      freeCount: best.free.length,
      free: best.free.map((b) => b.person.display_name),
      busy: busyByPerson
        .filter((b) => !freeIds.has(b.person.id))
        .map((b) => ({
          person: b.person.display_name,
          why: [...new Set(b.blocks.filter((x) => overlaps(x, start, end)).map((x) => x.why))],
        })),
    });
  }

  const shown = slots.slice(0, input.limit);
  near.sort((a, b) => b.freeCount - a.freeCount || a.date.localeCompare(b.date));
  return {
    window: { from: input.from, to: input.to },
    people: data.group.map((p) => p.display_name),
    groupHasLead: data.group.some(canLeadShift),
    durationMinutes: input.durationMin,
    between: { earliest: clock(input.earliestMin), latest: clock(input.latestMin) },
    days: input.weekdays.map((d) => DOW_LABELS[d]),
    daysSearched,
    count: slots.length,
    truncated: slots.length > shown.length,
    slots: shown,
    ...(slots.length < CLOSEST_WHEN_FEWER_THAN && near.length > 0
      ? { closest: near.slice(0, MAX_CLOSEST) }
      : {}),
  };
}

// --- Reads ---

async function loadFindTimeData(
  db: SupabaseClient,
  group: GroupMember[],
  input: FindTimeInput
): Promise<FindTimeData> {
  const ids = group.map((g) => g.id);
  const [timeOffRes, shiftsRes] = await Promise.all([
    db.from('time_off').select('*').in('staff_id', ids),
    // The board as the page loads it: no drafts under review, no cancelled shifts.
    db
      .from('shifts')
      .select('id, shift_date, label, status')
      .gte('shift_date', input.from)
      .lte('shift_date', input.to)
      .eq('is_draft', false)
      .neq('status', 'cancelled'),
  ]);
  if (timeOffRes.error) throw new Error(timeOffRes.error.message);
  if (shiftsRes.error) throw new Error(shiftsRes.error.message);
  const shifts = (shiftsRes.data ?? []) as Array<{
    id: string;
    shift_date: string;
    label: string;
  }>;

  const shiftsByDate = new Map<string, number>();
  for (const s of shifts) shiftsByDate.set(s.shift_date, (shiftsByDate.get(s.shift_date) ?? 0) + 1);

  let assignments: AssignedBlock[] = [];
  if (shifts.length > 0) {
    const { data, error } = await db
      .from('shift_assignments')
      .select('shift_id, staff_id, starts_at, ends_at')
      .in(
        'shift_id',
        shifts.map((s) => s.id)
      )
      .in('staff_id', ids)
      .eq('is_draft', false);
    if (error) throw new Error(error.message);
    const byId = new Map(shifts.map((s) => [s.id, s]));
    assignments = (
      (data ?? []) as Array<{
        shift_id: string;
        staff_id: string;
        starts_at: string;
        ends_at: string;
      }>
    ).flatMap((a) => {
      const shift = byId.get(a.shift_id);
      if (!shift) return [];
      const startMin = timeToMinutes(a.starts_at);
      const endRaw = timeToMinutes(a.ends_at);
      return [
        {
          staffId: a.staff_id,
          date: shift.shift_date,
          startMin,
          // An assignment past midnight runs to the end of its shift's day here.
          endMin: endRaw > startMin ? endRaw : DAY_MIN,
          shiftLabel: shift.label,
        },
      ];
    });
  }

  return {
    group,
    timeOff: (timeOffRes.data ?? []) as TimeOffRow[],
    assignments,
    shiftsByDate,
  };
}

async function findATimeForAgent(
  db: SupabaseClient,
  reader: AgentReader,
  raw: Record<string, unknown>
): Promise<Record<string, unknown> | ReadError> {
  const nowIso = new Date().toISOString();
  const today = todayEastern();
  const input = parseFindTimeInput(raw, today);
  if ('error' in input) return input;

  const { data, error } = await db
    .from('staff')
    .select('id, display_name, email, active, is_founder, is_shift_lead')
    .order('display_name');
  if (error) throw new Error(error.message);
  const group = resolveGroup((data ?? []) as GroupMember[], input.people, reader.email);
  if ('error' in group) return group;

  const [rows, horizonDays] = await Promise.all([
    loadFindTimeData(db, group, input),
    getConfirmedHorizonDays().catch(() => CONFIRMED_HORIZON_DAYS),
  ]);

  return {
    today,
    ...findCommonTime(rows, input, {
      today,
      nowMin: utcToEastern(nowIso).minutes,
      tentativeFrom: firstTentativeDate(today, horizonDays),
    }),
    url: FIND_A_TIME_HREF,
  };
}

export const findATimeRead: AgentRead = {
  // The page's own gate (find-a-time.astro): the schedule's manage side.
  canRead: (access: PageAccess) => hasScheduleManage(access),
  noAccess:
    'Find a Time is for people who manage the schedule; this person can see their own availability on the Availability tab.',
  read: findATimeForAgent,
};
