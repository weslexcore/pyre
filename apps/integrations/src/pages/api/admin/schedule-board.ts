// Read side of the staff scheduling admin pages: one GET returns everything
// the islands need for a date range — the roster, shifts with their
// assignments, and time_off rows (all of them on the manage side; employees
// only get their own — recurring rules apply to any range, so there's no
// date filtering, just ownership). Availability and conflicts are computed
// locally by the islands via lib/schedule.

import {
  addDays,
  type DutyAssignmentRow,
  HOURS_CHANGE_LOOKBACK_DAYS,
  type PayRules,
  type ScheduleEvent,
  utcToEastern,
} from '@pyre/schedule-core';
import type { APIRoute } from 'astro';
import {
  canViewPage,
  hasScheduleManage,
  hasScheduleTimesheet,
} from '@/components/admin/adminTools';
import { requirePage } from '@/lib/auth/admin';
import {
  getDb,
  type HoursChangeRequestRow,
  type PayPeriodPaidRow,
  redactCalendarToken,
  type ScheduleDraftMessageRow,
  type ScheduleProposalRow,
  type ShiftAssignmentRow,
  type ShiftRequestRow,
  type ShiftRow,
  type StaffRow,
  type StaffStipendRow,
  type StipendOverrideRow,
  type SubRequestRow,
  type SubSwapOfferRow,
  type TimeOffRow,
} from '@/lib/db';
import { dbError, json } from '@/lib/http/route';
import { orderAssignments } from '@/lib/schedule/assignment-order';
import { loadScheduleEventDates } from '@/lib/schedule/core-hours';
import { loadPayRules } from '@/lib/schedule/pay-rules';
import { getScheduleSettings, type ScheduleSettings } from '@/lib/schedule/settings';
import { loadSwapCandidates, type SwapCandidate } from '@/lib/schedule/swap';
import { withShortNames } from '@/lib/staff/name';

export const prerender = false;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface ScheduleBoardPayload {
  staff: StaffRow[];
  shifts: Array<ShiftRow & { assignments: ShiftAssignmentRow[] }>;
  /** All entries on the manage side; only the caller's own otherwise. */
  timeOff: TimeOffRow[];
  /**
   * Recurring weekly stipend hours, for the hours report. Like timeOff: all
   * of them on the manage side, only the caller's own otherwise (effective
   * dates apply to any range, so no date filtering, just ownership).
   */
  stipends: StaffStipendRow[];
  /** Per-week overrides for the shipped stipends. */
  stipendOverrides: StipendOverrideRow[];
  /** Pay periods overlapping the range that were marked paid on the timesheet. */
  paidPayPeriods: PayPeriodPaidRow[];
  /** Admins and schedule:timesheet holders tick pay periods off as paid. */
  canMarkPaid: boolean;
  /** Open draft proposals covering the range; only with includeDrafts=1, manage-side only. */
  proposals?: ScheduleProposalRow[];
  /** Conversation threads for the returned proposals, keyed by their agent sessions. */
  draftMessages?: ScheduleDraftMessageRow[];
  /** Whether the caller holds schedule:manage (or is an admin). */
  canManage: boolean;
  /**
   * Whether the timesheet shows everyone, not just the caller: the manage
   * side, or schedule:timesheet (read-only — the accountant's grant).
   */
  canViewAllHours: boolean;
  /**
   * Whether other people's pay rates ship, for the timesheet's cost column:
   * schedule:timesheet, or an admin holding the schedule page. The manage
   * side alone gets hours but no pay.
   */
  canViewPay: boolean;
  /**
   * Whether the caller may open /admin/sops — the board links each duty to
   * the SOP defining it, and a viewer without that grant gets a plain label
   * instead of a link that would bounce them.
   */
  canViewSops: boolean;
  /** Whether the caller is an admin — the board's settings and stipend edits. */
  isAdmin: boolean;
  /** The staff row matching the caller's login email, if any. */
  selfStaffId: string | null;
  /**
   * Pending shift requests for the fetched shifts: all of them on the manage
   * side, only the caller's own otherwise.
   */
  shiftRequests: ShiftRequestRow[];
  /**
   * Pending hours changes on the fetched shifts (someone asking to move their
   * own arrive/leave times): all of them on the manage side, only the
   * caller's own otherwise.
   */
  hoursChangeRequests: HoursChangeRequestRow[];
  /**
   * Open sub requests for the fetched shifts — everyone sees these, so any
   * teammate can take the shift from the board.
   */
  subRequests: SubRequestRow[];
  /**
   * Pending swap offers on those sub requests. Everyone sees who offered
   * what; the note travels only to the requester, the offerer and managers.
   */
  swapOffers: SubSwapOfferRow[];
  /**
   * The offered shifts behind swapOffers that fall outside the fetched
   * range, so the board can still say "Tue Nov 18 · Evening".
   */
  swapOfferShifts: SwapOfferShift[];
  /**
   * For each open sub request in range made by someone else, the caller's
   * own upcoming shifts that could be offered in exchange (lib/schedule/swap).
   * Subs with nothing to offer have no entry — the Offer a swap button
   * renders only when one exists.
   */
  swapCandidates: Record<string, SwapCandidate[]>;
  /**
   * Manage side: outstanding asks on today-or-future shifts across the whole
   * horizon (not just the fetched range) — pending shift requests, open sub
   * requests, and pending hours changes, the Requests badge. 0 otherwise.
   */
  pendingRequestCount: number;
  /** The admin toggles for the employee-facing actions. */
  settings: ScheduleSettings;
  /**
   * Special days in range, one entry per date (repeats expanded): extra open
   * hours, closures, and labels like Payday, shown on each day's heading.
   * Everyone sees them — a closure is news to the whole crew.
   */
  scheduleEvents: ScheduleEvent[];
  /**
   * Overtime and the special-day pay rules for the dates in range, so the
   * timesheet prices hours the way payroll pays them. Rules, not anyone's
   * pay: shipped to everyone. Null when they couldn't be read (the timesheet
   * then warns that amounts are at base rates).
   */
  payRules: PayRules | null;
  /**
   * Who does each off-shift duty (fill the carboys, weigh the propane) on the
   * days in range. Everyone sees them, like the shift crews. Days a duty runs
   * with no row here are open — see offShiftOccurrences. Agent drafts are
   * included only with includeDrafts, like draft shift assignments.
   */
  dutyAssignments: DutyAssignmentRow[];
  /**
   * Live assignments on the day before `start` and the day after `end`, so
   * the board's rest-rule check (an evening close followed by next-morning
   * open) sees across the edges of the range. Names only — no ids to act on.
   */
  neighborAssignments: NeighborAssignment[];
}

