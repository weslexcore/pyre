// What Pyre Agent reads of the staff schedule beyond the shifts themselves,
// on behalf of the person in the conversation: the requests people make
// (to work a shift, for a sub, to swap, to change their hours), availability
// (time off and shift preferences), duties (the catalog, who is trained, and
// who does each off-shift duty), the timesheet (hours by week, stipends, and
// pay where the person may see pay), and the change log. Each is its own op
// on /api/agent/pyre and its own agent tool, so a question pulls in only the
// slice it needs.
//
// Visibility is the dashboard's, rule for rule, resolved fresh from the
// person's grants on every call (ScheduleViewer):
//   - requests: the manage side sees everyone's, with reasons and notes; an
//     employee sees their own, plus every open sub request (anyone may claim
//     one) and the swap offers on them — without the requester's reason or
//     an offer's note unless they are a party (schedule-board.ts).
//   - availability: the manage side sees everyone's time off and shift
//     preferences; an employee only their own (schedule-time-off.ts,
//     schedule-board.ts redactPay).
//   - duties: everyone on the schedule reads the catalog, who is trained,
//     and the off-shift duty assignments (shift-duties.ts, schedule-board.ts).
//   - timesheet: everyone's hours for schedule:manage or schedule:timesheet,
//     otherwise only their own; pay amounts only with schedule:timesheet,
//     and always for their own hours (timesheet.astro, schedule-board.ts).
//   - change log: schedule:changes only (schedule-changes.ts).
// Emails, calendar tokens, Momence ids and dashboard grants never leave
// through any of it: people are named by display name.
//
// Shapes are compact and flat — the model reads them, not a page — with
// dashboard links it can cite. Pure shaping is split from the reads so
// schedule-reads.test.ts pins it down without a database. Server-only.

import {
  addDays,
  applyStipends,
  assignmentHours,
  busyIntervalOn,
  DOW_LABELS,
  type DutyAssignmentRow,
  type DutyCatalog,
  type DutyTrainingRow,
  dutyLabel,
  type HoursChangeRequestRow,
  offShiftOccurrences,
  type PayRules,
  priceWeek,
  rollupHours,
  type ShiftAssignmentRow,
  type ShiftRequestRow,
  type ShiftRow,
  type StaffRow,
  type StaffStipendRow,
  type StipendOverrideRow,
  type SubRequestRow,
  type SubSwapOfferRow,
  type TimeOffRow,
  todayEastern,
  weekStartOf,
} from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  hasScheduleChanges,
  hasScheduleManage,
  hasScheduleTimesheet,
  type PageAccess,
} from '@/components/admin/adminTools';
import { normalizeEmail } from '@/lib/email/address';
import type { ChangeEntityType, ScheduleChangeRow } from '@/lib/schedule/change-log';
import { loadScheduleEventDates } from '@/lib/schedule/core-hours';
import { loadDutyCatalog, loadDutyTrainingRows } from '@/lib/schedule/duties';
import { loadPayRules } from '@/lib/schedule/pay-rules';

export const SCHEDULE_HREF = '/admin/schedule';
export const TIMESHEET_HREF = '/admin/schedule/timesheet';
export const AVAILABILITY_HREF = '/admin/schedule/availability';
export const DUTIES_HREF = '/admin/schedule/duties';
export const CHANGES_HREF = '/admin/schedule/changes';

/** The widest window any read takes, in days. */
export const MAX_WINDOW_DAYS = 366;
/** The timesheet is capped tighter: it is a row per person per week. */
export const MAX_TIMESHEET_DAYS = 26 * 7;
/** Per-day off-shift duty slots are listed for at most this many days. */
export const MAX_DUTY_DAYS = 31;
/** Per-day "who is out" is listed for at most this many days. */
export const MAX_OUT_DAYS = 31;
const MAX_ROWS = 200;
const DEFAULT_ROWS = 60;
const MAX_CHANGES = 200;
const DEFAULT_CHANGES = 40;
const TEXT_PREVIEW = 400;

// --- Who is asking ---

/** The person in the conversation as the schedule sees them. */
export interface ScheduleViewer {
  /** Their staff row's id, matched by login email; null when none matches. */
  selfId: string | null;
  /** schedule:manage (or admin): everyone's requests, time off and preferences. */
  canManage: boolean;
  /** Everyone's hours on the timesheet: the manage side or schedule:timesheet. */
  canViewAllHours: boolean;
  /** Other people's pay: schedule:timesheet (or an admin holding the page). */
  canViewPay: boolean;
  /** The change log: schedule:changes (or an admin holding the page). */
  canViewChanges: boolean;
}

/** The fields of a staff row these reads use. Emails are for matching only. */
export type RosterRow = Pick<
  StaffRow,
  | 'id'
  | 'display_name'
  | 'email'
  | 'active'
  | 'is_founder'
  | 'is_shift_lead'
  | 'pay_rate'
  | 'target_hours_per_week'
  | 'min_shifts_per_week'
  | 'preferred_shifts_per_week'
  | 'max_shifts_per_week'
  | 'scheduling_notes'
>;

const ROSTER_COLUMNS =
  'id, display_name, email, active, is_founder, is_shift_lead, pay_rate, target_hours_per_week, min_shifts_per_week, preferred_shifts_per_week, max_shifts_per_week, scheduling_notes';

export function viewerFor(access: PageAccess, staff: RosterRow[], email: string): ScheduleViewer {
  const wanted = normalizeEmail(email);
  const self = wanted ? staff.find((s) => normalizeEmail(s.email ?? '') === wanted) : undefined;
  const canManage = hasScheduleManage(access);
  const canViewPay = hasScheduleTimesheet(access);
  return {
    selfId: self?.id ?? null,
    canManage,
    canViewAllHours: canManage || canViewPay,
    canViewPay,
    canViewChanges: hasScheduleChanges(access),
  };
}