export type SwapOfferShift = Pick<
  ShiftRow,
  'id' | 'label' | 'shift_date' | 'starts_at' | 'ends_at'
>;

export interface NeighborAssignment {
  staff_id: string;
  shift_date: string;
  starts_at: string;
  ends_at: string;
}

export const GET: APIRoute = async ({ cookies, url }) => {
  const gate = await requirePage(cookies, '/admin/schedule');
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const start = url.searchParams.get('start');
  const end = url.searchParams.get('end');
  if (!start || !DATE_RE.test(start) || !end || !DATE_RE.test(end) || end < start) {
    return json({ error: 'start and end must be YYYY-MM-DD with end >= start' }, 400);
  }

  const canManage = hasScheduleManage(gate.access);
  const canViewPay = hasScheduleTimesheet(gate.access);
  const canViewAllHours = canManage || canViewPay;

  // Drafts (agent proposals under review) are only returned to the review UI,
  // and only for callers on the manage side.
  const includeDrafts = canManage && url.searchParams.get('includeDrafts') === '1';

  let shiftsQuery = db
    .from('shifts')
    .select('*')
    .gte('shift_date', start)
    .lte('shift_date', end)
    .order('shift_date')
    .order('starts_at');
  if (!includeDrafts) shiftsQuery = shiftsQuery.eq('is_draft', false);

  const [staffRes, shiftsRes, timeOffRes, stipendsRes, overridesRes, dutyRes, paidRes] =
    await Promise.all([
      db.from('staff').select('*').order('display_name'),
      shiftsQuery,
      db.from('time_off').select('*').order('created_at'),
      db.from('staff_stipends').select('*').order('created_at'),
      db.from('stipend_overrides').select('*').order('week_start'),
      includeDrafts
        ? db
            .from('duty_assignments')
            .select('*')
            .gte('duty_date', start)
            .lte('duty_date', end)
            .order('duty_date')
        : db
            .from('duty_assignments')
            .select('*')
            .gte('duty_date', start)
            .lte('duty_date', end)
            .eq('is_draft', false)
            .order('duty_date'),
      // A period starts at most 13 days before the range's first day.
      db
        .from('pay_periods_paid')
        .select('*')
        .gte('period_start', addDays(start, -13))
        .lte('period_start', end)
        .order('period_start'),
    ]);
  const firstError =
    staffRes.error ??
    shiftsRes.error ??
    timeOffRes.error ??
    stipendsRes.error ??
    overridesRes.error ??
    dutyRes.error ??
    paidRes.error;
  if (firstError) return dbError(firstError);

  const shifts = (shiftsRes.data ?? []) as Array<ShiftRow & { assignments: ShiftAssignmentRow[] }>;
  for (const shift of shifts) shift.assignments = [];

  const shiftIds = shifts.map((s) => s.id);

  const email = (gate.user.email ?? '').toLowerCase();
  const staff = withShortNames((staffRes.data ?? []) as StaffRow[]);
  const selfStaffId = email
    ? (staff.find((s) => (s.email ?? '').toLowerCase() === email)?.id ?? null)
    : null;
  const seesRequests = shifts.length > 0 && (canManage || selfStaffId !== null);
  const today = utcToEastern(new Date().toISOString()).date;

  // Everything from here hangs off the shift ids (or off nothing at all), so
  // it is one round of reads rather than nine in a row — the board is the
  // page people open most, and each round trip was on the critical path.
  const none = Promise.resolve({ data: null, error: null });

  let assignmentsQuery =
    shifts.length > 0 ? db.from('shift_assignments').select('*').in('shift_id', shiftIds) : null;
  if (assignmentsQuery && !includeDrafts) {
    assignmentsQuery = assignmentsQuery.eq('is_draft', false);
  }

  // Pending requests on the fetched shifts. Everyone sees enough to render
  // their own "requested" state; only the manage side sees other people's.
  let requestsQuery = seesRequests
    ? db
        .from('shift_requests')
        .select('*')
        .eq('status', 'pending')
        .in('shift_id', shiftIds)
        .order('created_at')
    : null;
  if (requestsQuery && !canManage) {
    requestsQuery = requestsQuery.eq('staff_id', selfStaffId as string);
  }

  // Pending hours changes, same visibility as shift requests.
  let changesQuery = seesRequests
    ? db
        .from('hours_change_requests')
        .select('*')
        .eq('status', 'pending')
        .in('shift_id', shiftIds)
        .order('created_at')
    : null;
  if (changesQuery && !canManage) {
    changesQuery = changesQuery.eq('staff_id', selfStaffId as string);
  }

  // One-off open days and closures for the day headings. A failed read only
  // leaves the badges off; the board itself still loads.
  const scheduleEventsPromise = loadScheduleEventDates(db, start, end).catch((error: unknown) => {
    console.warn('[schedule-board] schedule events unavailable:', error);
    return [] as ScheduleEvent[];
  });

  const payRulesPromise = loadPayRules(db, start, end).catch((error: unknown) => {
    console.warn('[schedule-board] pay rules unavailable:', error);
    return null;
  });

  const [
    assignmentsRes,
    neighborRes,
    requestsRes,
    changesRes,
    counts,
    subsRes,
    settings,
    proposalsRes,
  ] = await Promise.all([
    assignmentsQuery ?? none,
    db
      .from('shifts')
      .select('id, shift_date')
      .in('shift_date', [addDays(start, -1), addDays(end, 1)])
      .eq('is_draft', false)
      .eq('status', 'active'),
    requestsQuery ?? none,
    changesQuery ?? none,
    // The Requests badge: outstanding asks on any upcoming shift, however far
    // out — a week-sized fetch must not hide requests sitting in later weeks.
    // Sub requests count too: an open sub is as much waiting on attention as a
    // pending shift request. Hours changes reach back into recent past shifts —
    // staying late is usually asked about after the fact.
    canManage
      ? Promise.all([
          db
            .from('shift_requests')
            .select('id, shifts!inner(shift_date)', { count: 'exact', head: true })
            .eq('status', 'pending')
            .gte('shifts.shift_date', today),
          db
            .from('sub_requests')
            .select('id, shifts!inner(shift_date)', { count: 'exact', head: true })
            .eq('status', 'open')
            .gte('shifts.shift_date', today),
          db
            .from('hours_change_requests')
            .select('id, shifts!inner(shift_date)', { count: 'exact', head: true })
            .eq('status', 'pending')
            .gte('shifts.shift_date', addDays(today, -HOURS_CHANGE_LOOKBACK_DAYS)),
        ])
      : Promise.resolve(null),
    shifts.length > 0
      ? db
          .from('sub_requests')
          .select('*')
          .eq('status', 'open')
          .in('shift_id', shiftIds)
          .order('created_at')
      : none,
    getScheduleSettings(),
    includeDrafts
      ? db
          .from('schedule_proposals')
          .select('*')
          .eq('status', 'draft')
          .gte('week_start', addDays(start, -6))
          .lte('week_start', end)
          .order('created_at', { ascending: false })
      : none,
  ]);
  for (const res of [assignmentsRes, neighborRes, requestsRes, changesRes, subsRes, proposalsRes]) {
    if (res.error) return dbError(res.error);
  }

  const byShift = new Map(shifts.map((s) => [s.id, s]));
  for (const assignment of (assignmentsRes.data ?? []) as ShiftAssignmentRow[]) {
    byShift.get(assignment.shift_id)?.assignments.push(assignment);
  }
  // A fixed order for each shift's people, so an edit never moves a name.
  const staffNames = new Map(staff.map((s) => [s.id, s.display_name]));
  for (const shift of shifts) {
    shift.assignments = orderAssignments(shift.assignments, (id) => staffNames.get(id) ?? '');
  }

  const shiftRequests = (requestsRes.data ?? []) as ShiftRequestRow[];
  const hoursChangeRequests = (changesRes.data ?? []) as HoursChangeRequestRow[];

  let pendingRequestCount = 0;
  if (counts) {
    const [requestsCount, subsCount, changesCount] = counts;
    const countError = requestsCount.error ?? subsCount.error ?? changesCount.error;
    if (countError) return dbError(countError);
    pendingRequestCount =
      (requestsCount.count ?? 0) + (subsCount.count ?? 0) + (changesCount.count ?? 0);
  }

  // Why someone needs a sub is between them and the managers; teammates
  // still see whether it's an emergency, so they know how much it matters.
  const openSubs = (subsRes.data ?? []) as SubRequestRow[];
  const subRequests = openSubs.map((sub) =>
    canManage || sub.requester_staff_id === selfStaffId ? sub : { ...sub, reason: null }
  );
  const subIds = openSubs.map((s) => s.id);
  const requesterOf = new Map(openSubs.map((s) => [s.id, s.requester_staff_id]));

  // The second round: the rows the first round's answers point at — the
  // neighbouring days' assignments, and the drafting conversations behind
  // the proposals (admin notes + agent rationales, for the review banner).
  const neighborShifts = (neighborRes.data ?? []) as Array<{ id: string; shift_date: string }>;
  const dateOf = new Map(neighborShifts.map((s) => [s.id, s.shift_date]));
  const proposals = (proposalsRes.data ?? []) as ScheduleProposalRow[];
  const sessionIds = [
    ...new Set(proposals.map((p) => p.agent_session_id).filter(Boolean)),
  ] as string[];
  const [neighborRowsRes, messagesRes, offersRes, swapCandidates] = await Promise.all([
    dateOf.size > 0
      ? db
          .from('shift_assignments')
          .select('shift_id, staff_id, starts_at, ends_at')
          .in('shift_id', [...dateOf.keys()])
          .eq('is_draft', false)
      : none,
    sessionIds.length > 0
      ? db
          .from('schedule_draft_messages')
          .select('*')
          .in('agent_session_id', sessionIds)
          .order('created_at', { ascending: true })
      : none,
    // Pending swap offers on the open subs in view, and (for a viewer on the
    // roster) which of their own shifts they could offer against each one.
    subIds.length > 0
      ? db
          .from('sub_swap_offers')
          .select('*')
          .eq('status', 'pending')
          .in('sub_request_id', subIds)
          .order('created_at')
      : none,
    selfStaffId && openSubs.length > 0
      ? loadSwapCandidates(db, { subs: openSubs, offererId: selfStaffId }).catch((e: unknown) => {
          console.warn(
            '[schedule-board] swap candidates failed:',
            e instanceof Error ? e.message : e
          );
          return {} as Record<string, SwapCandidate[]>;
        })
      : Promise.resolve({} as Record<string, SwapCandidate[]>),
  ]);
  if (neighborRowsRes.error) return dbError(neighborRowsRes.error);
  if (messagesRes.error) return dbError(messagesRes.error);
  if (offersRes.error) return dbError(offersRes.error);

  // The offerer's message is for the requester and the managers, same as a
  // sub request's reason.
  const swapOffers = ((offersRes.data ?? []) as SubSwapOfferRow[]).map((offer) =>
    canManage ||
    offer.offerer_staff_id === selfStaffId ||
    requesterOf.get(offer.sub_request_id) === selfStaffId
      ? offer
      : { ...offer, note: null }
  );
  const offeredOutOfRange = [
    ...new Set(swapOffers.map((o) => o.offered_shift_id).filter((id) => !byShift.has(id))),
  ];
  let swapOfferShifts: SwapOfferShift[] = [];
  if (offeredOutOfRange.length > 0) {
    const { data, error } = await db
      .from('shifts')
      .select('id, label, shift_date, starts_at, ends_at')
      .in('id', offeredOutOfRange);
    if (error) return dbError(error);
    swapOfferShifts = (data ?? []) as SwapOfferShift[];
  }

  const neighborAssignments: NeighborAssignment[] = [];
  for (const a of (neighborRowsRes.data ?? []) as Array<{
    shift_id: string;
    staff_id: string;
    starts_at: string;
    ends_at: string;
  }>) {
    neighborAssignments.push({
      staff_id: a.staff_id,
      shift_date: dateOf.get(a.shift_id) as string,
      starts_at: a.starts_at,
      ends_at: a.ends_at,
    });
  }

  // Pay rate is payroll data: canViewPay sees everyone's; each person only
  // their own. Redacted here, server-side, in BOTH branches below — pay is
  // stricter than canManage (a non-admin schedule manager gets hours but no
  // rates), and unlike hours it never reaches the client for other people.
  // Stipend hours are hours data, not pay data — everyone's for whoever sees
  // the whole timesheet, otherwise only the caller's own.
  const stipends = ((stipendsRes.data ?? []) as StaffStipendRow[]).filter(
    (s) => canViewAllHours || (selfStaffId !== null && s.staff_id === selfStaffId)
  );
  const stipendIds = new Set(stipends.map((s) => s.id));

  // Pay rate follows canViewPay. Scheduling preferences (target hours, shifts per
  // week) are what a manager plans around and edits on the Availability tab,
  // so the manage side sees everyone's; employees see only their own.
  const redactPay = (s: StaffRow): StaffRow => {
    if (s.id === selfStaffId) return s;
    const out = canViewPay ? s : { ...s, pay_rate: null };
    return canManage
      ? out
      : {
          ...out,
          target_hours_per_week: null,
          min_shifts_per_week: null,
          preferred_shifts_per_week: null,
          max_shifts_per_week: null,
          scheduling_notes: null,
        };
  };

  const payload: ScheduleBoardPayload = {
    // Employees only need names for the board — emails and everyone's
    // dashboard access stay on the manage side. The calendar feed token is
    // nobody else's business on either side.
    staff: canManage
      ? staff.map((s) => redactPay(redactCalendarToken(s)))
      : staff.map((s) => ({
          ...redactPay(redactCalendarToken(s)),
          email: null,
          pages: [],
          momence_member_id: null,
          added_by: null,
        })),
    shifts,
    // Other people's time off is manage-side information — employees see
    // only their own entries (availability badges on others read as free).
    timeOff: ((timeOffRes.data ?? []) as TimeOffRow[]).filter(
      (t) => canManage || (selfStaffId !== null && t.staff_id === selfStaffId)
    ),
    stipends,
    // Only overrides for stipends this viewer received.
    stipendOverrides: ((overridesRes.data ?? []) as StipendOverrideRow[]).filter((o) =>
      stipendIds.has(o.stipend_id)
    ),
    paidPayPeriods: (paidRes.data ?? []) as PayPeriodPaidRow[],
    canMarkPaid: gate.access.isAdmin || canViewPay,
    canManage,
    canViewAllHours,
    canViewPay,
    canViewSops: canViewPage(gate.access, '/admin/sops'),
    isAdmin: gate.access.isAdmin,
    selfStaffId,
    shiftRequests,
    hoursChangeRequests,
    subRequests,
    swapOffers,
    swapOfferShifts,
    swapCandidates,
    pendingRequestCount,
    settings,
    scheduleEvents: await scheduleEventsPromise,
    payRules: await payRulesPromise,
    dutyAssignments: (dutyRes.data ?? []) as DutyAssignmentRow[],
    neighborAssignments,
  };

  if (includeDrafts) {
    payload.proposals = proposals;
    if (sessionIds.length > 0) {
      payload.draftMessages = (messagesRes.data ?? []) as ScheduleDraftMessageRow[];
    }
  }

  return json(payload);
};