export async function loadRoster(db: SupabaseClient): Promise<RosterRow[]> {
  const { data, error } = await db.from('staff').select(ROSTER_COLUMNS).order('display_name');
  if (error) throw new Error(error.message);
  return (data ?? []) as RosterRow[];
}

/** id → display name, and email → display name for the decided_by columns. */
function namesOf(staff: RosterRow[]) {
  const byId = new Map(staff.map((s) => [s.id, s.display_name]));
  const byEmail = new Map(
    staff
      .filter((s) => s.email)
      .map((s) => [normalizeEmail(s.email as string), s.display_name] as const)
  );
  return {
    id: (id: string | null | undefined) => (id ? (byId.get(id) ?? 'Unknown') : null),
    // A decider missing from the roster is named as "a manager", never by email.
    email: (email: string | null | undefined) =>
      email ? (byEmail.get(normalizeEmail(email)) ?? 'a manager') : null,
  };
}

/** Roster rows matching a name: exact first, then a word starting with it, then anywhere in it. */
export function findPeople(staff: RosterRow[], name: string): RosterRow[] {
  const q = name.trim().toLowerCase();
  if (!q) return [];
  const lower = (s: RosterRow) => s.display_name.toLowerCase();
  const exact = staff.filter((s) => lower(s) === q);
  if (exact.length > 0) return exact;
  const word = staff.filter((s) =>
    lower(s)
      .split(/\s+/)
      .some((w) => w.startsWith(q))
  );
  if (word.length > 0) return word;
  return staff.filter((s) => lower(s).includes(q));
}

/**
 * The staff ids a read covers. "me" is the viewer; a name narrows to that
 * person, which an employee may only do for themselves on the private
 * reads (`privateRead`); otherwise null = everyone the viewer may see.
 */
export function resolvePerson(
  staff: RosterRow[],
  viewer: ScheduleViewer,
  person: string | undefined,
  privateRead: boolean
): { ids: Set<string> | null } | { error: string } {
  if (!person || person.trim().toLowerCase() === 'everyone') {
    return { ids: privateRead && !viewer.canManage ? selfOnly(viewer) : null };
  }
  if (person.trim().toLowerCase() === 'me') return { ids: selfOnly(viewer) };
  const matches = findPeople(staff, person);
  if (matches.length === 0) return { error: `No one on the roster is called "${person}".` };
  if (matches.length > 1) {
    return {
      error: `"${person}" matches ${matches.map((m) => m.display_name).join(', ')}; say which one.`,
    };
  }
  const match = matches[0];
  if (privateRead && !viewer.canManage && match.id !== viewer.selfId) {
    return {
      error: `Only schedule managers can see ${match.display_name}'s; this person sees only their own.`,
    };
  }
  return { ids: new Set([match.id]) };
}

function selfOnly(viewer: ScheduleViewer): Set<string> {
  return new Set(viewer.selfId ? [viewer.selfId] : []);
}

// --- Small formatting helpers ---

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDate(value: unknown): value is string {
  return typeof value === 'string' && DATE_RE.test(value);
}

/** Mon/Tue/... for a YYYY-MM-DD date. */
export function weekdayOf(date: string): string {
  return DOW_LABELS[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

/** HH:MM:SS → HH:MM. */
function clock(time: string | null | undefined): string | null {
  return time ? time.slice(0, 5) : null;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function preview(text: string | null | undefined, max = TEXT_PREVIEW): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/** The board on the week holding `date`; with a shift, scrolled to it and ringed. */
export function scheduleWeekUrl(date: string, shiftId?: string): string {
  const week = `${SCHEDULE_HREF}?view=week&date=${encodeURIComponent(date)}`;
  return shiftId ? `${week}&shift=${encodeURIComponent(shiftId)}` : week;
}

/**
 * The date window a read covers: the given edges, or `defaultDays` from
 * today (or around the one edge given); reversed edges are swapped and the
 * far end is cut at `maxDays`.
 */
export function resolveWindow(
  input: { from?: unknown; to?: unknown },
  today: string,
  defaults: { back: number; ahead: number },
  maxDays = MAX_WINDOW_DAYS
): { from: string; to: string } {
  let from = isDate(input.from) ? input.from : null;
  let to = isDate(input.to) ? input.to : null;
  const span = defaults.back + defaults.ahead;
  if (!from && !to) {
    from = addDays(today, -defaults.back);
    to = addDays(today, defaults.ahead);
  } else if (from && !to) {
    to = addDays(from, span);
  } else if (!from && to) {
    from = addDays(to, -span);
  }
  if ((from as string) > (to as string)) [from, to] = [to, from];
  const maxTo = addDays(from as string, maxDays - 1);
  if ((to as string) > maxTo) to = maxTo;
  return { from: from as string, to: to as string };
}

function limitOf(raw: unknown, fallback: number, max: number): number {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(Math.max(Math.trunc(raw), 1), max)
    : fallback;
}

type ShiftRef = Pick<ShiftRow, 'id' | 'shift_date' | 'label' | 'starts_at' | 'ends_at' | 'status'>;

function shiftLine(shift: ShiftRef | undefined) {
  if (!shift) return null;
  return {
    date: shift.shift_date,
    weekday: weekdayOf(shift.shift_date),
    label: shift.label,
    startsAt: clock(shift.starts_at),
    endsAt: clock(shift.ends_at),
    cancelled: shift.status === 'cancelled',
  };
}

// --- Requests: shift requests, sub requests, swap offers, hours changes ---

export const REQUEST_TYPES = ['shift', 'sub', 'swap', 'hours'] as const;
export type RequestType = (typeof REQUEST_TYPES)[number];

export interface RequestsInput {
  /** One kind, or every kind (default). */
  type?: RequestType | 'all';
  /** open = waiting on a decision (default); decided = approved, denied, claimed…; all. */
  status?: 'open' | 'decided' | 'all';
  /** Whose: a name, "me", or everyone the viewer may see (default). */
  person?: string;
  /** Shift-date window. */
  from?: string;
  to?: string;
  limit?: number;
}

export interface RequestRows {
  shifts: Map<string, ShiftRef>;
  shiftRequests: ShiftRequestRow[];
  subRequests: SubRequestRow[];
  swapOffers: SubSwapOfferRow[];
  hoursChanges: HoursChangeRequestRow[];
}

const OPEN_STATUS: Record<RequestType, string> = {
  shift: 'pending',
  sub: 'open',
  swap: 'pending',
  hours: 'pending',
};

function statusMatches(type: RequestType, status: string, want: RequestsInput['status']): boolean {
  if (want === 'all') return true;
  const open = status === OPEN_STATUS[type];
  return want === 'decided' ? !open : open;
}

/**
 * Every request the viewer may see, shaped and filtered. Pure: the rows
 * come from loadRequestRows. `ids` is the person filter (null = everyone
 * visible); visibility is applied here regardless of it.
 */
export function shapeRequests(
  rows: RequestRows,
  staff: RosterRow[],
  catalog: DutyCatalog,
  viewer: ScheduleViewer,
  input: RequestsInput,
  ids: Set<string> | null
) {
  const name = namesOf(staff);
  const self = viewer.selfId;
  const want = input.status ?? 'open';
  const types = new Set<RequestType>(
    input.type && input.type !== 'all' ? [input.type] : REQUEST_TYPES
  );
  const about = (staffId: string) => ids === null || ids.has(staffId);
  const subById = new Map(rows.subRequests.map((s) => [s.id, s]));

  // Employees see their own shift and hours requests only.
  const ownOrManage = (staffId: string) => viewer.canManage || staffId === self;

  const shiftRequests = types.has('shift')
    ? rows.shiftRequests
        .filter((r) => ownOrManage(r.staff_id) && about(r.staff_id))
        .filter((r) => statusMatches('shift', r.status, want))
        .map((r) => ({
          id: r.id,
          type: 'shift' as const,
          person: name.id(r.staff_id),
          isMine: r.staff_id === self,
          shift: shiftLine(rows.shifts.get(r.shift_id)),
          requestedStartsAt: clock(r.requested_starts_at),
          requestedEndsAt: clock(r.requested_ends_at),
          note: preview(r.note),
          status: r.status,
          requestedAt: r.created_at,
          decidedBy: name.email(r.decided_by),
          decidedAt: r.decided_at,
          decisionNote: preview(r.decision_note),
          url: scheduleWeekUrl(
            rows.shifts.get(r.shift_id)?.shift_date ?? r.created_at.slice(0, 10),
            rows.shifts.has(r.shift_id) ? r.shift_id : undefined
          ),
        }))
    : [];

  // Open subs are everyone's business (anyone may claim one); decided ones
  // are the requester's, the claimer's, and the managers'.
  const subVisible = (s: SubRequestRow) =>
    viewer.canManage ||
    s.requester_staff_id === self ||
    s.claimed_by_staff_id === self ||
    s.status === 'open';
  const subRequests = types.has('sub')
    ? rows.subRequests
        .filter(subVisible)
        .filter(
          (s) =>
            about(s.requester_staff_id) ||
            (s.claimed_by_staff_id ? about(s.claimed_by_staff_id) : false)
        )
        .filter((s) => statusMatches('sub', s.status, want))
        .map((s) => {
          const party = viewer.canManage || s.requester_staff_id === self;
          return {
            id: s.id,
            type: 'sub' as const,
            requestedBy: name.id(s.requester_staff_id),
            isMine: s.requester_staff_id === self,
            shift: shiftLine(rows.shifts.get(s.shift_id)),
            startsAt: clock(s.starts_at),
            endsAt: clock(s.ends_at),
            hours: round1(assignmentHours(s.starts_at, s.ends_at)),
            duties: s.duties.map((key) => dutyLabel(catalog, key)),
            isEmergency: s.is_emergency,
            // Why someone needs a sub is between them and the managers.
            reason: party ? preview(s.reason) : null,
            status: s.status,
            claimedBy: name.id(s.claimed_by_staff_id),
            claimedAt: s.claimed_at,
            notifiedCount: viewer.canManage ? s.notified_count : undefined,
            requestedAt: s.created_at,
            url: scheduleWeekUrl(
              rows.shifts.get(s.shift_id)?.shift_date ?? s.created_at.slice(0, 10),
              rows.shifts.has(s.shift_id) ? s.shift_id : undefined
            ),
          };
        })
    : [];

  // A pending offer on an open sub is on the board for everyone; anything
  // else (and the offer's note) belongs to the two people and the managers.
  const swapOffers = types.has('swap')
    ? rows.swapOffers
        .filter((o) => {
          const sub = subById.get(o.sub_request_id);
          const party =
            viewer.canManage || o.offerer_staff_id === self || sub?.requester_staff_id === self;
          return party || (o.status === 'pending' && sub?.status === 'open');
        })
        .filter((o) => {
          const sub = subById.get(o.sub_request_id);
          return about(o.offerer_staff_id) || (sub ? about(sub.requester_staff_id) : false);
        })
        .filter((o) => statusMatches('swap', o.status, want))
        .map((o) => {
          const sub = subById.get(o.sub_request_id);
          const party =
            viewer.canManage || o.offerer_staff_id === self || sub?.requester_staff_id === self;
          return {
            id: o.id,
            type: 'swap' as const,
            offeredBy: name.id(o.offerer_staff_id),
            offeredTo: sub ? name.id(sub.requester_staff_id) : null,
            isMine: o.offerer_staff_id === self,
            isToMe: sub?.requester_staff_id === self,
            subRequestId: o.sub_request_id,
            /** The shift the offerer would take (the one the requester asked a sub for). */
            takes: shiftLine(sub ? rows.shifts.get(sub.shift_id) : undefined),
            /** The offerer's own shift the requester would take in return. */
            gives: shiftLine(rows.shifts.get(o.offered_shift_id)),
            givesStartsAt: clock(o.starts_at),
            givesEndsAt: clock(o.ends_at),
            note: party ? preview(o.note) : null,
            status: o.status,
            offeredAt: o.created_at,
            decidedAt: o.decided_at,
          };
        })
    : [];

  const hoursChanges = types.has('hours')
    ? rows.hoursChanges
        .filter((r) => ownOrManage(r.staff_id) && about(r.staff_id))
        .filter((r) => statusMatches('hours', r.status, want))
        .map((r) => ({
          id: r.id,
          type: 'hours' as const,
          person: name.id(r.staff_id),
          isMine: r.staff_id === self,
          shift: shiftLine(rows.shifts.get(r.shift_id)),
          fromStartsAt: clock(r.from_starts_at),
          fromEndsAt: clock(r.from_ends_at),
          requestedStartsAt: clock(r.requested_starts_at),
          requestedEndsAt: clock(r.requested_ends_at),
          hoursDelta: round1(
            assignmentHours(r.requested_starts_at, r.requested_ends_at) -
              assignmentHours(r.from_starts_at, r.from_ends_at)
          ),
          note: preview(r.note),
          status: r.status,
          requestedAt: r.created_at,
          decidedBy: name.email(r.decided_by),
          decidedAt: r.decided_at,
          decisionNote: preview(r.decision_note),
          url: scheduleWeekUrl(
            rows.shifts.get(r.shift_id)?.shift_date ?? r.created_at.slice(0, 10),
            rows.shifts.has(r.shift_id) ? r.shift_id : undefined
          ),
        }))
    : [];

  const byShiftDate = <T extends { shift: { date: string } | null; requestedAt: string }>(
    a: T,
    b: T
  ) =>
    (a.shift?.date ?? '').localeCompare(b.shift?.date ?? '') ||
    a.requestedAt.localeCompare(b.requestedAt);
  shiftRequests.sort(byShiftDate);
  subRequests.sort(byShiftDate);
  hoursChanges.sort(byShiftDate);
  swapOffers.sort((a, b) => a.offeredAt.localeCompare(b.offeredAt));

  const limit = limitOf(input.limit, DEFAULT_ROWS, MAX_ROWS);
  const counts = {
    shiftRequests: shiftRequests.length,
    subRequests: subRequests.length,
    swapOffers: swapOffers.length,
    hoursChanges: hoursChanges.length,
  };
  return {
    counts,
    truncated: Object.values(counts).some((n) => n > limit),
    shiftRequests: shiftRequests.slice(0, limit),
    subRequests: subRequests.slice(0, limit),
    swapOffers: swapOffers.slice(0, limit),
    hoursChanges: hoursChanges.slice(0, limit),
  };
}

async function loadRequestRows(
  db: SupabaseClient,
  window: { from: string; to: string },
  types: Set<RequestType>
): Promise<RequestRows> {
  const none = Promise.resolve({ data: [], error: null });
  const inWindow = <T>(table: string) =>
    db
      .from(table)
      .select('*, shifts!inner(id, shift_date, label, starts_at, ends_at, status)')
      .gte('shifts.shift_date', window.from)
      .lte('shifts.shift_date', window.to)
      .order('created_at')
      .limit(1000) as unknown as Promise<{ data: T[] | null; error: { message: string } | null }>;

  // Swap offers hang off sub requests, so they need the subs either way.
  const wantSubs = types.has('sub') || types.has('swap');
  const [requestsRes, subsRes, changesRes] = await Promise.all([
    types.has('shift') ? inWindow<ShiftRequestRow & { shifts: ShiftRef }>('shift_requests') : none,
    wantSubs ? inWindow<SubRequestRow & { shifts: ShiftRef }>('sub_requests') : none,
    types.has('hours')
      ? inWindow<HoursChangeRequestRow & { shifts: ShiftRef }>('hours_change_requests')
      : none,
  ]);
  for (const res of [requestsRes, subsRes, changesRes]) {
    if (res.error) throw new Error(res.error.message);
  }

  const shifts = new Map<string, ShiftRef>();
  const strip = <T extends { shifts: ShiftRef }>(rows: T[] | null): Omit<T, 'shifts'>[] =>
    (rows ?? []).map(({ shifts: shift, ...row }) => {
      if (shift) shifts.set(shift.id, shift);
      return row;
    });
  const shiftRequests = strip(requestsRes.data as Array<ShiftRequestRow & { shifts: ShiftRef }>);
  const subRequests = strip(subsRes.data as Array<SubRequestRow & { shifts: ShiftRef }>);
  const hoursChanges = strip(
    changesRes.data as Array<HoursChangeRequestRow & { shifts: ShiftRef }>
  );

  let swapOffers: SubSwapOfferRow[] = [];
  if (types.has('swap') && subRequests.length > 0) {
    const { data, error } = await db
      .from('sub_swap_offers')
      .select('*')
      .in(
        'sub_request_id',
        subRequests.map((s) => s.id)
      )
      .order('created_at');
    if (error) throw new Error(error.message);
    swapOffers = (data ?? []) as SubSwapOfferRow[];
    const missing = [...new Set(swapOffers.map((o) => o.offered_shift_id))].filter(
      (id) => !shifts.has(id)
    );
    if (missing.length > 0) {
      const extra = await db
        .from('shifts')
        .select('id, shift_date, label, starts_at, ends_at, status')
        .in('id', missing);
      if (extra.error) throw new Error(extra.error.message);
      for (const s of (extra.data ?? []) as ShiftRef[]) shifts.set(s.id, s);
    }
  }

  return {
    shifts,
    shiftRequests: shiftRequests as ShiftRequestRow[],
    subRequests: subRequests as SubRequestRow[],
    swapOffers,
    hoursChanges: hoursChanges as HoursChangeRequestRow[],
  };
}

export async function scheduleRequestsForAgent(
  db: SupabaseClient,
  access: PageAccess,
  email: string,
  input: RequestsInput
) {
  const staff = await loadRoster(db);
  const viewer = viewerFor(access, staff, email);
  // Not private as a whole: open subs are everyone's. Narrowing to someone
  // else still only shows an employee what is public about them.
  const person = resolvePerson(staff, viewer, input.person, false);
  if ('error' in person) return { error: person.error };
  const today = todayEastern();
  const status = input.status ?? 'open';
  // Open asks sit mostly ahead (hours changes reach back five weeks);
  // decided ones are mostly history.
  const window = resolveWindow(
    input,
    today,
    status === 'open' ? { back: 35, ahead: 120 } : { back: 60, ahead: 60 }
  );
  const types = new Set<RequestType>(
    input.type && input.type !== 'all' ? [input.type] : REQUEST_TYPES
  );
  const [rows, catalog] = await Promise.all([
    loadRequestRows(db, window, types),
    loadDutyCatalog(db),
  ]);
  return {
    today,
    window,
    status,
    canManage: viewer.canManage,
    visibility: viewer.canManage
      ? 'Everyone’s requests, with reasons and notes.'
      : 'Their own requests, plus open sub requests and the swap offers on them (anyone may claim or offer). Other people’s shift requests, hours changes, sub reasons and swap notes are for managers.',
    ...(viewer.selfId
      ? {}
      : {
          note: 'No staff record matches this person’s login email, so none of these are marked as theirs.',
        }),
    ...shapeRequests(rows, staff, catalog, viewer, input, person.ids),
    url: SCHEDULE_HREF,
  };
}

// --- Availability: time off and shift preferences ---

export interface AvailabilityInput {
  person?: string;
  from?: string;
  to?: string;
}

function describeTimeOff(entry: TimeOffRow): string {
  const times =
    entry.starts_at && entry.ends_at
      ? `${clock(entry.starts_at)}–${clock(entry.ends_at)}`
      : 'all day';
  if (entry.kind === 'range') {
    const span =
      entry.start_date === entry.end_date
        ? `${weekdayOf(entry.start_date as string)} ${entry.start_date}`
        : `${entry.start_date} to ${entry.end_date}`;
    return `${span}, ${times}`;
  }
  const days = [...entry.days_of_week]
    .sort()
    .map((d) => DOW_LABELS[d])
    .join('/');
  const bounds = [
    entry.start_date ? `from ${entry.start_date}` : null,
    entry.end_date ? `until ${entry.end_date}` : null,
  ]
    .filter(Boolean)
    .join(' ');
  return `every ${days}, ${times}${bounds ? ` (${bounds})` : ''}`;
}

/** Whether an entry touches any day in the window. */
export function timeOffOverlaps(entry: TimeOffRow, window: { from: string; to: string }): boolean {
  if (entry.kind === 'range') {
    return (
      !!entry.start_date &&
      !!entry.end_date &&
      entry.start_date <= window.to &&
      entry.end_date >= window.from
    );
  }
  if (entry.start_date && entry.start_date > window.to) return false;
  if (entry.end_date && entry.end_date < window.from) return false;
  return entry.days_of_week.length > 0;
}

/** Time off and preferences for the people in `ids`, shaped. Pure. */
export function shapeAvailability(
  timeOff: TimeOffRow[],
  staff: RosterRow[],
  viewer: ScheduleViewer,
  window: { from: string; to: string },
  ids: Set<string> | null
) {
  const name = namesOf(staff);
  const visible = (staffId: string) =>
    (viewer.canManage || staffId === viewer.selfId) && (ids === null || ids.has(staffId));
  const entries = timeOff
    .filter((t) => visible(t.staff_id) && timeOffOverlaps(t, window))
    .sort((a, b) => (a.start_date ?? '').localeCompare(b.start_date ?? ''));

  const shaped = entries.map((t) => ({
    id: t.id,
    person: name.id(t.staff_id),
    isMine: t.staff_id === viewer.selfId,
    kind: t.kind,
    when: describeTimeOff(t),
    startDate: t.start_date,
    endDate: t.end_date,
    daysOfWeek: t.kind === 'recurring' ? t.days_of_week.map((d) => DOW_LABELS[d]) : undefined,
    startsAt: clock(t.starts_at),
    endsAt: clock(t.ends_at),
    note: preview(t.note),
    isEmergency: t.is_emergency,
    enteredBy: t.created_by,
  }));

  // Day by day, who is out — the question is usually "who can work Saturday".
  const outByDay: Array<{
    date: string;
    weekday: string;
    out: Array<{
      person: string | null;
      allDay: boolean;
      from: string | null;
      to: string | null;
      isEmergency: boolean;
    }>;
  }> = [];
  let daysListed = 0;
  for (
    let date = window.from;
    date <= window.to && daysListed < MAX_OUT_DAYS;
    date = addDays(date, 1)
  ) {
    daysListed += 1;
    const out = entries
      .map((t) => ({ t, busy: busyIntervalOn(t, date) }))
      .filter((x) => x.busy !== null)
      .map(({ t, busy }) => ({
        person: name.id(t.staff_id),
        allDay: busy?.wholeDay ?? true,
        from: busy?.wholeDay ? null : clock(t.starts_at),
        to: busy?.wholeDay ? null : clock(t.ends_at),
        isEmergency: t.is_emergency,
      }));
    if (out.length > 0) outByDay.push({ date, weekday: weekdayOf(date), out });
  }

  const people = staff
    .filter((s) => s.active && visible(s.id))
    .map((s) => ({
      person: s.display_name,
      isMine: s.id === viewer.selfId,
      isShiftLead: s.is_shift_lead || s.is_founder,
      targetHoursPerWeek: s.target_hours_per_week,
      minShiftsPerWeek: s.min_shifts_per_week,
      preferredShiftsPerWeek: s.preferred_shifts_per_week,
      maxShiftsPerWeek: s.max_shifts_per_week,
      schedulingNotes: preview(s.scheduling_notes),
    }));

  return {
    timeOff: shaped,
    outByDay,
    outByDayCoversThrough: daysListed > 0 ? addDays(window.from, daysListed - 1) : window.from,
    preferences: people,
  };
}

export async function scheduleAvailabilityForAgent(
  db: SupabaseClient,
  access: PageAccess,
  email: string,
  input: AvailabilityInput
) {
  const staff = await loadRoster(db);
  const viewer = viewerFor(access, staff, email);
  const person = resolvePerson(staff, viewer, input.person, true);
  if ('error' in person) return { error: person.error };
  if (!viewer.canManage && !viewer.selfId) {
    return {
      error:
        'No staff record matches this person’s login email, so they have no time off or preferences on file, and only schedule managers see other people’s.',
    };
  }
  const today = todayEastern();
  const window = resolveWindow(input, today, { back: 0, ahead: 27 });
  const { data, error } = await db.from('time_off').select('*').order('created_at');
  if (error) throw new Error(error.message);
  return {
    today,
    window,
    canManage: viewer.canManage,
    visibility: viewer.canManage
      ? 'Everyone’s time off and shift preferences.'
      : 'Only their own time off and shift preferences; other people’s are for schedule managers.',
    ...shapeAvailability((data ?? []) as TimeOffRow[], staff, viewer, window, person.ids),
    activeRoster: viewer.canManage
      ? staff.filter((s) => s.active).map((s) => s.display_name)
      : undefined,
    url: AVAILABILITY_HREF,
  };
}

// --- Duties ---

export interface DutiesInput {
  person?: string;
  from?: string;
  to?: string;
}

/** The catalog, training, and off-shift slots in the window, shaped. Pure. */
export function shapeDuties(
  catalog: DutyCatalog,
  training: DutyTrainingRow[],
  assignments: DutyAssignmentRow[],
  staff: RosterRow[],
  viewer: ScheduleViewer,
  window: { from: string; to: string },
  ids: Set<string> | null
) {
  const name = namesOf(staff);
  const active = new Set(staff.filter((s) => s.active).map((s) => s.id));
  const trainedOn = new Map<string, string[]>();
  for (const row of training) {
    if (!active.has(row.staff_id)) continue;
    const list = trainedOn.get(row.duty_key) ?? [];
    list.push(name.id(row.staff_id) as string);
    trainedOn.set(row.duty_key, list);
  }

  const duties = catalog
    .filter((d) => !d.archived)
    .map((d) => ({
      key: d.key,
      label: d.label,
      detail: d.detail,
      phase: d.phase,
      side: d.side,
      days: d.days ? d.days.map((n) => DOW_LABELS[n]) : 'every day',
      requiresTraining: d.requiresTraining,
      trained: d.requiresTraining ? (trainedOn.get(d.key) ?? []).sort() : undefined,
      myTraining:
        d.requiresTraining && viewer.selfId
          ? training.some((t) => t.duty_key === d.key && t.staff_id === viewer.selfId)
          : undefined,
      sopUrl: d.sopSlug ? `/admin/sops/${d.sopSlug}` : null,
    }));

  // Off-shift duties (fill the carboys, weigh the propane) day by day:
  // assigned or open, and whether it was ticked done.
  const days = Math.min(
    MAX_DUTY_DAYS,
    Math.round(
      (Date.parse(`${window.to}T00:00:00Z`) - Date.parse(`${window.from}T00:00:00Z`)) / 86_400_000
    ) + 1
  );
  const slotEnd = addDays(window.from, days - 1);
  const byKeyDate = new Map(assignments.map((a) => [`${a.duty_key}|${a.duty_date}`, a]));
  const offShift = offShiftOccurrences(catalog, window.from, slotEnd)
    .map(({ date, duty }) => {
      const a = byKeyDate.get(`${duty.key}|${date}`);
      return {
        date,
        weekday: weekdayOf(date),
        duty: duty.label,
        person: a ? name.id(a.staff_id) : null,
        isMine: !!a && a.staff_id === viewer.selfId,
        open: !a,
        done: !!a?.done_at,
        doneAt: a?.done_at ?? null,
        notes: preview(a?.notes),
        staffId: a?.staff_id ?? null,
      };
    })
    .filter((slot) => ids === null || (slot.staffId !== null && ids.has(slot.staffId)))
    .map(({ staffId: _id, ...slot }) => slot);

  return {
    duties,
    offShift,
    offShiftCoversThrough: slotEnd,
  };
}

export async function scheduleDutiesForAgent(
  db: SupabaseClient,
  access: PageAccess,
  email: string,
  input: DutiesInput
) {
  const staff = await loadRoster(db);
  const viewer = viewerFor(access, staff, email);
  // Who does which duty is on the board for everyone.
  const person = resolvePerson(staff, viewer, input.person, false);
  if ('error' in person) return { error: person.error };
  const today = todayEastern();
  const window = resolveWindow(input, today, { back: 0, ahead: 13 }, MAX_DUTY_DAYS);
  const [catalog, training, assignmentsRes] = await Promise.all([
    loadDutyCatalog(db),
    loadDutyTrainingRows(db),
    db
      .from('duty_assignments')
      .select('*')
      .gte('duty_date', window.from)
      .lte('duty_date', window.to)
      .eq('is_draft', false)
      .order('duty_date'),
  ]);
  if (assignmentsRes.error) throw new Error(assignmentsRes.error.message);
  return {
    today,
    window,
    ...shapeDuties(
      catalog,
      training,
      (assignmentsRes.data ?? []) as DutyAssignmentRow[],
      staff,
      viewer,
      window,
      person.ids
    ),
    note: 'Duties on a shift (set-up, host, customer care, break-down) are listed per person on each shift by get_shifts; this covers the catalog, training, and the off-shift duties done on their own.',
    url: DUTIES_HREF,
  };
}

// --- Timesheet ---

export interface TimesheetInput {
  person?: string;
  from?: string;
  to?: string;
}

interface TimesheetRows {
  assignments: Array<{ assignment: ShiftAssignmentRow; shiftDate: string }>;
  stipends: StaffStipendRow[];
  overrides: StipendOverrideRow[];
  /** Overtime and special-day pay; absent = every hour at the base rate. */
  payRules?: PayRules;
}

/** Hours by Monday week per person, with stipends and (where visible) pay. Pure. */
export function shapeTimesheet(
  rows: TimesheetRows,
  staff: RosterRow[],
  viewer: ScheduleViewer,
  window: { from: string; to: string },
  ids: Set<string> | null
) {
  const name = namesOf(staff);
  const seen = (staffId: string) =>
    (viewer.canViewAllHours || staffId === viewer.selfId) && (ids === null || ids.has(staffId));
  const founderIds = new Set(staff.filter((s) => s.is_founder).map((s) => s.id));
  const assignments = rows.assignments.filter((a) => seen(a.assignment.staff_id));
  const stipends = rows.stipends.filter((s) => seen(s.staff_id));
  const stipendIds = new Set(stipends.map((s) => s.id));
  const overrides = rows.overrides.filter((o) => stipendIds.has(o.stipend_id));
  const weeks = applyStipends(
    rollupHours(assignments, founderIds),
    stipends,
    overrides,
    founderIds,
    window.from,
    window.to
  );
  // Pay: everyone's for schedule:timesheet; always the person's own.
  const rates: Record<string, number> = {};
  for (const s of staff) {
    if (s.pay_rate === null) continue;
    if (viewer.canViewPay || s.id === viewer.selfId) rates[s.id] = s.pay_rate;
  }
  const shiftsByWeekStaff = new Map<string, number>();
  for (const { assignment, shiftDate } of assignments) {
    const key = `${weekStartOf(shiftDate)}|${assignment.staff_id}`;
    shiftsByWeekStaff.set(key, (shiftsByWeekStaff.get(key) ?? 0) + 1);
  }

  const people = new Map<
    string,
    {
      hours: number;
      stipendHours: number;
      shifts: number;
      pay: number | null;
      overtimeHours: number;
      specialDayHours: number;
    }
  >();
  const shapedWeeks = weeks.map((week) => {
    const due = priceWeek(week, rates, rows.payRules ?? { overtime: null, days: {} });
    const rowsOut = Object.entries(week.byStaff)
      .map(([staffId, hours]) => {
        const stipendHours = week.stipendByStaff?.[staffId] ?? 0;
        const shifts = shiftsByWeekStaff.get(`${week.weekStart}|${staffId}`) ?? 0;
        const priced = due.byStaff[staffId];
        const pay = priced ? priced.amount : null;
        const total = people.get(staffId) ?? {
          hours: 0,
          stipendHours: 0,
          shifts: 0,
          pay: null,
          overtimeHours: 0,
          specialDayHours: 0,
        };
        total.hours += hours;
        total.stipendHours += stipendHours;
        total.shifts += shifts;
        if (pay !== null) total.pay = (total.pay ?? 0) + pay;
        total.overtimeHours += priced?.overtimeHours ?? 0;
        total.specialDayHours += priced?.specialDayHours ?? 0;
        people.set(staffId, total);
        return {
          person: name.id(staffId),
          isMine: staffId === viewer.selfId,
          hours: round1(hours),
          shifts,
          stipendHours: stipendHours > 0 ? round1(stipendHours) : undefined,
          pay: pay ?? undefined,
          overtimeHours: priced?.overtimeHours ? round1(priced.overtimeHours) : undefined,
          specialDayHours: priced?.specialDayHours ? round1(priced.specialDayHours) : undefined,
        };
      })
      .sort((a, b) => b.hours - a.hours);
    return {
      weekStart: week.weekStart,
      totalHours: round1(rowsOut.reduce((sum, r) => sum + r.hours, 0)),
      founderShare:
        viewer.canViewAllHours && week.founderShare !== null
          ? round2(week.founderShare)
          : undefined,
      laborCost: viewer.canViewPay ? due.total : undefined,
      people: rowsOut,
    };
  });

  const stipendList = stipends
    .filter(
      (s) =>
        s.effective_from <= window.to &&
        (s.effective_until === null || s.effective_until >= weekStartOf(window.from))
    )
    .map((s) => ({
      person: name.id(s.staff_id),
      label: s.label,
      hoursPerWeek: s.hours_per_week,
      effectiveFrom: s.effective_from,
      effectiveUntil: s.effective_until,
    }));

  return {
    weeks: shapedWeeks,
    totals: [...people.entries()]
      .map(([staffId, t]) => ({
        person: name.id(staffId),
        isMine: staffId === viewer.selfId,
        hours: round1(t.hours),
        shifts: t.shifts,
        stipendHours: t.stipendHours > 0 ? round1(t.stipendHours) : undefined,
        pay: t.pay !== null ? round2(t.pay) : undefined,
        overtimeHours: t.overtimeHours > 0 ? round1(t.overtimeHours) : undefined,
        specialDayHours: t.specialDayHours > 0 ? round1(t.specialDayHours) : undefined,
        payRate: rates[staffId],
      }))
      .sort((a, b) => b.hours - a.hours),
    stipends: stipendList,
  };
}

export async function scheduleTimesheetForAgent(
  db: SupabaseClient,
  access: PageAccess,
  email: string,
  input: TimesheetInput
) {
  const staff = await loadRoster(db);
  const viewer = viewerFor(access, staff, email);
  const person = resolvePerson(staff, viewer, input.person, false);
  if ('error' in person) return { error: person.error };
  if (
    person.ids &&
    !viewer.canViewAllHours &&
    ![...person.ids].every((id) => id === viewer.selfId)
  ) {
    return {
      error:
        'Other people’s hours are on the timesheet only for schedule managers and people with timesheet access; this person sees only their own.',
    };
  }
  if (!viewer.canViewAllHours && !viewer.selfId) {
    return {
      error: 'No staff record matches this person’s login email, so they have no hours on file.',
    };
  }
  const today = todayEastern();
  // Default: the last four completed weeks and this one.
  const thisWeek = weekStartOf(today);
  const raw =
    isDate(input.from) || isDate(input.to)
      ? resolveWindow(input, today, { back: 0, ahead: 34 }, MAX_TIMESHEET_DAYS)
      : { from: addDays(thisWeek, -28), to: addDays(thisWeek, 6) };
  // Whole Monday–Sunday weeks, like the timesheet.
  const window = { from: weekStartOf(raw.from), to: addDays(weekStartOf(raw.to), 6) };

  const [shiftsRes, stipendsRes, overridesRes, specialDays, payRules] = await Promise.all([
    db
      .from('shifts')
      .select('id, shift_date')
      .gte('shift_date', window.from)
      .lte('shift_date', window.to)
      .eq('is_draft', false)
      .eq('status', 'active'),
    db.from('staff_stipends').select('*'),
    db.from('stipend_overrides').select('*'),
    // Paydays are the Payday label's dates (the schedule settings' special days).
    loadScheduleEventDates(db, window.from, addDays(window.to, 28)).catch(() => []),
    // Overtime and special-day pay; a failed read fails the tool rather than
    // quoting base-rate pay as if it were the real amount.
    loadPayRules(db, window.from, window.to),
  ]);
  for (const res of [shiftsRes, stipendsRes, overridesRes]) {
    if (res.error) throw new Error(res.error.message);
  }
  const dateOf = new Map(
    ((shiftsRes.data ?? []) as Array<{ id: string; shift_date: string }>).map((s) => [
      s.id,
      s.shift_date,
    ])
  );
  let assignments: ShiftAssignmentRow[] = [];
  if (dateOf.size > 0) {
    const { data, error } = await db
      .from('shift_assignments')
      .select('*')
      .in('shift_id', [...dateOf.keys()])
      .eq('is_draft', false);
    if (error) throw new Error(error.message);
    assignments = (data ?? []) as ShiftAssignmentRow[];
  }

  return {
    today,
    window,
    visibility: viewer.canViewAllHours
      ? viewer.canViewPay
        ? 'Everyone’s hours and pay.'
        : 'Everyone’s hours; pay only for their own (other people’s pay needs timesheet access).'
      : 'Only their own hours and pay.',
    note: 'Scheduled hours from live (non-draft) assignments on active shifts, Monday–Sunday weeks, plus stipend hours. Pay is hours × hourly rate, before tax, with overtime (shift hours past the weekly threshold; stipend hours never count and are paid at the base rate) and special-day pay (hours inside a special day with a pay rule: its times, or all day when it has none) at the higher of the two rates, never both; overtimeHours and specialDayHours say how many hours were paid that way.',
    ...shapeTimesheet(
      {
        assignments: assignments.map((a) => ({
          assignment: a,
          shiftDate: dateOf.get(a.shift_id) as string,
        })),
        stipends: (stipendsRes.data ?? []) as StaffStipendRow[],
        overrides: (overridesRes.data ?? []) as StipendOverrideRow[],
        payRules,
      },
      staff,
      viewer,
      window,
      person.ids
    ),
    paydays: specialDays
      .filter((e) => e.kind === 'label' && /pay\s*day/i.test(e.title))
      .map((e) => e.date),
    url: TIMESHEET_HREF,
  };
}

// --- Change log ---

export const CHANGE_ENTITY_TYPES: ChangeEntityType[] = [
  'shift',
  'assignment',
  'time_off',
  'proposal',
  'sync',
  'request',
  'sub_request',
  'agent_instructions',
  'staff_prefs',
  'duty_assignment',
  'duty_training',
  'swap_offer',
  'pay_period',
  'opening_hours',
];

export interface ChangesInput {
  entityType?: string;
  /** Words to match in the summary or the actor's name. */
  query?: string;
  from?: string;
  to?: string;
  limit?: number;
}

/** Change log rows for the model: who, what, when — no emails, no raw details. Pure. */
export function shapeChanges(rows: ScheduleChangeRow[]) {
  return rows.map((r) => ({
    at: r.created_at,
    by: r.actor_kind === 'user' ? r.actor_label : `${r.actor_label} (${r.actor_kind})`,
    what: r.entity_type,
    action: r.action,
    summary: preview(r.summary),
  }));
}

export async function scheduleChangesForAgent(
  db: SupabaseClient,
  access: PageAccess,
  input: ChangesInput
) {
  if (!hasScheduleChanges(access)) {
    return {
      error:
        'The schedule change log is only for people with change-log access (schedule:changes) or admins.',
    };
  }
  if (input.entityType && !CHANGE_ENTITY_TYPES.includes(input.entityType as ChangeEntityType)) {
    return { error: `entityType must be one of ${CHANGE_ENTITY_TYPES.join(', ')}` };
  }
  const limit = limitOf(input.limit, DEFAULT_CHANGES, MAX_CHANGES);
  let query = db
    .from('schedule_changes')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit + 1);
  if (input.entityType) query = query.eq('entity_type', input.entityType);
  // Dates are Eastern days; the log is stamped in UTC, so pad by a day each
  // way at the edges rather than drop an evening's changes.
  if (isDate(input.from)) query = query.gte('created_at', `${addDays(input.from, -1)}T00:00:00Z`);
  if (isDate(input.to)) query = query.lte('created_at', `${addDays(input.to, 1)}T23:59:59Z`);
  const words = (input.query ?? '').trim().slice(0, 100);
  if (words) {
    const pattern = `%${words.replace(/[%_,()]/g, ' ')}%`;
    query = query.or(`summary.ilike.${pattern},actor_label.ilike.${pattern}`);
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as ScheduleChangeRow[];
  return {
    count: Math.min(rows.length, limit),
    hasMore: rows.length > limit,
    changes: shapeChanges(rows.slice(0, limit)),
    url: CHANGES_HREF,
  };
}
