// The weekly scheduling board: shifts per day with red/gold/green coverage
// status (the sheet's row colors), inline shift create/edit, and an
// assignment picker that shows each person's availability — computed locally
// via lib/schedule/availability from the same time-off data the API returns —
// plus their hours already scheduled that week. Days the viewer works are
// picked out in gold, with their own name first in each shift's name list.

import {
  type AssignmentDuty,
  type Availability,
  addDays,
  assignmentHours,
  availabilityFor,
  CONFIRMED_HORIZON_DAYS,
  DEFAULT_ARRIVE_BEFORE_MIN,
  DEFAULT_DUTY_CATALOG,
  DEFAULT_LEAVE_AFTER_MIN,
  DOW_LABELS,
  type DutyAssignmentRow,
  type DutyCatalog,
  type DutyDef,
  type DutyTraining,
  dayOfWeek,
  defaultAssignmentWindow,
  dutyDef,
  dutyLabel,
  dutyPhases,
  dutyRunsOn,
  dutyTitle,
  findRestViolations,
  firstTentativeDate,
  formatChipDate,
  formatCompactTime,
  formatDutyList,
  formatShiftNotes,
  formatShortDay,
  HOURS_CHANGE_LOOKBACK_DAYS,
  isShiftDuty,
  isTentativeShift,
  isTrainedFor,
  lastConfirmedDate,
  MAX_CONFIRMED_HORIZON_DAYS,
  MAX_SHIFT_BUFFER_MIN,
  MAX_STANDING_INSTRUCTIONS_LENGTH,
  MIN_CONFIRMED_HORIZON_DAYS,
  minutesToTime,
  mismatchedDutyPairs,
  missingShiftLead,
  normalizeDuties,
  offDayDuties,
  offShiftOccurrences,
  onCallPeople,
  pairedDutyFor,
  type ScheduleEvent,
  SHIFT_LABEL_SUGGESTIONS,
  timeToMinutes,
  toggleDuty,
  trainingFromRows,
  untrainedDuties,
  weekStartOf,
  workingOnCall,
} from '@pyre/schedule-core';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { confirmAction } from '@/components/admin/ConfirmDialog';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { buttonClass } from '@/components/admin/ui';
import { clearBackup, readBackup, writeBackup } from '@/lib/client/autosave';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import { tempId } from '@/lib/client/optimistic';
import type {
  HoursChangeRequestRow,
  ScheduleDraftMessageRow,
  ScheduleProposalRow,
  ShiftAssignmentRow,
  ShiftRequestRow,
  ShiftRow,
  StaffRow,
  SubRequestRow,
  SubSwapOfferRow,
  TimeOffRow,
} from '@/lib/db';
import { MAX_DRAFT_PROMPT_LENGTH, MAX_DRAFT_WEEKS } from '@/lib/schedule/draft-prompt';
import { formatSignups, type ShiftSignups } from '@/lib/schedule/signups-format';
import type { SwapCandidate } from '@/lib/schedule/swap';
import { EmergencyChip, EmergencyToggle } from './EmergencyChip';
import { readMyShiftsPref, writeMyShiftsPref } from './myShiftsPref';
import { OffShiftDuties } from './OffShiftDuties';
import { PayScheduleSettings } from './PayScheduleSettings';
import { ClosureRow, eventsOn, partClosuresOn, ScheduleDayEvents } from './ScheduleDayEvents';
import { WeekHoursSheet, WeekHoursSidebar, weekHoursRows } from './ScheduleWeekHours';
import { StaffAvatar } from './StaffAvatar';
import { StaffingRulesSettings } from './StaffingRulesSettings';
import { StaffMultiSelect } from './StaffMultiSelect';
import { filterChipClass, pillClass, toolbarCaptionClass } from './scheduleUi';

interface BoardShift extends ShiftRow {
  assignments: ShiftAssignmentRow[];
}

interface BoardSettings {
  shiftRequestsEnabled: boolean;
  subRequestsEnabled: boolean;
  /** Employees may ask to change their own hours on a shift (a manager approves). */
  hoursChangesEnabled: boolean;
  /** Minutes before the first session a person added to a shift starts. */
  arriveBeforeMin: number;
  /** Minutes after the last session a person added to a shift leaves. */
  leaveAfterMin: number;
  /** Days from each Monday the schedule is set in stone; later dates are tentative. */
  confirmedHorizonDays: number;
}

const DEFAULT_SETTINGS: BoardSettings = {
  shiftRequestsEnabled: true,
  subRequestsEnabled: true,
  hoursChangesEnabled: true,
  arriveBeforeMin: DEFAULT_ARRIVE_BEFORE_MIN,
  leaveAfterMin: DEFAULT_LEAVE_AFTER_MIN,
  confirmedHorizonDays: CONFIRMED_HORIZON_DAYS,
};

interface BoardData {
  staff: StaffRow[];
  shifts: BoardShift[];
  timeOff: TimeOffRow[];
  proposals?: ScheduleProposalRow[];
  /** Drafting conversations behind the proposals, keyed by agent session id. */
  draftMessages?: ScheduleDraftMessageRow[];
  /** Manage side (schedule:manage / admin) — false renders a read-only board. */
  canManage?: boolean;
  /** May open /admin/sops — decides whether duty chips link to their SOP. */
  canViewSops?: boolean;
  /** Admins additionally see the employee-action toggles. */
  isAdmin?: boolean;
  /** Paydays in the fetched range, per the admin's pay schedule. */
  paydays?: string[];
  /** One-off open days and closures in range (the Opening Hours tab). */
  scheduleEvents?: ScheduleEvent[];
  /** Who does each off-shift duty on the days in range. */
  dutyAssignments?: DutyAssignmentRow[];
  selfStaffId?: string | null;
  /** Pending requests (all of them on the manage side, own only otherwise). */
  shiftRequests?: ShiftRequestRow[];
  /** Pending hours changes (all of them on the manage side, own only otherwise). */
  hoursChangeRequests?: HoursChangeRequestRow[];
  /** Open sub requests — visible to everyone so any teammate can take one. */
  subRequests?: SubRequestRow[];
  /** Pending swap offers on those sub requests (note redacted server-side for bystanders). */
  swapOffers?: SubSwapOfferRow[];
  /** Offered shifts that fall outside the fetched range, for the offer's label. */
  swapOfferShifts?: Array<Pick<ShiftRow, 'id' | 'label' | 'shift_date' | 'starts_at' | 'ends_at'>>;
  /** Per open sub request, the viewer's own shifts they could offer in exchange. */
  swapCandidates?: Record<string, SwapCandidate[]>;
  /** Manage side: outstanding shift + sub requests on upcoming shifts and pending
   * hours changes, whole horizon. */
  pendingRequestCount?: number;
  settings?: BoardSettings;
  /** Live assignments the day before and after the range, for the rest rule. */
  neighborAssignments?: Array<{
    staff_id: string;
    shift_date: string;
    starts_at: string;
    ends_at: string;
  }>;
}

/** One assignment as the rest rule reads it; `id` is null for a neighbour or a hypothetical. */
interface RestEntry {
  id: string | null;
  staffId: string;
  date: string;
  startsAt: string;
  endsAt: string;
}

/** "closes Sun 9/7 (to 8:30p), then opens Mon 9/8 (from 5a)" — the other side of the pair. */
const restNoteFor = (side: 'evening' | 'opening', other: RestEntry): string =>
  side === 'evening'
    ? `opens ${formatChipDate(other.date)} at ${formatCompactTime(other.startsAt)} — no evening before an opening`
    : `closed ${formatChipDate(other.date)} at ${formatCompactTime(other.endsAt)} — no opening after an evening`;

const SYNC_FLAG_LABELS: Record<NonNullable<ShiftRow['sync_flag']>, string> = {
  sessions_cancelled: 'Momence sessions cancelled',
  times_changed: 'Momence times changed',
};

const inputClass =
  'w-full px-3 py-2 rounded bg-white/5 border border-white/10 text-sm text-[var(--pyre-creme)] placeholder-white/30 focus:outline-none focus:border-white/30';

// Sage marks duties wherever they appear — chip and picker both — so they
// read as their own axis, apart from the red pills elsewhere on the board.
// A person's hours say when they're on; duties are the jobs.
const dutyChipClass =
  'rounded border border-[var(--pyre-sage)]/40 bg-[var(--pyre-sage)]/10 px-1.5 py-0.5 font-mono text-[10px] text-[var(--pyre-sage)]';

/** The board's pill shape in sage, for the duty picker. */
const dutyPillClass = (active: boolean) =>
  `px-2.5 py-1.5 rounded text-xs font-mono uppercase tracking-wide border transition-colors ${
    active
      ? 'border-[var(--pyre-sage)] bg-[var(--pyre-sage)]/20 text-[var(--pyre-creme)]'
      : 'border-white/10 bg-white/5 text-white/50 hover:border-[var(--pyre-sage)]/50 hover:text-white'
  }`;

/** "Set Up (A) should pair with Break Down (A)" — the fix, not just the fault. */
const pairingAdvice = (catalog: DutyCatalog, setup: AssignmentDuty): string => {
  const pair = pairedDutyFor(catalog, setup);
  return pair
    ? `${dutyLabel(catalog, setup)} should pair with ${dutyLabel(catalog, pair)}`
    : dutyLabel(catalog, setup);
};

/**
 * The admin-edited duty list (/admin/schedule/duties). Every caller shares
 * one cached fetch; until it lands, the built-in six keep the board usable.
 */
function useDutyCatalog(): DutyCatalog {
  const { data } = useCachedJson<{ duties: DutyDef[] }>('/api/admin/shift-duties');
  return data?.duties ?? DEFAULT_DUTY_CATALOG;
}

/**
 * Who is trained on what, from the same cached fetch. Empty until it lands —
 * the picker then offers no duty that requires training, which the API
 * would refuse anyway.
 */
function useDutyTraining(): DutyTraining {
  const { data } = useCachedJson<{ training: Array<{ staffId: string; dutyKey: string }> }>(
    '/api/admin/shift-duties'
  );
  return useMemo(
    () =>
      trainingFromRows(
        (data?.training ?? []).map((t) => ({ staff_id: t.staffId, duty_key: t.dutyKey }))
      ),
    [data]
  );
}

const todayLocal = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const hhmm = (t: string) => t.slice(0, 5);

// The board's ways of slicing the same data: one week (the default), a whole
// calendar month as the same day list, or — manage side only — every
// under-staffed shift coming up, or every shift with an outstanding request.
// 'set' is the locked schedule: today through the last set-in-stone date.
// 'draft' (manage side) lists every upcoming week that still has uncovered
// shifts, so they can be drafted in one run instead of a week at a time.
type BoardView = 'week' | 'month' | 'set' | 'draft' | 'uncovered' | 'requests';

/** One row of the To draft view: an upcoming week with uncovered shifts. */
interface DraftWeekRow {
  week: string;
  /** Uncovered live shifts from today on. */
  shifts: number;
  /** Staff still needed across those shifts (live assignments only). */
  openSlots: number;
  /** An open draft proposal for the week is waiting for review. */
  hasDraft: boolean;
}

/** How far ahead the uncovered, to-draft and requests views look. Momence sync only
 * creates shifts ~3 weeks out, but manual and drafted shifts can sit further
 * ahead. */
const UNCOVERED_HORIZON_DAYS = 182;

const monthStartOf = (date: string): string => `${date.slice(0, 7)}-01`;

const addMonths = (monthStart: string, n: number): string => {
  const [y, m] = monthStart.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}-01`;
};

const daysInMonth = (monthStart: string): number => {
  const [y, m] = monthStart.split('-').map(Number);
  return new Date(y, m, 0).getDate();
};

const monthLabel = (monthStart: string): string =>
  new Date(`${monthStart}T00:00:00`).toLocaleString(undefined, {
    month: 'long',
    year: 'numeric',
  });

/** Active, live (non-draft) shift still short of staff_needed — draft
 * assignments don't count as coverage until accepted. */
const isUncovered = (shift: BoardShift): boolean =>
  shift.status === 'active' &&
  !shift.is_draft &&
  shift.staff_needed > 0 &&
  shift.assignments.filter((a) => !a.is_draft).length < shift.staff_needed;

type CoverageTone = 'empty' | 'under' | 'covered' | 'cancelled';

const coverageTone = (shift: BoardShift): CoverageTone => {
  if (shift.status === 'cancelled') return 'cancelled';
  if (shift.assignments.length === 0 && shift.staff_needed > 0) return 'empty';
  if (shift.assignments.length < shift.staff_needed) return 'under';
  return 'covered';
};

const toneBorder: Record<CoverageTone, string> = {
  empty: 'border-[var(--pyre-red)]/60',
  under: 'border-[var(--pyre-gold)]/60',
  covered: 'border-[var(--pyre-sage)]/50',
  cancelled: 'border-white/10 opacity-50',
};

const toneChip: Record<CoverageTone, string> = {
  empty: 'bg-[var(--pyre-red)]/20 text-[var(--pyre-red)]',
  under: 'bg-[var(--pyre-gold)]/20 text-[var(--pyre-gold)]',
  covered: 'bg-[var(--pyre-sage)]/20 text-[var(--pyre-sage)]',
  cancelled: 'bg-white/10 text-white/50',
};

/**
 * The viewer's own assignment sorts to the front of a shift's name list so
 * they find themselves without reading the whole roster. Sort is stable, so
 * everyone else keeps their existing order.
 */
const selfFirst = <T extends { staff_id: string }>(
  rows: readonly T[],
  selfId: string | null
): T[] =>
  selfId
    ? [...rows].sort((a, b) => Number(b.staff_id === selfId) - Number(a.staff_id === selfId))
    : [...rows];

const selfNameClass = 'font-semibold text-[var(--pyre-gold)]';

const availabilityBadge = (availability: Availability): { label: string; className: string } => {
  switch (availability.status) {
    case 'free':
      return { label: 'free', className: 'text-[var(--pyre-sage)]' };
    case 'partial':
      return { label: 'partial', className: 'text-[var(--pyre-gold)]' };
    case 'busy':
      return { label: 'unavailable', className: 'text-[var(--pyre-red)]' };
  }
};

interface ShiftFormState {
  label: string;
  startsAt: string;
  endsAt: string;
  staffNeeded: string;
  notes: string;
}

const emptyShiftForm: ShiftFormState = {
  label: 'Evening',
  startsAt: '14:30',
  endsAt: '20:30',
  staffNeeded: '2',
  notes: '',
};

const BOARD_VIEWS: readonly BoardView[] = [
  'set',
  'week',
  'month',
  'draft',
  'uncovered',
  'requests',
];

/**
 * Deep-link params — /admin/schedule?view=month&date=2026-08-24&shift=<id>
 * — so the calendar's shift blocks land on the board with the right view and
 * range, scrolled to the shift. The board also writes its own state back
 * (view, date = the week's Monday, month = YYYY-MM, past=1) so a refresh
 * returns to the same place. Module scope: read once per page load (SSR
 * sees no window and falls back to the defaults; the loading placeholder is
 * identical either way, so hydration stays clean).
 */
const initialLink = (() => {
  const none = {
    view: null as BoardView | null,
    date: null as string | null,
    month: null as string | null,
    past: false,
    shift: null as string | null,
  };
  if (typeof window === 'undefined') return none;
  const params = new URLSearchParams(window.location.search);
  const view = params.get('view');
  const date = params.get('date');
  const month = params.get('month');
  return {
    view: BOARD_VIEWS.includes(view as BoardView) ? (view as BoardView) : null,
    date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    month: month && /^\d{4}-\d{2}$/.test(month) ? `${month}-01` : null,
    past: params.get('past') === '1',
    shift: params.get('shift'),
  };
})();

async function api(
  method: string,
  path: string,
  body?: Record<string, unknown>
): Promise<{ error?: string }> {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.ok) {
    // Every board mutation lands in the same tables the Calendar and Hours
    // tabs read through lib/client/cachedJson. Drop their entries so those
    // tabs can't repaint a pre-edit snapshot from cache.
    invalidateJson('/api/admin/schedule-board');
    return {};
  }
  try {
    return { error: ((await res.json()) as { error?: string }).error ?? `HTTP ${res.status}` };
  } catch {
    return { error: `HTTP ${res.status}` };
  }
}

// The shapes a board mutation takes on the client before the server answers
// (the `apply` half of run() below): the same rows the reload will bring,
// minus what only the server works out.
const withShift =
  (shiftId: string, change: (shift: BoardShift) => BoardShift) =>
  (board: BoardData): BoardData => ({
    ...board,
    shifts: board.shifts.map((shift) => (shift.id === shiftId ? change(shift) : shift)),
  });

const withoutShift =
  (shiftId: string) =>
  (board: BoardData): BoardData => ({
    ...board,
    shifts: board.shifts.filter((shift) => shift.id !== shiftId),
  });

const withoutAssignment =
  (assignmentId: string) =>
  (board: BoardData): BoardData => ({
    ...board,
    shifts: board.shifts.map((shift) => ({
      ...shift,
      assignments: shift.assignments.filter((a) => a.id !== assignmentId),
    })),
  });

const withAssignment =
  (assignmentId: string, change: (a: ShiftAssignmentRow) => ShiftAssignmentRow) =>
  (board: BoardData): BoardData => ({
    ...board,
    shifts: board.shifts.map((shift) => ({
      ...shift,
      assignments: shift.assignments.map((a) => (a.id === assignmentId ? change(a) : a)),
    })),
  });

/** An input's HH:MM as the rows carry it (HH:MM:SS). */
const toTime = (t: string): string => (t.length === 5 ? `${t}:00` : t);

type BoardApply = (current: BoardData) => BoardData;
type BoardRun = (
  action: () => Promise<{ error?: string }>,
  apply?: BoardApply
) => Promise<string | null>;

/** Where a draft or refine run in flight is kept, so a reload resumes the wait. */
const PENDING_DRAFT_KEY = 'schedule-draft-run';
/** How long to wait on the agent before giving up on a run. */
const DRAFT_WAIT_MS = 180_000;

interface PendingDraftRun {
  kind: 'draft' | 'refine';
  weeks: string[];
  withNote: boolean;
  /** Proposal ids on the board when the run started; the run's are new ones. */
  beforeIds: string[];
  startedAt: number;
}

export function ScheduleBoard() {
  // Opens on the Set view (the locked schedule); a link that names a date
  // without a view lands on that date's week.
  const [view, setView] = useState<BoardView>(
    initialLink.view ?? (initialLink.date ? 'week' : 'set')
  );
  const [weekStart, setWeekStart] = useState(() => weekStartOf(initialLink.date ?? todayLocal()));
  const [monthStart, setMonthStart] = useState(() =>
    monthStartOf(initialLink.month ?? initialLink.date ?? todayLocal())
  );
  // Set by a mutation that the server refused; the fetch's own error is
  // folded in below.
  const [actionError, setError] = useState<string | null>(null);
  // Every shift starts expanded so assigned hours are visible without
  // clicking through (managers included); this tracks the ones the viewer
  // closed. Manage controls stay behind the per-shift Edit button below.
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(new Set());
  // The shift whose detail is in edit mode (every assignment's hours
  // and duties open inline and autosave; add person).
  const [editShiftId, setEditShiftId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Shift form: 'new:<date>' or 'edit:<shiftId>'
  const [formTarget, setFormTarget] = useState<string | null>(null);
  const [form, setForm] = useState<ShiftFormState>(emptyShiftForm);
  // Agent drafting: set while waiting for a new proposal to appear.
  const [drafting, setDrafting] = useState(false);
  // The weeks the draft run in flight covers, and whether it carries a note
  // (for the progress line, which also shows for a run resumed after a reload).
  const [draftingRun, setDraftingRun] = useState<{ weeks: number; withNote: boolean }>({
    weeks: 1,
    withNote: false,
  });
  // Week whose draft is being revised via the banner's refine composer (the
  // poll is shared with draft runs, so one agent run at a time either way).
  const [refiningWeek, setRefiningWeek] = useState<string | null>(null);
  const draftPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // The Draft button opens a composer first so the admin can add a note for
  // this run ("give Sarah a shift to lead"); the note is optional and the
  // composer is where the run is actually started.
  const [draftComposerOpen, setDraftComposerOpen] = useState(false);
  const [draftNote, setDraftNote] = useState('');
  // To draft view: the weeks ticked for the next run. Null until the admin
  // touches a checkbox, meaning "every week without a draft yet" (capped).
  const [draftPick, setDraftPick] = useState<ReadonlySet<string> | null>(null);
  // "My shifts": filter the week/month lists to shifts the viewer is on.
  const [mineOnly, setMineOnly] = useState(readMyShiftsPref);
  // Month view opens upcoming-only; this reveals the days already behind us.
  // Not persisted — every visit starts forward-looking. A deep link to a
  // past date flips it on so the linked shift is actually on the page.
  const [showPast, setShowPast] = useState(
    () => initialLink.past || (!!initialLink.date && initialLink.date < todayLocal())
  );

  // Mirror the board's place into the URL (replaceState: no history entry
  // per click) so a refresh lands back here. The one-shot shift param is
  // dropped — it already did its job on load.
  useEffect(() => {
    const params = new URLSearchParams();
    params.set('view', view);
    if (view === 'week') params.set('date', weekStart);
    if (view === 'month') {
      params.set('month', monthStart.slice(0, 7));
      if (showPast) params.set('past', '1');
    }
    const next = `${window.location.pathname}?${params}${window.location.hash}`;
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.replaceState(window.history.state, '', next);
    }
  }, [view, weekStart, monthStart, showPast]);
  // Manage-side people filter: whose shifts to show (empty = everyone).
  const [staffFilter, setStaffFilter] = useState<ReadonlySet<string>>(new Set());
  // Admin-only panel with the employee-action toggles and the drafting
  // agent's standing instructions.
  const [showSettings, setShowSettings] = useState(false);
  // The standing instructions the AI drafter carries into every run, fetched
  // the first time the panel opens (they're admin-only, and most board loads
  // never need them). `saved` is what the server has; `draft` is the
  // textarea, so the Save button knows whether there is anything to save.
  const [standingSaved, setStandingSaved] = useState<string | null>(null);
  const [standingDraft, setStandingDraft] = useState('');
  const [standingBusy, setStandingBusy] = useState(false);

  // The commitment horizon (admin setting, two weeks by default). Taken
  // from each payload as it lands (below), so the Set view's range follows a
  // change on reload — it is part of the URL the board reads, so it cannot
  // be read off the data that URL returns.
  const [horizonDays, setHorizonDays] = useState(CONFIRMED_HORIZON_DAYS);
  // The Set view's last day: the last set-in-stone date.
  const setEnd = lastConfirmedDate(todayLocal(), horizonDays);
  // The Monday week the Set view is scrolled to (the topmost day section on
  // screen), so the hours panel follows the week the admin is looking at.
  const [setViewWeek, setSetViewWeek] = useState(() => weekStartOf(todayLocal()));

  // What the API is asked for. The uncovered view starts its range on the
  // current week's Monday (not today) so this week's hours totals in the
  // assignment picker stay complete; days before today are filtered out of
  // the list below, which also keeps it to live coverage only (no drafts).
  // Week and month views fetch drafts for review.
  const range = useMemo(() => {
    if (view === 'month')
      return { start: monthStart, end: addDays(monthStart, daysInMonth(monthStart) - 1) };
    // The Set view fetches whole Monday weeks, this one through the one the
    // locked window ends in, so the hours totals are complete; days before
    // today and after setEnd are dropped below.
    if (view === 'set') {
      return { start: weekStartOf(todayLocal()), end: addDays(weekStartOf(setEnd), 6) };
    }
    if (view === 'uncovered' || view === 'draft') {
      const start = weekStartOf(todayLocal());
      return { start, end: addDays(start, UNCOVERED_HORIZON_DAYS) };
    }
    // Requests reach back too: hours changes (staying late) are usually
    // asked for after the shift.
    if (view === 'requests') {
      const start = weekStartOf(todayLocal());
      return {
        start: addDays(start, -HOURS_CHANGE_LOOKBACK_DAYS),
        end: addDays(start, UNCOVERED_HORIZON_DAYS),
      };
    }
    return { start: weekStart, end: addDays(weekStart, 6) };
  }, [view, weekStart, monthStart, setEnd]);

  // The board's one read, cached by URL: a week already visited repaints at
  // once and revalidates behind, the Calendar and Timesheet tabs share the
  // entries whose ranges line up, and lib/client/pageData warms the current
  // week's entry (this exact URL shape) when a link to the board is hovered.
  const boardUrl = `/api/admin/schedule-board?start=${range.start}&end=${range.end}${
    view === 'uncovered' || view === 'requests' ? '' : '&includeDrafts=1'
  }`;
  const {
    data,
    error: loadError,
    loading,
    refreshing,
    reload,
    setData,
  } = useCachedJson<BoardData>(boardUrl);
  const error = actionError ?? loadError;
  // The sync and draft flows below refetch by name; they mean a forced read.
  const load = reload;

  useEffect(() => {
    const horizon = data?.settings?.confirmedHorizonDays;
    if (horizon !== undefined) setHorizonDays(horizon);
  }, [data]);

  // Guest signups per shift, from Momence. Fetched beside the board rather
  // than inside it: a slow host API must not delay the schedule paint, and a
  // failure just hides the chip.
  const { data: signupsData } = useCachedJson<{ signups: ShiftSignups }>(
    `/api/admin/shift-signups?start=${range.start}&end=${range.end}`
  );
  const signups = signupsData?.signups ?? null;

  // Deep link from the calendar: once the linked shift's card is on the
  // board, scroll it into view (once — reloads after edits shouldn't jump).
  const scrolledToLinkRef = useRef(false);
  useEffect(() => {
    if (scrolledToLinkRef.current || !initialLink.shift || !data) return;
    const el = document.getElementById(`shift-${initialLink.shift}`);
    if (el) {
      scrolledToLinkRef.current = true;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [data]);

  const canManage = data?.canManage ?? false;
  const canViewSops = data?.canViewSops ?? false;
  const isAdmin = data?.isAdmin ?? false;
  const selfId = data?.selfStaffId ?? null;
  const settings = data?.settings ?? DEFAULT_SETTINGS;
  const paydays = useMemo(() => new Set(data?.paydays ?? []), [data]);
  // Off-shift duties (fill the carboys Monday): the days each is done in the
  // range, and who has them.
  const dutyCatalog = useDutyCatalog();
  const dutyTraining = useDutyTraining();
  const offShiftByDate = useMemo(() => {
    const map = new Map<string, ReturnType<typeof offShiftOccurrences>>();
    for (const o of offShiftOccurrences(dutyCatalog, range.start, range.end)) {
      map.set(o.date, [...(map.get(o.date) ?? []), o]);
    }
    return map;
  }, [dutyCatalog, range]);
  const dutyAssignmentsByDate = useMemo(() => {
    const map = new Map<string, DutyAssignmentRow[]>();
    for (const d of data?.dutyAssignments ?? []) {
      map.set(d.duty_date, [...(map.get(d.duty_date) ?? []), d]);
    }
    return map;
  }, [data]);
  const pendingRequestCount = data?.pendingRequestCount ?? 0;

  // Pull the standing instructions once, when an admin first opens the panel.
  // A failure leaves them unloaded rather than erroring the board — the
  // textarea stays disabled and the next open retries.
  useEffect(() => {
    if (!showSettings || !isAdmin || standingSaved !== null) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/admin/schedule-instructions');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { instructions: { content: string } };
        if (cancelled) return;
        setStandingSaved(body.instructions.content);
        setStandingDraft(body.instructions.content);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to load instructions');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showSettings, isAdmin, standingSaved]);

  // Saved on its own rather than through `run` — the standing instructions
  // don't change anything on the board, so there's nothing to reload.
  const saveStandingInstructions = async () => {
    setStandingBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/schedule-instructions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: standingDraft }),
      });
      const body = (await res.json()) as { instructions?: { content: string }; error?: string };
      if (!res.ok || !body.instructions) throw new Error(body.error ?? `HTTP ${res.status}`);
      // The server sanitises, so echo its version back into the textarea.
      setStandingSaved(body.instructions.content);
      setStandingDraft(body.instructions.content);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save instructions');
    } finally {
      setStandingBusy(false);
    }
  };
  // Week, month and set lay days out as a calendar; the uncovered and
  // requests views are filtered work lists, so the calendar-only controls
  // hide there. The To draft view is a week list, not a calendar either.
  const calendarView = view === 'week' || view === 'month' || view === 'set';

  const toggleMineOnly = () => {
    setMineOnly((v) => {
      writeMyShiftsPref(!v);
      return !v;
    });
  };

  // The commitment boundary (schedule-core): every Monday locks the admin's
  // confirmed-horizon setting worth of days (two weeks by default). Dates
  // from here on get the "≈ tentative" treatment, and a banner explains it
  // whenever the visible range reaches past the boundary.
  const firstTentative = firstTentativeDate(todayLocal(), horizonDays);

  // Uncovered shifts from today forward (the fetched range reaches back to
  // Monday only for the hours math — past gaps aren't actionable).
  const uncoveredShifts = useMemo(() => {
    if (view !== 'uncovered') return [];
    const today = todayLocal();
    return (data?.shifts ?? []).filter((s) => s.shift_date >= today && isUncovered(s));
  }, [view, data]);

  // Shifts with an outstanding ask — the Requests view. Every kind lands
  // here: pending shift requests and open sub requests from today forward,
  // and pending hours changes on any fetched shift, past ones included (the
  // payload only ever holds pending/open rows, so shift-id membership is
  // enough).
  const requestShifts = useMemo(() => {
    if (view !== 'requests') return [];
    const today = todayLocal();
    const withRequests = new Set([
      ...(data?.shiftRequests ?? []).map((r) => r.shift_id),
      ...(data?.subRequests ?? []).map((s) => s.shift_id),
    ]);
    const withHoursChanges = new Set((data?.hoursChangeRequests ?? []).map((r) => r.shift_id));
    return (data?.shifts ?? []).filter(
      (s) => (s.shift_date >= today && withRequests.has(s.id)) || withHoursChanges.has(s.id)
    );
  }, [view, data]);

  // A month wholly behind us has nothing upcoming, so history months always
  // show every day (and the Past shifts toggle hides — nothing to reveal).
  const monthIsPast = monthStart < monthStartOf(todayLocal());

  // The filter row under the toolbar only renders when a filter applies.
  const showMineFilter = Boolean(selfId) && calendarView;
  const showPastFilter = view === 'month' && !monthIsPast;
  const showStaffFilter = canManage && calendarView;

  const days = useMemo(() => {
    if (view === 'month') {
      const all = Array.from({ length: daysInMonth(monthStart) }, (_, i) => addDays(monthStart, i));
      if (showPast || monthIsPast) return all;
      const today = todayLocal();
      return all.filter((d) => d >= today);
    }
    if (view === 'set') {
      const today = todayLocal();
      const out: string[] = [];
      for (let d = today; d <= setEnd; d = addDays(d, 1)) out.push(d);
      return out;
    }
    if (view === 'uncovered') {
      return [...new Set(uncoveredShifts.map((s) => s.shift_date))].sort();
    }
    if (view === 'draft') return [];
    if (view === 'requests') {
      return [...new Set(requestShifts.map((s) => s.shift_date))].sort();
    }
    return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  }, [view, weekStart, monthStart, setEnd, uncoveredShifts, requestShifts, showPast, monthIsPast]);

  const shiftsByDate = useMemo(() => {
    const map = new Map<string, BoardShift[]>();
    for (const shift of data?.shifts ?? []) {
      const list = map.get(shift.shift_date) ?? [];
      list.push(shift);
      map.set(shift.shift_date, list);
    }
    return map;
  }, [data]);

  const staffById = useMemo(() => new Map((data?.staff ?? []).map((s) => [s.id, s])), [data]);

  // Shift id → the on-call people the rule would name instead, for live
  // shifts the auto action owns whose day's on-call no longer follows rule 1
  // (a founder working that day takes the call) — someone was added or moved
  // since the fill. Manage side only; re-running Auto on-call fixes them.
  const onCallDrift = useMemo(() => {
    const drift = new Map<string, string[]>();
    if (!canManage) return drift;
    const today = todayLocal();
    const eligibleIds = new Set(onCallPeople(data?.staff ?? []).map((p) => p.id));
    for (const shift of data?.shifts ?? []) {
      if (shift.status !== 'active' || shift.is_draft || shift.on_call_manual) continue;
      if (shift.shift_date < today) continue;
      const expected = workingOnCall(shiftsByDate.get(shift.shift_date) ?? [], eligibleIds);
      if (expected.length > 0 && !expected.includes(shift.on_call_staff_id ?? '')) {
        drift.set(shift.id, expected);
      }
    }
    return drift;
  }, [canManage, data, shiftsByDate]);

  // Shift id → who an open AI draft would put on call (proposal summary
  // onCall, worked out server-side by the on-call rule as if the draft were
  // live). Only shifts whose on-call the draft would change are listed;
  // approving the draft re-plans the week from what actually lands.
  const draftOnCall = useMemo(() => {
    const map = new Map<string, OnCallRecommendation>();
    for (const p of data?.proposals ?? []) {
      if (p.status !== 'draft') continue;
      for (const r of proposalOnCall(p)) map.set(r.shiftId, r);
    }
    return map;
  }, [data]);

  const requestsByShift = useMemo(() => {
    const map = new Map<string, ShiftRequestRow[]>();
    for (const request of data?.shiftRequests ?? []) {
      const list = map.get(request.shift_id) ?? [];
      list.push(request);
      map.set(request.shift_id, list);
    }
    return map;
  }, [data]);

  const hoursChangesByShift = useMemo(() => {
    const map = new Map<string, HoursChangeRequestRow[]>();
    for (const change of data?.hoursChangeRequests ?? []) {
      const list = map.get(change.shift_id) ?? [];
      list.push(change);
      map.set(change.shift_id, list);
    }
    return map;
  }, [data]);

  const subsByShift = useMemo(() => {
    const map = new Map<string, SubRequestRow[]>();
    for (const sub of data?.subRequests ?? []) {
      const list = map.get(sub.shift_id) ?? [];
      list.push(sub);
      map.set(sub.shift_id, list);
    }
    return map;
  }, [data]);

  // Shifts the viewer is on — those cards get the gold treatment (the shift,
  // not its whole day: a double-shift day has slots they aren't working).
  const selfShiftIds = useMemo(() => {
    const ids = new Set<string>();
    if (!selfId) return ids;
    for (const shift of data?.shifts ?? []) {
      if (shift.status === 'cancelled') continue;
      if (shift.assignments.some((a) => a.staff_id === selfId)) ids.add(shift.id);
    }
    return ids;
  }, [data, selfId]);

  // The rest rule (an evening close followed by a next-morning open) over
  // every assignment on the board plus the day either side of the range.
  // Drafts count too — a proposal under review should show its faults.
  const restEntries = useMemo<RestEntry[]>(() => {
    const entries: RestEntry[] = [];
    for (const shift of data?.shifts ?? []) {
      if (shift.status !== 'active') continue;
      for (const a of shift.assignments) {
        entries.push({
          id: a.id,
          staffId: a.staff_id,
          date: shift.shift_date,
          startsAt: a.starts_at,
          endsAt: a.ends_at,
        });
      }
    }
    for (const a of data?.neighborAssignments ?? []) {
      entries.push({
        id: null,
        staffId: a.staff_id,
        date: a.shift_date,
        startsAt: a.starts_at,
        endsAt: a.ends_at,
      });
    }
    return entries;
  }, [data]);

  /** Assignment id → why it breaks the rest rule. */
  const restNotes = useMemo(() => {
    const notes = new Map<string, string>();
    for (const v of findRestViolations(restEntries)) {
      if (v.evening.id) notes.set(v.evening.id, restNoteFor('evening', v.opening));
      if (v.opening.id) notes.set(v.opening.id, restNoteFor('opening', v.evening));
    }
    return notes;
  }, [restEntries]);

  /** What adding `staffId` to a shift for these hours would break, if anything. */
  const restCheck = useCallback(
    (staffId: string, date: string, startsAt: string, endsAt: string): string | null => {
      const probe: RestEntry = { id: 'probe', staffId, date, startsAt, endsAt };
      for (const v of findRestViolations([...restEntries, probe])) {
        if (v.evening === probe) return restNoteFor('evening', v.opening);
        if (v.opening === probe) return restNoteFor('opening', v.evening);
      }
      return null;
    },
    [restEntries]
  );

  // Hours already scheduled per staff id, bucketed by Monday week start —
  // the month and uncovered views span several weeks, and the assignment
  // picker's "h wk" figure must be the hours of the shift's own week.
  const weekHoursByWeek = useMemo(() => {
    const byWeek: Record<string, Record<string, number>> = {};
    for (const shift of data?.shifts ?? []) {
      if (shift.status !== 'active') continue;
      const week = weekStartOf(shift.shift_date);
      byWeek[week] ??= {};
      const bucket = byWeek[week];
      for (const a of shift.assignments) {
        bucket[a.staff_id] = (bucket[a.staff_id] ?? 0) + assignmentHours(a.starts_at, a.ends_at);
      }
    }
    return byWeek;
  }, [data]);

  // The manage-side hours panel beside the week and set boards: everyone's
  // hours for the visible week (in Set, the week scrolled to), drafts kept
  // apart from live. A separate rollup from weekHoursByWeek on purpose — the
  // picker's "h wk" folds drafts in.
  const hoursWeek = view === 'set' ? setViewWeek : weekStart;
  const weekHours = useMemo(
    () =>
      canManage && (view === 'week' || view === 'set')
        ? weekHoursRows(data?.staff ?? [], data?.shifts ?? [], hoursWeek)
        : null,
    [canManage, view, data, hoursWeek]
  );

  // Set view: watch the day sections and take the week of the topmost one
  // inside a band near the top of the viewport. Re-attached whenever the
  // list of days (or the filters that hide some) changes.
  const dayListRef = useRef<HTMLDivElement | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: days, filters and data change which sections are rendered, so they re-attach the observer
  useEffect(() => {
    if (view !== 'set' || !canManage) return;
    const list = dayListRef.current;
    if (!list || typeof IntersectionObserver === 'undefined') return;
    const sections = Array.from(list.querySelectorAll<HTMLElement>('[data-date]'));
    if (sections.length === 0) return;
    const onScreen = new Set<HTMLElement>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) onScreen.add(e.target as HTMLElement);
          else onScreen.delete(e.target as HTMLElement);
        }
        const top = sections.find((el) => onScreen.has(el));
        if (top?.dataset.date) setSetViewWeek(weekStartOf(top.dataset.date));
      },
      { rootMargin: '-15% 0px -70% 0px' }
    );
    for (const el of sections) observer.observe(el);
    return () => observer.disconnect();
  }, [view, canManage, days, mineOnly, staffFilter, data]);

  const toggleStaffFilter = useCallback((staffId: string) => {
    setStaffFilter((prev) => {
      const next = new Set(prev);
      if (next.has(staffId)) next.delete(staffId);
      else next.add(staffId);
      return next;
    });
  }, []);

  // Every board mutation goes through here. With `apply`, the change shows
  // on the board before the request leaves (an assignment gone the moment
  // "remove" is tapped), the board stays live meanwhile, and the reload that
  // follows only brings what the server derives (coverage, hours, sync
  // flags); a refusal puts the snapshot back and shows why. Without it —
  // creates whose rows the server shapes, batch actions — the board waits
  // on the reload as before, with the controls held.
  const run = useCallback(
    async (
      action: () => Promise<{ error?: string }>,
      apply?: (current: BoardData) => BoardData
    ) => {
      setError(null);
      if (apply) {
        let snapshot: BoardData | null = null;
        setData((current) => {
          snapshot = current;
          return current ? apply(current) : current;
        });
        const { error: actionError } = await action();
        if (actionError) {
          setData(() => snapshot);
          setError(actionError);
          return actionError;
        }
        void reload();
        return null;
      }
      setBusy(true);
      const { error: actionError } = await action();
      await reload();
      if (actionError) setError(actionError);
      setBusy(false);
      return actionError ?? null;
    },
    [reload, setData]
  );

  const openNewShift = (date: string) => {
    setForm(emptyShiftForm);
    setFormTarget(`new:${date}`);
  };

  const openEditShift = (shift: BoardShift) => {
    setForm({
      label: shift.label,
      startsAt: hhmm(shift.starts_at),
      endsAt: hhmm(shift.ends_at),
      staffNeeded: String(shift.staff_needed),
      notes: shift.notes ?? '',
    });
    setFormTarget(`edit:${shift.id}`);
  };

  // Draft proposals to show banners for: the visible week's in week view,
  // every fetched one (sorted by week) in month and To draft, and in Set the
  // ones for weeks the locked window touches.
  const visibleProposals = useMemo(() => {
    const drafts = (data?.proposals ?? []).filter((p) => p.status === 'draft');
    if (view === 'week') return drafts.filter((p) => p.week_start === weekStart);
    const sorted = [...drafts].sort((a, b) => a.week_start.localeCompare(b.week_start));
    if (view === 'month' || view === 'draft') return sorted;
    if (view === 'set') return sorted.filter((p) => p.week_start <= setEnd);
    return [];
  }, [data, view, weekStart, setEnd]);

  // To draft view: every upcoming week with an uncovered shift today or
  // later, with how much is open and whether a draft is already waiting.
  const draftWeekRows = useMemo((): DraftWeekRow[] => {
    if (view !== 'draft') return [];
    const today = todayLocal();
    const byWeek = new Map<string, DraftWeekRow>();
    for (const s of data?.shifts ?? []) {
      if (s.shift_date < today || !isUncovered(s)) continue;
      const week = weekStartOf(s.shift_date);
      const row = byWeek.get(week) ?? { week, shifts: 0, openSlots: 0, hasDraft: false };
      row.shifts += 1;
      row.openSlots += s.staff_needed - s.assignments.filter((a) => !a.is_draft).length;
      byWeek.set(week, row);
    }
    const draftedWeeks = new Set(
      (data?.proposals ?? []).filter((p) => p.status === 'draft').map((p) => p.week_start)
    );
    return [...byWeek.values()]
      .sort((a, b) => a.week.localeCompare(b.week))
      .map((row) => ({ ...row, hasDraft: draftedWeeks.has(row.week) }));
  }, [view, data]);

  // The weeks ticked in the To draft view: the admin's pick (dropping weeks
  // no longer listed), else every week without a draft, up to one run's cap.
  const draftPicked = useMemo(() => {
    const listed = new Set(draftWeekRows.map((r) => r.week));
    if (draftPick) return [...draftPick].filter((w) => listed.has(w)).sort();
    return draftWeekRows
      .filter((r) => !r.hasDraft)
      .slice(0, MAX_DRAFT_WEEKS)
      .map((r) => r.week);
  }, [draftWeekRows, draftPick]);

  const toggleDraftPick = (week: string) => {
    const next = new Set(draftPicked);
    if (next.has(week)) next.delete(week);
    else if (next.size < MAX_DRAFT_WEEKS) next.add(week);
    setDraftPick(next);
  };

  // Weeks the Draft button targets: the visible week; in month view every
  // week that still has an uncovered shift today or later; in Set the same,
  // through the last locked day; in To draft the weeks ticked.
  const draftTargetWeeks = useMemo(() => {
    if (view === 'week') return [weekStart];
    if (view === 'draft') return draftPicked;
    if (view !== 'month' && view !== 'set') return [];
    const today = todayLocal();
    const weeks = new Set<string>();
    for (const s of data?.shifts ?? []) {
      if (s.shift_date < today || !isUncovered(s)) continue;
      if (view === 'set' && s.shift_date > setEnd) continue;
      weeks.add(weekStartOf(s.shift_date));
    }
    return [...weeks].sort();
  }, [view, weekStart, data, setEnd, draftPicked]);

  const syncMomence = async () => {
    await run(async () => {
      // Manual syncs reach back a day so yesterday's rows get reconciled
      // against the full day's sessions, repairing anything a run mid-day got
      // wrong (the cron only looks forward from today).
      const res = await fetch('/api/admin/sync-shifts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lookbackDays: 1 }),
      });
      if (!res.ok) {
        try {
          return {
            error: ((await res.json()) as { error?: string }).error ?? `HTTP ${res.status}`,
          };
        } catch {
          return { error: `HTTP ${res.status}` };
        }
      }
      // A Momence sync rewrites shifts wholesale — same staleness risk as any
      // other board mutation.
      invalidateJson('/api/admin/schedule-board');
      return {};
    });
  };

  // Poll until every target week has a draft proposal that wasn't there when
  // the run started (the agent sessions run async; a refinement's superseding
  // proposal is a new id just like a fresh draft's); ~3min budget. Shared by
  // draft runs and refinements — one agent run at a time. The run is kept on
  // this device (PENDING_DRAFT_KEY) so a reload mid-run picks the wait back
  // up instead of losing track of the draft on its way.
  const loadRef = useRef(load);
  loadRef.current = load;
  const pollForNewProposals = (pending: PendingDraftRun, onSettle: (ok: boolean) => void) => {
    writeBackup(PENDING_DRAFT_KEY, pending, null);
    const beforeIds = new Set(pending.beforeIds);
    const sorted = [...pending.weeks].sort();
    const pollUrl = `/api/admin/schedule-board?start=${sorted[0]}&end=${addDays(sorted[sorted.length - 1] ?? sorted[0], 6)}&includeDrafts=1`;
    const settle = (ok: boolean) => {
      if (draftPollRef.current) clearInterval(draftPollRef.current);
      draftPollRef.current = null;
      clearBackup(PENDING_DRAFT_KEY);
      onSettle(ok);
    };
    if (draftPollRef.current) clearInterval(draftPollRef.current);
    draftPollRef.current = setInterval(async () => {
      const boardRes = await fetch(pollUrl).catch(() => null);
      if (boardRes?.ok) {
        const board = (await boardRes.json()) as BoardData;
        const freshWeeks = new Set(
          (board.proposals ?? []).filter((p) => !beforeIds.has(p.id)).map((p) => p.week_start)
        );
        if (pending.weeks.every((w) => freshWeeks.has(w))) {
          settle(true);
          // Reload whatever is in view (the poll's range may not be it).
          void loadRef.current();
          return;
        }
      }
      if (Date.now() - pending.startedAt > DRAFT_WAIT_MS) {
        setError(
          'The agent is taking longer than expected — refresh in a minute or check the agent logs.'
        );
        settle(false);
      }
    }, 5000);
  };

  const newPendingRun = (kind: PendingDraftRun['kind'], weeks: string[], withNote: boolean) => ({
    kind,
    weeks,
    withNote,
    beforeIds: (data?.proposals ?? []).map((p) => p.id),
    startedAt: Date.now(),
  });

  // A run started before a reload: wait for it again while its budget lasts.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on mount
  useEffect(() => {
    const pending = readBackup<PendingDraftRun>(PENDING_DRAFT_KEY)?.value;
    if (!pending || !Array.isArray(pending.weeks) || pending.weeks.length === 0) return;
    if (Date.now() - pending.startedAt > DRAFT_WAIT_MS) {
      clearBackup(PENDING_DRAFT_KEY);
      return;
    }
    if (pending.kind === 'refine') {
      setRefiningWeek(pending.weeks[0] ?? null);
      pollForNewProposals(pending, () => setRefiningWeek(null));
    } else {
      setDrafting(true);
      setDraftingRun({ weeks: pending.weeks.length, withNote: pending.withNote });
      pollForNewProposals(pending, () => setDrafting(false));
    }
  }, []);

  const draftSchedule = async () => {
    const targetWeeks = draftTargetWeeks;
    if (targetWeeks.length === 0) return;
    setDrafting(true);
    setDraftingRun({ weeks: targetWeeks.length, withNote: Boolean(draftNote.trim()) });
    setDraftComposerOpen(false);
    setError(null);
    const res = await fetch('/api/admin/schedule-draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // The note applies to every week in the run; empty means a plain draft.
      body: JSON.stringify({ weekStarts: targetWeeks, prompt: draftNote.trim() }),
    });
    if (!res.ok) {
      try {
        setError(((await res.json()) as { error?: string }).error ?? `HTTP ${res.status}`);
      } catch {
        setError(`HTTP ${res.status}`);
      }
      setDrafting(false);
      return;
    }
    pollForNewProposals(newPendingRun('draft', targetWeeks, Boolean(draftNote.trim())), (ok) => {
      setDrafting(false);
      if (ok) {
        setDraftNote('');
        // The drafted weeks now have proposals; let the default pick move on.
        setDraftPick(null);
      }
    });
  };

  // Send a follow-up note into the drafting conversation behind a week's open
  // proposal; the revised draft supersedes it and arrives via the same poll.
  // Returns whether the request was accepted (so the composer keeps the note
  // on failure).
  const refineDraft = async (week: string, prompt: string): Promise<boolean> => {
    setError(null);
    const res = await fetch('/api/admin/schedule-draft-refine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ weekStart: week, prompt }),
    });
    if (!res.ok) {
      try {
        setError(((await res.json()) as { error?: string }).error ?? `HTTP ${res.status}`);
      } catch {
        setError(`HTTP ${res.status}`);
      }
      return false;
    }
    setRefiningWeek(week);
    pollForNewProposals(newPendingRun('refine', [week], true), () => setRefiningWeek(null));
    return true;
  };

  useEffect(
    () => () => {
      if (draftPollRef.current) clearInterval(draftPollRef.current);
    },
    []
  );

  const proposalAction = (body: Record<string, unknown>) =>
    run(() => api('POST', '/api/admin/schedule-proposals', body));

  // Fill on-call across the visible range by the rule (schedule-core
  // on-call.ts), one person per day; the server skips past and hand-picked days.
  const autoOnCall = () =>
    run(async () => {
      const res = await fetch('/api/admin/shift-on-call', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ start: range.start, end: range.end }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        unfilled?: number;
        error?: string;
      };
      if (!res.ok) return { error: body.error ?? `HTTP ${res.status}` };
      invalidateJson('/api/admin/schedule-board');
      return body.unfilled
        ? {
            error: `${body.unfilled} day${body.unfilled === 1 ? '' : 's'} left with nobody on call — everyone on call has time off then.`,
          }
        : {};
    });

  // Mark shifts set in stone ahead of the horizon (or hand them back to the
  // date rule). One reload after the batch; the first failure stops it.
  const setConfirmed = (shiftIds: string[], confirmed: boolean) =>
    run(async () => {
      for (const id of shiftIds) {
        const result = await api('PATCH', '/api/admin/shifts', { id, confirmed });
        if (result.error) return result;
      }
      return {};
    });

  const submitShiftForm = async () => {
    if (!formTarget) return;
    const staffNeeded = Number.parseInt(form.staffNeeded, 10);
    const payload = {
      label: form.label.trim(),
      startsAt: form.startsAt,
      endsAt: form.endsAt,
      staffNeeded: Number.isNaN(staffNeeded) ? 2 : staffNeeded,
      notes: form.notes.trim() || null,
    };
    const [mode, target] = formTarget.split(':');
    await run(() =>
      mode === 'new'
        ? api('POST', '/api/admin/shifts', { ...payload, shiftDate: target })
        : api('PATCH', '/api/admin/shifts', { ...payload, id: target })
    );
    setFormTarget(null);
  };

  const weekLabel = `${formatChipDate(weekStart)} – ${formatChipDate(addDays(weekStart, 6))}`;
  const hoursWeekLabel = `${formatChipDate(hoursWeek)} – ${formatChipDate(addDays(hoursWeek, 6))}`;

  if (loading) {
    return <p className="font-mono text-sm text-white/40">Loading schedule…</p>;
  }

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          {/* Toolbar rows wrap: on a phone the pills, the range controls
            and the manage actions each stack onto as many lines as they need
            rather than running off the right edge of the viewport. This row
            changes what you're looking at (square pills); the range in view
            sits on its own line beneath it; the filter row below that
            narrows it (round gold filter chips). */}
          <span className="flex flex-wrap gap-1.5">
            <button
              type="button"
              className={pillClass(view === 'set')}
              aria-pressed={view === 'set'}
              title="The schedule as it's set in stone: today through the last locked day"
              onClick={() => setView('set')}
            >
              Set
            </button>
            <button
              type="button"
              className={pillClass(view === 'week')}
              aria-pressed={view === 'week'}
              onClick={() => setView('week')}
            >
              Week
            </button>
            <button
              type="button"
              className={pillClass(view === 'month')}
              aria-pressed={view === 'month'}
              onClick={() => setView('month')}
            >
              Month
            </button>
            {canManage && (
              <button
                type="button"
                className={pillClass(view === 'draft')}
                aria-pressed={view === 'draft'}
                title="Every upcoming week that still has unstaffed shifts, to draft in one run"
                onClick={() => setView('draft')}
              >
                To draft
              </button>
            )}
            {canManage && (
              <button
                type="button"
                className={pillClass(view === 'uncovered')}
                aria-pressed={view === 'uncovered'}
                onClick={() => setView('uncovered')}
              >
                Uncovered
              </button>
            )}
            {canManage && (
              <button
                type="button"
                className={pillClass(view === 'requests')}
                aria-pressed={view === 'requests'}
                title="Shifts with an outstanding shift request, open sub request, or hours change"
                onClick={() => setView('requests')}
              >
                Requests
                {pendingRequestCount > 0 && (
                  <span className="ml-1.5 rounded-full bg-[var(--pyre-red)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--pyre-creme)]">
                    {pendingRequestCount}
                  </span>
                )}
              </button>
            )}
          </span>

          {view === 'week' && (
            <>
              <button
                type="button"
                className={buttonClass}
                onClick={() => setWeekStart(addDays(weekStart, -7))}
              >
                ‹ Prev
              </button>
              <button
                type="button"
                className={buttonClass}
                onClick={() => setWeekStart(weekStartOf(todayLocal()))}
              >
                This week
              </button>
              <button
                type="button"
                className={buttonClass}
                onClick={() => setWeekStart(addDays(weekStart, 7))}
              >
                Next ›
              </button>
            </>
          )}

          {view === 'month' && (
            <>
              <button
                type="button"
                className={buttonClass}
                onClick={() => setMonthStart(addMonths(monthStart, -1))}
              >
                ‹ Prev
              </button>
              <button
                type="button"
                className={buttonClass}
                onClick={() => setMonthStart(monthStartOf(todayLocal()))}
              >
                This month
              </button>
              <button
                type="button"
                className={buttonClass}
                onClick={() => setMonthStart(addMonths(monthStart, 1))}
              >
                Next ›
              </button>
            </>
          )}

          {view === 'uncovered' && (
            <span className="font-mono text-xl font-bold text-white/80">
              {uncoveredShifts.length} uncovered through {range.end}
            </span>
          )}

          {view === 'draft' && (
            <span className="font-mono text-xl font-bold text-white/80">
              {draftWeekRows.length} week{draftWeekRows.length === 1 ? '' : 's'} with unstaffed
              shifts
            </span>
          )}

          {view === 'requests' && (
            <span className="font-mono text-xl font-bold text-white/80">
              {pendingRequestCount} outstanding request{pendingRequestCount === 1 ? '' : 's'}
            </span>
          )}

          {canManage && (
            <span className="flex flex-wrap gap-2 sm:ml-auto">
              {isAdmin && (
                <button
                  type="button"
                  className={buttonClass}
                  title="Employee action settings"
                  onClick={() => setShowSettings(!showSettings)}
                >
                  ⚙ Settings
                </button>
              )}
              <button
                type="button"
                className={buttonClass}
                onClick={() => void syncMomence()}
                disabled={busy || drafting}
              >
                Sync Momence
              </button>
              {(view === 'week' || view === 'month') && (
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() => void autoOnCall()}
                  disabled={busy || drafting}
                  title="Name who's on call for every shift from today on: someone on call who works that day takes it, otherwise it's split evenly between those free. Shifts picked by hand are left alone."
                >
                  Auto on-call
                </button>
              )}
              {(view === 'week' || view === 'month' || view === 'set' || view === 'draft') && (
                <button
                  type="button"
                  className={`${buttonClass} border-[var(--pyre-red)]/50 text-[var(--pyre-creme)]`}
                  onClick={() => setDraftComposerOpen((open) => !open)}
                  disabled={busy || drafting || draftTargetWeeks.length === 0}
                  title={
                    view === 'month'
                      ? 'Drafts every week this month that still has uncovered shifts'
                      : view === 'set'
                        ? 'Drafts the unstaffed shifts in every week of the set schedule'
                        : view === 'draft'
                          ? `Drafts the weeks ticked below (up to ${MAX_DRAFT_WEEKS} per run)`
                          : undefined
                  }
                >
                  {drafting
                    ? 'Drafting…'
                    : view === 'month' || view === 'set'
                      ? `✦ Draft uncovered (${draftTargetWeeks.length} wk)`
                      : view === 'draft'
                        ? `✦ Draft selected (${draftTargetWeeks.length} wk)`
                        : '✦ Draft schedule'}
                </button>
              )}
            </span>
          )}
          {busy && <span className="font-mono text-xs text-white/40">Saving…</span>}
          {!busy && refreshing && <span className="font-mono text-xs text-white/40">Loading…</span>}
        </div>

        {/* The range in view gets its own line between the view controls and
            the filters so it reads as a heading rather than trailing the nav
            buttons — on a phone it no longer wraps mid-row. */}
        {calendarView && (
          <p className="pt-3 font-mono text-2xl font-bold text-white/80">
            {view === 'week'
              ? weekLabel
              : view === 'set'
                ? `Set through ${formatChipDate(setEnd)}`
                : monthLabel(monthStart)}
          </p>
        )}

        {(showMineFilter || showPastFilter || showStaffFilter) && (
          <div className="flex flex-wrap items-center gap-2">
            <span className={toolbarCaptionClass}>Filter</span>
            {showMineFilter && (
              <button
                type="button"
                className={filterChipClass(mineOnly)}
                aria-pressed={mineOnly}
                title="Only show shifts you're assigned to"
                onClick={toggleMineOnly}
              >
                My shifts
              </button>
            )}
            {showPastFilter && (
              <button
                type="button"
                className={filterChipClass(showPast)}
                aria-pressed={showPast}
                title="Show days earlier in the month"
                onClick={() => setShowPast((v) => !v)}
              >
                Past shifts
              </button>
            )}
            {showStaffFilter && (
              <StaffMultiSelect
                staff={data?.staff ?? []}
                selected={staffFilter}
                onChange={setStaffFilter}
              />
            )}
          </div>
        )}
      </div>

      {weekHours && (
        <WeekHoursSheet
          weekLabel={hoursWeekLabel}
          rows={weekHours.rows}
          totals={weekHours.totals}
          selected={staffFilter}
          onToggle={toggleStaffFilter}
        />
      )}

      {/* With the hours panel up (manage side, week view) the board splits
          into a sticky hours column and the day list on lg+; the panel is a
          floating button + bottom sheet below that, so the list keeps the
          full width of a phone. */}
      <div
        className={
          weekHours
            ? 'lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:items-start lg:gap-6'
            : undefined
        }
      >
        {weekHours && (
          <WeekHoursSidebar
            weekLabel={hoursWeekLabel}
            rows={weekHours.rows}
            totals={weekHours.totals}
            selected={staffFilter}
            onToggle={toggleStaffFilter}
          />
        )}
        <div className="min-w-0 space-y-6">
          {error && <ErrorBanner mono>{error}</ErrorBanner>}

          {view !== 'set' && view !== 'draft' && range.end >= firstTentative && (
            <p className="rounded border border-white/10 bg-white/5 px-3 py-2 font-mono text-xs text-white/60">
              Set in stone through{' '}
              <span className="font-bold text-[var(--pyre-creme)]">
                {formatChipDate(addDays(firstTentative, -1))}
              </span>{' '}
              ·{' '}
              <span className="font-bold text-[var(--pyre-red)]">
                {formatChipDate(firstTentative)}
              </span>{' '}
              onward is <span className="font-bold text-[var(--pyre-red)]">≈ tentative</span> — a
              working plan to keep requesting shifts and logging time off into, but times and
              assignments can still change until the week locks (every Monday locks the next{' '}
              {horizonDays} days).
              {canManage &&
                ' To promise a shift sooner, open it and choose Confirm, or confirm a whole day from its heading.'}
            </p>
          )}

          {draftComposerOpen &&
            !drafting &&
            canManage &&
            view !== 'uncovered' &&
            view !== 'requests' && (
              <section className="space-y-2 rounded-lg border border-[var(--pyre-red)]/40 bg-[var(--pyre-red)]/[0.06] p-3">
                <label
                  className="block font-mono text-xs font-bold uppercase tracking-wide text-white/50"
                  htmlFor="draft-note"
                >
                  Anything to keep in mind? (optional)
                </label>
                <textarea
                  id="draft-note"
                  // biome-ignore lint/a11y/noAutofocus: the composer only opens on an explicit click
                  autoFocus
                  rows={3}
                  maxLength={MAX_DRAFT_PROMPT_LENGTH}
                  className={inputClass}
                  placeholder="e.g. Asana and Cortney need training shifts with Wes, give Sarah and Omar each a shift to lead, and Liz needs 1 setup + 1 full shift."
                  value={draftNote}
                  onChange={(e) => setDraftNote(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setDraftComposerOpen(false);
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void draftSchedule();
                  }}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={`${buttonClass} border-[var(--pyre-red)]/50 text-[var(--pyre-creme)]`}
                    onClick={() => void draftSchedule()}
                    disabled={busy || draftTargetWeeks.length === 0}
                  >
                    ✦ Draft{draftTargetWeeks.length > 1 ? ` ${draftTargetWeeks.length} weeks` : ''}
                  </button>
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() => setDraftComposerOpen(false)}
                  >
                    Cancel
                  </button>
                  <span className="font-mono text-xs text-white/40">
                    Guides the agent's judgment for{' '}
                    {draftTargetWeeks.length > 1
                      ? `all ${draftTargetWeeks.length} weeks in this run`
                      : `the week of ${formatChipDate(draftTargetWeeks[0] ?? weekStart)}`}
                    . Availability and staffing limits still win. ⌘⏎ to draft.
                  </span>
                  {draftNote.length > MAX_DRAFT_PROMPT_LENGTH - 100 && (
                    <span className="font-mono text-xs text-white/40">
                      {MAX_DRAFT_PROMPT_LENGTH - draftNote.length} left
                    </span>
                  )}
                </div>
              </section>
            )}

          {drafting && (
            <p className="rounded border border-white/10 bg-white/5 px-3 py-2 font-mono text-xs text-white/60">
              Syncing Momence and drafting{' '}
              {draftingRun.weeks > 1 ? `${draftingRun.weeks} weeks` : 'the week'}
              {draftingRun.withNote ? ' with your note' : ''} — proposals will appear here (usually
              under a minute)…
            </p>
          )}

          {isAdmin && showSettings && (
            <section className="space-y-2 rounded-lg border border-white/10 bg-white/[0.03] p-3">
              <p className="font-mono text-xs font-bold uppercase tracking-wide text-white/40">
                Employee actions
              </p>
              <label className="flex items-center gap-2 font-mono text-xs text-white/70">
                <input
                  type="checkbox"
                  checked={settings.shiftRequestsEnabled}
                  disabled={busy}
                  onChange={(e) =>
                    void run(
                      () =>
                        api('POST', '/api/admin/schedule-settings', {
                          key: 'shift_requests',
                          enabled: e.target.checked,
                        }),
                      (board) => ({
                        ...board,
                        settings: {
                          ...(board.settings ?? DEFAULT_SETTINGS),
                          shiftRequestsEnabled: e.target.checked,
                        },
                      })
                    )
                  }
                />
                Employees can request open shifts (a manager approves before they're assigned)
              </label>
              <label className="flex items-center gap-2 font-mono text-xs text-white/70">
                <input
                  type="checkbox"
                  checked={settings.subRequestsEnabled}
                  disabled={busy}
                  onChange={(e) =>
                    void run(
                      () =>
                        api('POST', '/api/admin/schedule-settings', {
                          key: 'sub_requests',
                          enabled: e.target.checked,
                        }),
                      (board) => ({
                        ...board,
                        settings: {
                          ...(board.settings ?? DEFAULT_SETTINGS),
                          subRequestsEnabled: e.target.checked,
                        },
                      })
                    )
                  }
                />
                Employees can request a sub (logs time off, emails the admins, and emails everyone
                available a one-click link to take the shift)
              </label>
              <label className="flex items-center gap-2 font-mono text-xs text-white/70">
                <input
                  type="checkbox"
                  checked={settings.hoursChangesEnabled}
                  disabled={busy}
                  onChange={(e) =>
                    void run(
                      () =>
                        api('POST', '/api/admin/schedule-settings', {
                          key: 'hours_changes',
                          enabled: e.target.checked,
                        }),
                      (board) => ({
                        ...board,
                        settings: {
                          ...(board.settings ?? DEFAULT_SETTINGS),
                          hoursChangesEnabled: e.target.checked,
                        },
                      })
                    )
                  }
                />
                Employees can change their own arrive and leave times on a shift (a manager approves
                before the schedule changes)
              </label>

              <div className="space-y-2 border-t border-white/10 pt-3">
                <p className="font-mono text-xs font-bold uppercase tracking-wide text-white/40">
                  Shift hours
                </p>
                <p className="font-mono text-xs text-white/50">
                  When someone added to a shift starts and finishes by default, counted from the
                  shift's first and last session (manual shifts use their own start and end).
                </p>
                <MinutesSetting
                  label="Arrive before the first session"
                  value={settings.arriveBeforeMin}
                  disabled={busy}
                  onSave={(minutes) =>
                    run(() =>
                      api('POST', '/api/admin/schedule-settings', {
                        key: 'arrive_before_min',
                        minutes,
                      })
                    )
                  }
                />
                <MinutesSetting
                  label="Leave after the last session"
                  value={settings.leaveAfterMin}
                  disabled={busy}
                  onSave={(minutes) =>
                    run(() =>
                      api('POST', '/api/admin/schedule-settings', {
                        key: 'leave_after_min',
                        minutes,
                      })
                    )
                  }
                />
              </div>

              <div className="space-y-2 border-t border-white/10 pt-3">
                <p className="font-mono text-xs font-bold uppercase tracking-wide text-white/40">
                  People needed
                </p>
                <p className="font-mono text-xs text-white/50">
                  How many people each shift needs, by rule. Rules are checked top to bottom and the
                  first one that fits a shift sets its count; leave a condition empty to match
                  anything. Applies to shifts synced from Momence, except ones whose count was set
                  by hand on the shift.
                </p>
                <StaffingRulesSettings
                  onSaved={() => {
                    invalidateJson('/api/admin/schedule-board');
                    void load();
                  }}
                />
              </div>

              <div className="space-y-2 border-t border-white/10 pt-3">
                <p className="font-mono text-xs font-bold uppercase tracking-wide text-white/40">
                  Set in stone
                </p>
                <p className="font-mono text-xs text-white/50">
                  How far ahead the schedule is locked, counted from each Monday. Dates after that
                  read as tentative on the board, the calendar, and Find a time, and stay out of
                  subscribed calendar feeds until they lock or are confirmed by hand.
                </p>
                <DaysSetting
                  label="Locked from each Monday"
                  value={settings.confirmedHorizonDays}
                  min={MIN_CONFIRMED_HORIZON_DAYS}
                  max={MAX_CONFIRMED_HORIZON_DAYS}
                  disabled={busy}
                  onSave={(days) =>
                    run(() =>
                      api('POST', '/api/admin/schedule-settings', {
                        key: 'confirmed_horizon_days',
                        days,
                      })
                    )
                  }
                />
              </div>

              <div className="space-y-2 border-t border-white/10 pt-3">
                <p className="font-mono text-xs font-bold uppercase tracking-wide text-white/40">
                  Payday
                </p>
                <p className="font-mono text-xs text-white/50">
                  When pay lands. Paydays show on the Week and Calendar views, and anyone can add
                  them to their own calendar from the Subscribe panel on the Calendar tab.
                </p>
                <PayScheduleSettings
                  onSaved={() => {
                    invalidateJson('/api/admin/schedule-board');
                    void load();
                  }}
                />
              </div>

              <div className="space-y-2 border-t border-white/10 pt-3">
                <p className="font-mono text-xs font-bold uppercase tracking-wide text-white/40">
                  Standing instructions for the AI drafter
                </p>
                <p className="font-mono text-xs text-white/50">
                  The requirements that hold every week — they go into every draft the agent makes.
                </p>
                <textarea
                  id="standing-instructions"
                  rows={6}
                  maxLength={MAX_STANDING_INSTRUCTIONS_LENGTH}
                  disabled={standingSaved === null || standingBusy}
                  className={inputClass}
                  placeholder={
                    standingSaved === null
                      ? 'Loading…'
                      : 'e.g. Wes never works Sundays. Saturday evenings always need two full-shift people plus a setup. Trainees are never the only lead on a shift.'
                  }
                  value={standingDraft}
                  onChange={(e) => setStandingDraft(e.target.value)}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() => void saveStandingInstructions()}
                    disabled={
                      standingSaved === null || standingBusy || standingDraft === standingSaved
                    }
                  >
                    {standingBusy ? 'Saving…' : 'Save instructions'}
                  </button>
                  {standingSaved !== null && standingDraft !== standingSaved && (
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={() => setStandingDraft(standingSaved)}
                      disabled={standingBusy}
                    >
                      Discard changes
                    </button>
                  )}
                  <span className="font-mono text-xs text-white/40">
                    {standingSaved !== null && standingDraft === standingSaved
                      ? standingSaved
                        ? 'Saved — every draft from here on uses these.'
                        : 'None set — drafts use the agent’s built-in rules only.'
                      : `${MAX_STANDING_INSTRUCTIONS_LENGTH - standingDraft.length} characters left`}
                  </span>
                </div>
              </div>
            </section>
          )}

          {visibleProposals.map((p) => (
            <ProposalBanner
              key={p.id}
              proposal={p}
              messages={(data?.draftMessages ?? []).filter(
                (m) => m.agent_session_id === p.agent_session_id
              )}
              busy={busy || drafting || refiningWeek !== null}
              refining={refiningWeek === p.week_start}
              onAction={proposalAction}
              onRefine={(prompt) => refineDraft(p.week_start, prompt)}
            />
          ))}

          {view === 'draft' && (
            <DraftWeekList
              rows={draftWeekRows}
              picked={draftPicked}
              setEnd={setEnd}
              loading={loading || refreshing}
              disabled={busy || drafting}
              onToggle={toggleDraftPick}
              onOpen={(week) => {
                setWeekStart(week);
                setView('week');
              }}
            />
          )}

          {view === 'uncovered' && days.length === 0 && !refreshing && (
            <p className="rounded border border-[var(--pyre-sage)]/40 bg-[var(--pyre-sage)]/10 px-3 py-2 font-mono text-xs text-[var(--pyre-sage)]">
              Every shift through {range.end} is fully staffed.
            </p>
          )}

          {view === 'requests' && days.length === 0 && !refreshing && (
            <p className="rounded border border-[var(--pyre-sage)]/40 bg-[var(--pyre-sage)]/10 px-3 py-2 font-mono text-xs text-[var(--pyre-sage)]">
              No outstanding shift, sub, or hours change requests — all caught up.
            </p>
          )}

          <div ref={dayListRef} className="space-y-4">
            {days.map((date) => {
              const allShifts = shiftsByDate.get(date) ?? [];
              let shifts = allShifts;
              if (view === 'uncovered') shifts = allShifts.filter(isUncovered);
              if (view === 'requests') {
                shifts = allShifts.filter((s) => requestShifts.includes(s));
              }
              if (mineOnly && calendarView && selfId) {
                shifts = shifts.filter((s) => s.assignments.some((a) => a.staff_id === selfId));
              }
              if (staffFilter.size > 0 && calendarView) {
                shifts = shifts.filter((s) =>
                  s.assignments.some((a) => staffFilter.has(a.staff_id))
                );
              }
              const dayDuties = dutyAssignmentsByDate.get(date) ?? [];
              const dayOffShift = offShiftByDate.get(date) ?? [];
              // With a filter on, skip day sections nobody selected is part of —
              // a filtered month would otherwise be a wall of "No shifts". An
              // off-shift duty of theirs that day counts as being part of it.
              const filteredDuty = dayDuties.some(
                (d) =>
                  (mineOnly && d.staff_id === selfId) ||
                  (staffFilter.size > 0 && staffFilter.has(d.staff_id))
              );
              if (
                (mineOnly || staffFilter.size > 0) &&
                calendarView &&
                shifts.length === 0 &&
                !filteredDuty &&
                formTarget !== `new:${date}`
              ) {
                return null;
              }
              // Beyond the horizon a day is tentative until every shift on
              // it has been confirmed by hand; a day with nothing on it yet
              // stays tentative. Mixed days label each shift so the
              // confirmed ones stand out from the heading's "≈ tentative".
              const beyondHorizon = date >= firstTentative;
              const today = todayLocal();
              const tentativeShiftIds = beyondHorizon
                ? shifts.filter((s) => isTentativeShift(s, today, horizonDays)).map((s) => s.id)
                : [];
              const dayConfirmed =
                beyondHorizon && shifts.length > 0 && tentativeShiftIds.length === 0;
              const dayMixed =
                beyondHorizon && tentativeShiftIds.length > 0 && shifts.some((s) => s.confirmed_at);
              return (
                <section
                  key={date}
                  data-date={date}
                  className="rounded-lg border border-white/10 bg-white/[0.03] p-3"
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h2 className="flex flex-wrap items-center gap-2 font-mono text-sm font-bold uppercase tracking-wide text-white/70">
                      {formatChipDate(date)}
                      {paydays.has(date) && (
                        <span
                          className="rounded bg-[var(--pyre-sage)]/15 px-2 py-0.5 text-[10px] tracking-wide text-[var(--pyre-sage)]"
                          title="Pay lands today"
                        >
                          Payday
                        </span>
                      )}
                      <ScheduleDayEvents events={eventsOn(data?.scheduleEvents, date)} />
                      {beyondHorizon && !dayConfirmed && (
                        <span
                          className="rounded bg-[var(--pyre-red)]/20 px-2 py-0.5 text-[10px] tracking-wide text-[var(--pyre-red)]"
                          title="This week hasn't locked yet — its schedule can still change"
                        >
                          ≈ tentative
                        </span>
                      )}
                      {dayConfirmed && (
                        <span
                          className="rounded bg-[var(--pyre-sage)]/20 px-2 py-0.5 text-[10px] tracking-wide text-[var(--pyre-sage)]"
                          title="Every shift on this day was confirmed by hand ahead of the week locking"
                        >
                          ✓ confirmed
                        </span>
                      )}
                    </h2>
                    <span className="flex flex-wrap items-center gap-2">
                      {canManage && calendarView && tentativeShiftIds.length > 0 && (
                        <button
                          type="button"
                          className={buttonClass}
                          disabled={busy}
                          title="Mark every shift on this day set in stone ahead of the week locking"
                          onClick={() => void setConfirmed(tentativeShiftIds, true)}
                        >
                          Confirm day
                        </button>
                      )}
                      {canManage && calendarView && (
                        <button
                          type="button"
                          className={buttonClass}
                          onClick={() => openNewShift(date)}
                        >
                          + Shift
                        </button>
                      )}
                    </span>
                  </div>

                  {formTarget === `new:${date}` && (
                    <ShiftForm
                      form={form}
                      setForm={setForm}
                      onSubmit={submitShiftForm}
                      onCancel={() => setFormTarget(null)}
                      busy={busy}
                    />
                  )}

                  {shifts.length === 0 && formTarget !== `new:${date}` && (
                    <p className="font-mono text-xs text-white/30">No shifts</p>
                  )}

                  {/* Flex order puts a part-day closure between the shifts around it. */}
                  <div className="flex flex-col gap-2">
                    {shifts.map((shift, index) => {
                      const tone = coverageTone(shift);
                      const notes = formatShiftNotes(shift);
                      const requests = requestsByShift.get(shift.id) ?? [];
                      const subs = subsByShift.get(shift.id) ?? [];
                      const hoursChanges = hoursChangesByShift.get(shift.id) ?? [];
                      const noLead =
                        shift.status === 'active' && missingShiftLead(shift.assignments, staffById);
                      const restBreaks = shift.assignments
                        .filter((a) => restNotes.has(a.id))
                        .map(
                          (a) =>
                            `${staffById.get(a.staff_id)?.display_name ?? '?'} ${restNotes.get(a.id)}`
                        );
                      const selfWorks = selfShiftIds.has(shift.id);
                      const expanded = !collapsedIds.has(shift.id);
                      const toggleExpanded = () => {
                        const next = new Set(collapsedIds);
                        if (expanded) next.add(shift.id);
                        else next.delete(shift.id);
                        setCollapsedIds(next);
                      };
                      return (
                        <div
                          key={shift.id}
                          id={`shift-${shift.id}`}
                          style={{ order: index * 2 + 1 }}
                          className={`rounded border ${toneBorder[tone]} ${shift.is_draft ? 'border-dashed' : ''} ${
                            selfWorks
                              ? 'border-l-4 border-l-[var(--pyre-gold)] bg-[var(--pyre-gold)]/[0.08]'
                              : 'bg-white/[0.03]'
                          } ${
                            initialLink.shift === shift.id
                              ? 'ring-2 ring-[var(--pyre-gold)]/60'
                              : ''
                          }`}
                        >
                          <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                            <button
                              type="button"
                              className="flex flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-left"
                              onClick={toggleExpanded}
                            >
                              <span
                                className={`font-semibold ${selfWorks ? 'text-[var(--pyre-gold)]' : ''}`}
                              >
                                {shift.label}
                              </span>
                              <span className="font-mono text-sm text-white/60">
                                {formatCompactTime(shift.starts_at)}–
                                {formatCompactTime(shift.ends_at)}
                              </span>
                              {selfWorks && (
                                <span className="rounded bg-[var(--pyre-gold)]/20 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]">
                                  you're on
                                </span>
                              )}
                              <span
                                className={`rounded px-2 py-0.5 font-mono text-xs ${toneChip[tone]}`}
                              >
                                {shift.status === 'cancelled'
                                  ? 'cancelled'
                                  : `${shift.assignments.length}/${shift.staff_needed}`}
                              </span>
                              {shift.is_draft && (
                                <span className="rounded bg-[var(--pyre-blue)]/25 px-2 py-0.5 font-mono text-xs text-[var(--pyre-creme)]">
                                  ✦ AI draft
                                </span>
                              )}
                              {shift.sync_flag && (
                                <span className="rounded bg-[var(--pyre-gold)]/20 px-2 py-0.5 font-mono text-xs text-[var(--pyre-gold)]">
                                  ⚠ {SYNC_FLAG_LABELS[shift.sync_flag]}
                                </span>
                              )}
                              {beyondHorizon && shift.confirmed_at && !dayConfirmed && (
                                <span
                                  className="rounded bg-[var(--pyre-sage)]/20 px-2 py-0.5 font-mono text-xs text-[var(--pyre-sage)]"
                                  title="Confirmed by hand ahead of the week locking"
                                >
                                  ✓ confirmed
                                </span>
                              )}
                              {dayMixed && !shift.confirmed_at && (
                                <span
                                  className="rounded bg-[var(--pyre-red)]/20 px-2 py-0.5 font-mono text-xs text-[var(--pyre-red)]"
                                  title="Still tentative — can change until the week locks"
                                >
                                  ≈ tentative
                                </span>
                              )}
                              {shift.status === 'active' &&
                                !shift.is_draft &&
                                (shift.on_call_staff_id ? (
                                  <span
                                    className={`rounded px-2 py-0.5 font-mono text-xs ${
                                      shift.on_call_staff_id === selfId
                                        ? 'bg-[var(--pyre-gold)]/20 text-[var(--pyre-gold)]'
                                        : 'bg-white/10 text-white/70'
                                    }`}
                                    title={`On call for the whole day${shift.on_call_manual ? ' (picked by hand)' : ''}`}
                                  >
                                    {shift.on_call_staff_id === selfId
                                      ? "you're on call"
                                      : `on call: ${staffById.get(shift.on_call_staff_id)?.display_name ?? '?'}`}
                                  </span>
                                ) : (
                                  canManage &&
                                  shift.shift_date >= todayLocal() && (
                                    <span
                                      className="rounded bg-white/5 px-2 py-0.5 font-mono text-xs text-white/40"
                                      title="Nobody is on call yet — use Auto on-call, or pick someone under Edit"
                                    >
                                      no on-call
                                    </span>
                                  )
                                ))}
                              {draftOnCall.has(shift.id) && (
                                <span
                                  className="rounded bg-[var(--pyre-blue)]/25 px-2 py-0.5 font-mono text-xs text-[var(--pyre-creme)]"
                                  title="Who the AI draft would put on call. It takes effect when the draft is approved, worked out again from whatever was accepted."
                                >
                                  draft on call:{' '}
                                  {draftOnCall.get(shift.id)?.staffId
                                    ? (staffById.get(draftOnCall.get(shift.id)?.staffId ?? '')
                                        ?.display_name ?? '?')
                                    : 'nobody free'}
                                </span>
                              )}
                              {onCallDrift.has(shift.id) && (
                                <span
                                  className="rounded bg-[var(--pyre-gold)]/20 px-2 py-0.5 font-mono text-xs text-[var(--pyre-gold)]"
                                  title="Someone on call is working this day, so they should take it — run Auto on-call to update"
                                >
                                  on-call:{' '}
                                  {(onCallDrift.get(shift.id) ?? [])
                                    .map((id) => staffById.get(id)?.display_name ?? '?')
                                    .join(' / ')}{' '}
                                  is working
                                </span>
                              )}
                              {noLead && (
                                <span
                                  className="rounded bg-[var(--pyre-gold)]/20 px-2 py-0.5 font-mono text-xs text-[var(--pyre-gold)]"
                                  title="Nobody on this shift is a founder or shift lead"
                                >
                                  ⚠ no shift lead
                                </span>
                              )}
                              {restBreaks.length > 0 && (
                                <span
                                  className="rounded bg-[var(--pyre-gold)]/20 px-2 py-0.5 font-mono text-xs text-[var(--pyre-gold)]"
                                  title={restBreaks.join('; ')}
                                >
                                  ⚠ evening then opening
                                </span>
                              )}
                              {requests.length > 0 && (
                                <span className="rounded bg-[var(--pyre-blue)]/25 px-2 py-0.5 font-mono text-xs text-[var(--pyre-creme)]">
                                  {canManage
                                    ? `${requests.length} request${requests.length > 1 ? 's' : ''}`
                                    : 'requested'}
                                </span>
                              )}
                              {subs.length > 0 && (
                                <span
                                  className="rounded bg-[var(--pyre-gold)]/20 px-2 py-0.5 font-mono text-xs text-[var(--pyre-gold)]"
                                  title="Someone on this shift requested a sub — open the shift to take it"
                                >
                                  sub needed
                                </span>
                              )}
                              <EmergencyChip emergency={subs.some((sub) => sub.is_emergency)} />
                              {hoursChanges.length > 0 && (
                                <span
                                  className="rounded bg-[var(--pyre-blue)]/25 px-2 py-0.5 font-mono text-xs text-[var(--pyre-creme)]"
                                  title="New arrive/leave times waiting for a manager to approve"
                                >
                                  {canManage
                                    ? `${hoursChanges.length} hours change${hoursChanges.length > 1 ? 's' : ''}`
                                    : 'hours change pending'}
                                </span>
                              )}
                              <span className="text-sm text-white/70">
                                {selfFirst(shift.assignments, selfId).map((a, i) => (
                                  <Fragment key={a.id}>
                                    {i > 0 && ', '}
                                    <span
                                      className={a.staff_id === selfId ? selfNameClass : undefined}
                                    >
                                      {staffById.get(a.staff_id)?.display_name ?? '?'}
                                    </span>
                                  </Fragment>
                                ))}
                              </span>
                              {notes && (
                                <span className="font-mono text-xs text-white/40">{notes}</span>
                              )}
                            </button>
                            {shift.status !== 'cancelled' && signups?.[shift.id] !== undefined && (
                              <span
                                className="font-mono text-xs text-white/60"
                                title="Guests booked in Momence for the sessions during this shift"
                              >
                                {formatSignups(signups[shift.id])}
                              </span>
                            )}
                            {shift.is_draft && (
                              <span className="flex gap-1">
                                <button
                                  type="button"
                                  className={buttonClass}
                                  title="Accept this shift"
                                  disabled={busy}
                                  onClick={() =>
                                    void proposalAction({
                                      action: 'accept-item',
                                      kind: 'shift',
                                      id: shift.id,
                                    })
                                  }
                                >
                                  ✓
                                </button>
                                <button
                                  type="button"
                                  className={`${buttonClass} text-[var(--pyre-red)]`}
                                  title="Reject this shift"
                                  disabled={busy}
                                  onClick={() =>
                                    void proposalAction({
                                      action: 'reject-item',
                                      kind: 'shift',
                                      id: shift.id,
                                    })
                                  }
                                >
                                  ✗
                                </button>
                              </span>
                            )}
                          </div>

                          {expanded && (
                            <ShiftDetail
                              shift={shift}
                              data={data as BoardData}
                              staffById={staffById}
                              weekHours={weekHoursByWeek[weekStartOf(shift.shift_date)] ?? {}}
                              busy={busy}
                              run={run}
                              canManage={canManage}
                              canViewSops={canViewSops}
                              editMode={editShiftId === shift.id}
                              onToggleEditMode={() =>
                                setEditShiftId(editShiftId === shift.id ? null : shift.id)
                              }
                              selfId={selfId}
                              requests={requests}
                              hoursChanges={hoursChanges}
                              subs={subs}
                              settings={settings}
                              onEdit={() => openEditShift(shift)}
                              proposalAction={proposalAction}
                              restNotes={restNotes}
                              restCheck={restCheck}
                            />
                          )}

                          {formTarget === `edit:${shift.id}` && (
                            <div className="px-3 pb-3">
                              <ShiftForm
                                form={form}
                                setForm={setForm}
                                onSubmit={submitShiftForm}
                                onCancel={() => setFormTarget(null)}
                                busy={busy}
                                shift={shift}
                                run={run}
                                firstTentative={firstTentative}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {partClosuresOn(data?.scheduleEvents, date).map((closure) => (
                      <ClosureRow
                        key={closure.id}
                        event={closure}
                        // Ahead of the first shift that starts at or after it.
                        order={
                          shifts.filter((s) => s.starts_at.slice(0, 5) < (closure.startsAt ?? ''))
                            .length * 2
                        }
                      />
                    ))}
                  </div>

                  {calendarView && (
                    <OffShiftDuties
                      date={date}
                      occurrences={dayOffShift}
                      assignments={dayDuties}
                      catalog={dutyCatalog}
                      training={dutyTraining}
                      staff={data?.staff ?? []}
                      selfId={selfId}
                      canManage={canManage}
                      canViewSops={canViewSops}
                      busy={busy}
                      onAssign={(dutyKey, staffId) =>
                        void run(() =>
                          api('POST', '/api/admin/duty-assignments', { dutyKey, date, staffId })
                        )
                      }
                      onUnassign={(id) =>
                        void run(
                          () =>
                            api(
                              'DELETE',
                              `/api/admin/duty-assignments?id=${encodeURIComponent(id)}`
                            ),
                          (board) => ({
                            ...board,
                            dutyAssignments: board.dutyAssignments?.filter((d) => d.id !== id),
                          })
                        )
                      }
                      onDone={(id, done) =>
                        void run(
                          () => api('PATCH', '/api/admin/duty-assignments', { id, done }),
                          (board) => ({
                            ...board,
                            dutyAssignments: board.dutyAssignments?.map((d) =>
                              d.id === id
                                ? { ...d, done_at: done ? new Date().toISOString() : null }
                                : d
                            ),
                          })
                        )
                      }
                      onDraft={(id, accept) =>
                        void proposalAction({
                          action: accept ? 'accept-item' : 'reject-item',
                          kind: 'duty',
                          id,
                        })
                      }
                    />
                  )}
                </section>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function ShiftForm({
  form,
  setForm,
  onSubmit,
  onCancel,
  busy,
  shift,
  run,
  firstTentative,
}: {
  form: ShiftFormState;
  setForm: (f: ShiftFormState) => void;
  onSubmit: () => void;
  onCancel: () => void;
  busy: boolean;
  /** Present when editing an existing shift — enables cancel/delete actions. */
  shift?: BoardShift;
  run?: BoardRun;
  /** First tentative date — past it an unconfirmed shift can be confirmed by hand. */
  firstTentative?: string;
}) {
  return (
    <div className="mb-2 space-y-2 rounded border border-white/10 bg-white/5 p-3">
      <div className="flex flex-wrap gap-2">
        {SHIFT_LABEL_SUGGESTIONS.map((label) => (
          <button
            key={label}
            type="button"
            className={pillClass(form.label === label)}
            onClick={() => setForm({ ...form, label })}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <input
          className={inputClass}
          value={form.label}
          onChange={(e) => setForm({ ...form, label: e.target.value })}
          placeholder="Label"
          aria-label="Label"
        />
        <input
          type="time"
          step={1800}
          className={inputClass}
          value={form.startsAt}
          onChange={(e) => setForm({ ...form, startsAt: e.target.value })}
          aria-label="Start time"
        />
        <input
          type="time"
          step={1800}
          className={inputClass}
          value={form.endsAt}
          onChange={(e) => setForm({ ...form, endsAt: e.target.value })}
          aria-label="End time"
        />
        <input
          type="number"
          min={0}
          max={20}
          className={inputClass}
          value={form.staffNeeded}
          onChange={(e) => setForm({ ...form, staffNeeded: e.target.value })}
          aria-label="Staff needed"
        />
      </div>
      {shift?.source === 'momence' && run && (
        <p className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-white/40">
          {shift.staff_needed_manual ? (
            <>
              People needed was set by hand — the staffing rules leave it alone.
              <button
                type="button"
                className="underline hover:text-white"
                disabled={busy}
                onClick={() => {
                  onCancel();
                  void run(() =>
                    api('PATCH', '/api/admin/shifts', { id: shift.id, staffNeededManual: false })
                  );
                }}
              >
                Use the rules again
              </button>
            </>
          ) : (
            'People needed comes from the staffing rules; changing it here keeps your number.'
          )}
        </p>
      )}
      <input
        className={inputClass}
        value={form.notes}
        onChange={(e) => setForm({ ...form, notes: e.target.value })}
        placeholder="Notes"
        aria-label="Notes"
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={buttonClass}
          onClick={onSubmit}
          disabled={busy}
          title={
            shift?.is_draft
              ? 'Saving accepts this AI draft shift onto the live schedule with your changes'
              : undefined
          }
        >
          {shift ? (shift.is_draft ? 'Save & accept' : 'Save') : 'Add shift'}
        </button>
        <button type="button" className={buttonClass} onClick={onCancel} disabled={busy}>
          Close
        </button>
        {shift && run && (
          <>
            <button
              type="button"
              className={buttonClass}
              disabled={busy}
              onClick={() => {
                onCancel();
                const status = shift.status === 'cancelled' ? 'active' : 'cancelled';
                void run(
                  () => api('PATCH', '/api/admin/shifts', { id: shift.id, status }),
                  withShift(shift.id, (s) => ({ ...s, status }))
                );
              }}
            >
              {shift.status === 'cancelled' ? 'Reinstate' : 'Cancel shift'}
            </button>
            {(shift.confirmed_at || (firstTentative && shift.shift_date >= firstTentative)) && (
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                title={
                  shift.confirmed_at
                    ? 'Hand this shift back to the date rule: tentative until its week locks'
                    : 'Mark this shift set in stone now, ahead of its week locking'
                }
                onClick={() => {
                  onCancel();
                  const confirmed = !shift.confirmed_at;
                  void run(
                    () => api('PATCH', '/api/admin/shifts', { id: shift.id, confirmed }),
                    withShift(shift.id, (s) => ({
                      ...s,
                      confirmed_at: confirmed ? new Date().toISOString() : null,
                    }))
                  );
                }}
              >
                {shift.confirmed_at ? 'Mark tentative' : 'Confirm'}
              </button>
            )}
            <button
              type="button"
              className={`${buttonClass} text-[var(--pyre-red)]`}
              disabled={busy}
              onClick={async () => {
                if (
                  !(await confirmAction({
                    title: 'Delete this shift and its assignments?',
                    confirmLabel: 'Delete',
                    danger: true,
                  }))
                )
                  return;
                onCancel();
                void run(
                  () => api('DELETE', `/api/admin/shifts?id=${shift.id}`),
                  withoutShift(shift.id)
                );
              }}
            >
              Delete
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function ShiftDetail({
  shift,
  data,
  staffById,
  weekHours,
  busy,
  run,
  canManage,
  canViewSops,
  editMode,
  onToggleEditMode,
  selfId,
  requests,
  hoursChanges,
  subs,
  settings,
  onEdit,
  proposalAction,
  restNotes,
  restCheck,
}: {
  shift: BoardShift;
  data: BoardData;
  staffById: Map<string, StaffRow>;
  weekHours: Record<string, number>;
  busy: boolean;
  run: BoardRun;
  canManage: boolean;
  /** Whether duty chips link to their SOP, or render as plain labels. */
  canViewSops: boolean;
  /** Managers read the detail like everyone else until they click Edit —
   * only then do the (autosaving) assignment editors and the add-person
   * picker appear. */
  editMode: boolean;
  onToggleEditMode: () => void;
  selfId: string | null;
  /** Pending requests on this shift (own only for non-managers). */
  requests: ShiftRequestRow[];
  /** Pending hours changes on this shift (own only for non-managers). */
  hoursChanges: HoursChangeRequestRow[];
  /** Open sub requests on this shift. */
  subs: SubRequestRow[];
  settings: BoardSettings;
  onEdit: () => void;
  proposalAction: (body: Record<string, unknown>) => Promise<unknown>;
  /** Assignment id → how it breaks the rest rule (evening close, next-day open). */
  restNotes: Map<string, string>;
  /** What putting a person on this shift's hours would break, if anything. */
  restCheck: (staffId: string, date: string, startsAt: string, endsAt: string) => string | null;
}) {
  const dutyCatalog = useDutyCatalog();
  const dutyTraining = useDutyTraining();
  // The hours someone added now gets: the arrive-before / leave-after settings
  // counted from the shift's sessions (the shift window on a manual shift).
  // Same function the server applies, so what's checked here is what lands.
  const defaultWindow = defaultAssignmentWindow(shift, settings);
  const defaultStartMin = timeToMinutes(defaultWindow.startsAt);
  const defaultEndMin = timeToMinutes(defaultWindow.endsAt);
  const assignedIds = new Set(shift.assignments.map((a) => a.staff_id));
  const candidates = data.staff.filter((s) => s.active && !assignedIds.has(s.id));
  // Where each candidate already works this day — another shift earlier or
  // later — so the picker shows who'd be doubling up. Drafts count, marked.
  const sameDayHours = new Map<
    string,
    Array<{ startsAt: string; endsAt: string; draft: boolean }>
  >();
  for (const other of data.shifts) {
    if (other.id === shift.id || other.shift_date !== shift.shift_date) continue;
    if (other.status !== 'active') continue;
    for (const a of other.assignments) {
      const list = sameDayHours.get(a.staff_id) ?? [];
      list.push({ startsAt: a.starts_at, endsAt: a.ends_at, draft: a.is_draft || other.is_draft });
      sameDayHours.set(a.staff_id, list);
    }
  }
  const sameDayNote = (staffId: string): string | null => {
    const hours = sameDayHours.get(staffId);
    if (!hours) return null;
    return [...hours]
      .sort((x, y) => timeToMinutes(x.startsAt) - timeToMinutes(y.startsAt))
      .map((h) => {
        const when = timeToMinutes(h.startsAt) < defaultStartMin ? 'earlier' : 'later';
        const draft = h.draft ? ' (draft)' : '';
        return `${when} ${formatCompactTime(h.startsAt)}–${formatCompactTime(h.endsAt)}${draft}`;
      })
      .join(', ');
  };

  // Employee request composer: Request opens it with the default hours
  // prefilled, and the times are the hours they're offering to work.
  const [requestDraft, setRequestDraft] = useState<{
    startsAt: string;
    endsAt: string;
  } | null>(null);
  // Manager decision composer: the request being approved/denied, with an
  // optional reason that's stored and emailed to the requester.
  const [deciding, setDeciding] = useState<{ id: string; action: 'approve' | 'deny' } | null>(null);
  const [decisionNote, setDecisionNote] = useState('');
  // Hours change composer for the viewer's own assignment: the new arrive and
  // leave times plus an optional note, prefilled from their current hours.
  const [hoursDraft, setHoursDraft] = useState<{
    startsAt: string;
    endsAt: string;
    note: string;
  } | null>(null);
  // Manager decision on an hours change, same shape as `deciding` above.
  const [decidingHours, setDecidingHours] = useState<{
    id: string;
    action: 'approve' | 'deny';
  } | null>(null);
  const [hoursDecisionNote, setHoursDecisionNote] = useState('');

  // The hours a request asked for — entered with it, or (legacy rows) the
  // default hours. Mirrors the approval fallback on the server.
  const requestedWindow = (r: ShiftRequestRow): { startsAt: string; endsAt: string } =>
    r.requested_starts_at && r.requested_ends_at
      ? { startsAt: r.requested_starts_at, endsAt: r.requested_ends_at }
      : defaultWindow;

  // Employee self-service: these actions only make sense on live, upcoming
  // shifts, and requesting sits behind its admin toggle.
  const upcoming = shift.status === 'active' && !shift.is_draft && shift.shift_date >= todayLocal();
  const selfRequest = selfId ? (requests.find((r) => r.staff_id === selfId) ?? null) : null;
  const canRequest =
    !canManage && settings.shiftRequestsEnabled && upcoming && !!selfId && !assignedIds.has(selfId);

  // Changing your own hours works on recent past shifts too — staying late is
  // usually only known once it's happened. Asks older than the Requests
  // view's lookback would never surface for a manager, so they're not offered.
  const canChangeHours =
    !canManage &&
    settings.hoursChangesEnabled &&
    shift.status === 'active' &&
    !shift.is_draft &&
    shift.shift_date >= addDays(todayLocal(), -HOURS_CHANGE_LOOKBACK_DAYS);

  // Add-to-calendar only means something for a shift you're actually on, and
  // only while it's still ahead of you.
  const canAddToCalendar = !!selfId && upcoming && assignedIds.has(selfId);

  // The first open sub request someone else made — what "Take this shift"
  // claims. (In practice there's at most one per shift.)
  const takeableSub =
    selfId && upcoming && !assignedIds.has(selfId)
      ? (subs.find((s) => s.requester_staff_id !== selfId) ?? null)
      : null;

  // Sub request composer: an optional reason (logged on their time off, seen
  // by managers only) and an emergency flag (seen by everyone asked to cover).
  const [subDraft, setSubDraft] = useState<{
    reason: string;
    emergency: boolean;
  } | null>(null);

  const requestSub = () => {
    const draft = subDraft;
    if (!draft) return;
    setSubDraft(null);
    const reason = draft.reason.trim();
    void run(() =>
      api('POST', '/api/admin/shift-sub', {
        shiftId: shift.id,
        ...(reason ? { reason } : {}),
        ...(draft.emergency ? { emergency: true } : {}),
      })
    );
  };

  const cancelSub = async (sub: SubRequestRow) => {
    if (
      !(await confirmAction({
        title: 'Cancel this sub request?',
        body: 'The time off it logged is removed and the shift stays as-is.',
        confirmLabel: 'Cancel request',
        danger: true,
      }))
    ) {
      return;
    }
    void run(
      () => api('DELETE', `/api/admin/shift-sub?id=${sub.id}`),
      (board) => ({ ...board, subRequests: board.subRequests?.filter((r) => r.id !== sub.id) })
    );
  };

  const takeSub = async (sub: SubRequestRow) => {
    if (
      !(await confirmAction({
        title: `Take this shift (${formatCompactTime(sub.starts_at)}–${formatCompactTime(sub.ends_at)})?`,
        body: `You replace ${
          staffById.get(sub.requester_staff_id)?.display_name ?? 'the requester'
        } right away.`,
        confirmLabel: 'Take shift',
      }))
    ) {
      return;
    }
    void run(() => api('PATCH', '/api/admin/shift-sub', { id: sub.id, action: 'claim' }));
  };

  // Swap offers: the second way to answer a sub request. The server works
  // out which of the viewer's shifts could be offered against each open sub
  // (data.swapCandidates); with none, the button simply isn't there.
  const offersOn = (subId: string): SubSwapOfferRow[] =>
    (data.swapOffers ?? []).filter((o) => o.sub_request_id === subId);
  const myOfferOnTakeable =
    takeableSub && selfId
      ? (offersOn(takeableSub.id).find((o) => o.offerer_staff_id === selfId) ?? null)
      : null;
  const swapCandidates = takeableSub ? (data.swapCandidates?.[takeableSub.id] ?? []) : [];
  const describeOffered = (offer: SubSwapOfferRow): string => {
    const offered =
      data.shifts.find((s) => s.id === offer.offered_shift_id) ??
      data.swapOfferShifts?.find((s) => s.id === offer.offered_shift_id) ??
      null;
    const window = `${formatCompactTime(offer.starts_at)}–${formatCompactTime(offer.ends_at)}`;
    return offered
      ? `${formatShortDay(offered.shift_date)} · ${offered.label} · ${window}`
      : window;
  };
  const describeCandidate = (c: SwapCandidate): string =>
    `${formatShortDay(c.shift_date)} · ${c.label} · ${formatCompactTime(c.starts_at)}–${formatCompactTime(c.ends_at)}`;

  const [swapDraft, setSwapDraft] = useState<{ shiftId: string | null; note: string } | null>(null);

  const offerSwap = () => {
    const draft = swapDraft;
    if (!draft?.shiftId || !takeableSub) return;
    setSwapDraft(null);
    const note = draft.note.trim();
    void run(() =>
      api('POST', '/api/admin/shift-swap', {
        subId: takeableSub.id,
        shiftId: draft.shiftId,
        ...(note ? { note } : {}),
      })
    );
  };

  const withdrawSwap = (offer: SubSwapOfferRow) =>
    void run(
      () => api('PATCH', '/api/admin/shift-swap', { id: offer.id, action: 'withdraw' }),
      (board) => ({ ...board, swapOffers: board.swapOffers?.filter((o) => o.id !== offer.id) })
    );

  const decideSwap = async (offer: SubSwapOfferRow, action: 'accept' | 'decline') => {
    const offererName = staffById.get(offer.offerer_staff_id)?.display_name ?? 'They';
    if (action === 'accept') {
      const sub = subs.find((s) => s.id === offer.sub_request_id);
      if (
        !(await confirmAction({
          title: `Swap shifts with ${offererName}?`,
          body: `${offererName} takes your ${shift.label} shift${
            sub ? ` (${formatCompactTime(sub.starts_at)}–${formatCompactTime(sub.ends_at)})` : ''
          } and you take their ${describeOffered(offer)}. Both change right away.`,
          confirmLabel: 'Swap shifts',
        }))
      ) {
        return;
      }
      void run(() => api('PATCH', '/api/admin/shift-swap', { id: offer.id, action }));
      return;
    }
    void run(
      () => api('PATCH', '/api/admin/shift-swap', { id: offer.id, action }),
      (board) => ({ ...board, swapOffers: board.swapOffers?.filter((o) => o.id !== offer.id) })
    );
  };

  return (
    <div className="space-y-3 border-t border-white/10 px-3 py-3">
      {shift.assignments.length > 0 && (
        <ul className="space-y-1.5">
          {selfFirst(shift.assignments, selfId).map((a) => {
            const person = staffById.get(a.staff_id);
            const isSelf = a.staff_id === selfId;
            const personSub = subs.find((s) => s.requester_staff_id === a.staff_id) ?? null;
            const hoursChange = hoursChanges.find((c) => c.assignment_id === a.id) ?? null;
            const decidingThisHours =
              hoursChange && decidingHours?.id === hoursChange.id ? decidingHours : null;
            const availability = availabilityFor(
              data.timeOff,
              a.staff_id,
              shift.shift_date,
              timeToMinutes(a.starts_at),
              timeToMinutes(a.ends_at)
            );
            const editing = canManage && editMode;
            return (
              <li
                key={a.id}
                className={`rounded px-2 py-1.5 ${isSelf ? 'bg-[var(--pyre-gold)]/10' : 'bg-white/5'}`}
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span
                    className={`inline-flex items-center gap-2 ${isSelf ? selfNameClass : 'font-medium'}`}
                  >
                    <StaffAvatar email={person?.email} name={person?.display_name} size="md" />
                    {person?.display_name ?? '?'}
                  </span>
                  <span className="font-mono text-xs text-white/60">
                    {formatCompactTime(a.starts_at)}–{formatCompactTime(a.ends_at)} ·{' '}
                    {assignmentHours(a.starts_at, a.ends_at)}h
                  </span>
                  {a.is_draft && (
                    <span className="rounded bg-[var(--pyre-blue)]/25 px-1.5 py-0.5 font-mono text-[10px] text-[var(--pyre-creme)]">
                      ✦ AI draft
                    </span>
                  )}
                  {availability.status !== 'free' && (
                    <span className="font-mono text-xs text-[var(--pyre-red)]">
                      ⚠ time off:{' '}
                      {availability.conflicts.map((c) => c.note || 'unavailable').join('; ')}
                    </span>
                  )}
                  {restNotes.has(a.id) && (
                    <span className="font-mono text-xs text-[var(--pyre-gold)]">
                      ⚠ {restNotes.get(a.id)}
                    </span>
                  )}
                  {personSub && (
                    <span className="rounded bg-[var(--pyre-gold)]/20 px-1.5 py-0.5 font-mono text-[10px] text-[var(--pyre-gold)]">
                      sub requested
                      {personSub.notified_count > 0 && ` · ${personSub.notified_count} asked`}
                    </span>
                  )}
                  {personSub && <EmergencyChip emergency={personSub.is_emergency} />}
                  {personSub && (isSelf || canManage) && offersOn(personSub.id).length > 0 && (
                    <span className="rounded bg-[var(--pyre-sage)]/20 px-1.5 py-0.5 font-mono text-[10px] text-[var(--pyre-sage)]">
                      {offersOn(personSub.id).length} swap offer
                      {offersOn(personSub.id).length === 1 ? '' : 's'}
                    </span>
                  )}
                  {hoursChange && (
                    <span
                      className="rounded bg-[var(--pyre-blue)]/25 px-1.5 py-0.5 font-mono text-[10px] text-[var(--pyre-creme)]"
                      title={
                        hoursChange.note
                          ? `Asked for new hours: ${hoursChange.note}`
                          : 'Asked for new hours — waiting for a manager to approve'
                      }
                    >
                      asked for {formatCompactTime(hoursChange.requested_starts_at)}–
                      {formatCompactTime(hoursChange.requested_ends_at)} ·{' '}
                      {assignmentHours(
                        hoursChange.requested_starts_at,
                        hoursChange.requested_ends_at
                      )}
                      h{isSelf && ' · waiting for approval'}
                    </span>
                  )}
                  {a.notes && <span className="font-mono text-xs text-white/40">{a.notes}</span>}
                  <span className="ml-auto flex items-center gap-2">
                    {isSelf && !a.is_draft && canChangeHours && !hoursChange && (
                      <button
                        type="button"
                        className="font-mono text-xs text-[var(--pyre-sage)] underline disabled:opacity-40"
                        title="Ask to change when you arrive or leave — a manager approves before the schedule changes"
                        disabled={busy}
                        onClick={() =>
                          setHoursDraft(
                            hoursDraft
                              ? null
                              : { startsAt: hhmm(a.starts_at), endsAt: hhmm(a.ends_at), note: '' }
                          )
                        }
                      >
                        change my hours
                      </button>
                    )}
                    {hoursChange && isSelf && !canManage && (
                      <button
                        type="button"
                        className="font-mono text-xs text-white/50 underline hover:text-white disabled:opacity-40"
                        title="Withdraw your hours change request"
                        disabled={busy}
                        onClick={() =>
                          void run(
                            () =>
                              api(
                                'DELETE',
                                `/api/admin/hours-change-requests?id=${hoursChange.id}`
                              ),
                            (board) => ({
                              ...board,
                              hoursChangeRequests: board.hoursChangeRequests?.filter(
                                (r) => r.id !== hoursChange.id
                              ),
                            })
                          )
                        }
                      >
                        withdraw
                      </button>
                    )}
                    {hoursChange && canManage && (
                      <>
                        <button
                          type="button"
                          className="font-mono text-xs text-[var(--pyre-sage)] underline disabled:opacity-40"
                          title="Approve — changes their hours on the schedule to the ones they asked for"
                          disabled={busy}
                          onClick={() => {
                            setHoursDecisionNote('');
                            setDecidingHours(
                              decidingThisHours?.action === 'approve'
                                ? null
                                : { id: hoursChange.id, action: 'approve' }
                            );
                          }}
                        >
                          approve hours
                        </button>
                        <button
                          type="button"
                          className="font-mono text-xs text-[var(--pyre-red)] underline disabled:opacity-40"
                          title="Deny — their hours stay as scheduled"
                          disabled={busy}
                          onClick={() => {
                            setHoursDecisionNote('');
                            setDecidingHours(
                              decidingThisHours?.action === 'deny'
                                ? null
                                : { id: hoursChange.id, action: 'deny' }
                            );
                          }}
                        >
                          deny
                        </button>
                      </>
                    )}
                    {isSelf &&
                      !a.is_draft &&
                      upcoming &&
                      settings.subRequestsEnabled &&
                      !personSub && (
                        <button
                          type="button"
                          className="font-mono text-xs text-[var(--pyre-gold)] underline disabled:opacity-40"
                          title="Ask for a sub — logs the date as time off, emails the admins, and emails everyone available a link to take the shift"
                          disabled={busy}
                          onClick={() =>
                            setSubDraft(subDraft ? null : { reason: '', emergency: false })
                          }
                        >
                          request a sub
                        </button>
                      )}
                    {(isSelf || canManage) && personSub && (
                      <button
                        type="button"
                        className="font-mono text-xs text-white/50 underline hover:text-white disabled:opacity-40"
                        title="Cancel the sub request and remove the time off it logged"
                        disabled={busy}
                        onClick={() => cancelSub(personSub)}
                      >
                        cancel sub
                      </button>
                    )}
                    {canManage && a.is_draft && (
                      <>
                        <button
                          type="button"
                          className="font-mono text-xs text-[var(--pyre-sage)] underline"
                          title="Accept this assignment"
                          disabled={busy}
                          onClick={() =>
                            void proposalAction({
                              action: 'accept-item',
                              kind: 'assignment',
                              id: a.id,
                            })
                          }
                        >
                          accept
                        </button>
                        <button
                          type="button"
                          className="font-mono text-xs text-[var(--pyre-red)] underline"
                          title="Reject this assignment"
                          disabled={busy}
                          onClick={() =>
                            void proposalAction({
                              action: 'reject-item',
                              kind: 'assignment',
                              id: a.id,
                            })
                          }
                        >
                          reject
                        </button>
                      </>
                    )}
                    {editing && (
                      <button
                        type="button"
                        className="font-mono text-xs text-white/50 underline hover:text-[var(--pyre-red)]"
                        disabled={busy}
                        onClick={() =>
                          void run(
                            () => api('DELETE', `/api/admin/shift-assignments?id=${a.id}`),
                            withoutAssignment(a.id)
                          )
                        }
                      >
                        remove
                      </button>
                    )}
                  </span>
                </div>
                {personSub && (isSelf || canManage) && offersOn(personSub.id).length > 0 && (
                  <ul className="mt-1.5 space-y-1">
                    {offersOn(personSub.id).map((offer) => (
                      <li
                        key={offer.id}
                        className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded bg-[var(--pyre-sage)]/10 px-2 py-1.5"
                      >
                        <span className="font-medium">
                          {staffById.get(offer.offerer_staff_id)?.display_name ?? '?'}
                        </span>
                        <span className="font-mono text-xs text-[var(--pyre-sage)]">
                          offers to swap: they take this shift,{' '}
                          {isSelf ? 'you' : (person?.display_name ?? 'the requester')} take
                          {isSelf ? '' : 's'} {describeOffered(offer)}
                        </span>
                        {offer.note && (
                          <span className="font-mono text-xs text-white/60">{offer.note}</span>
                        )}
                        <span className="ml-auto flex items-center gap-2">
                          {isSelf && (
                            <button
                              type="button"
                              className="font-mono text-xs text-[var(--pyre-sage)] underline disabled:opacity-40"
                              title="Accept — both shifts change right away and your sub request closes"
                              disabled={busy}
                              onClick={() => decideSwap(offer, 'accept')}
                            >
                              accept swap
                            </button>
                          )}
                          <button
                            type="button"
                            className="font-mono text-xs text-white/50 underline hover:text-white disabled:opacity-40"
                            title="Decline — the sub request stays open"
                            disabled={busy}
                            onClick={() => decideSwap(offer, 'decline')}
                          >
                            decline
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {isSelf && !personSub && subDraft && (
                  <div className="mt-1.5 space-y-2 rounded bg-white/5 px-2 py-2">
                    <p className="font-mono text-xs text-white/50">
                      Your hours are logged as time off, the admins are emailed, and everyone
                      available that day gets a link to take the shift. You stay on it until someone
                      does.
                    </p>
                    <EmergencyToggle
                      checked={subDraft.emergency}
                      onChange={(emergency) => setSubDraft({ ...subDraft, emergency })}
                      disabled={busy}
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        className={`${inputClass} flex-1 min-w-48`}
                        maxLength={500}
                        placeholder="Reason (optional) — only managers see this"
                        value={subDraft.reason}
                        onChange={(e) => setSubDraft({ ...subDraft, reason: e.target.value })}
                        aria-label="Reason for the sub request"
                      />
                      <button
                        type="button"
                        className={`${buttonClass} border-[var(--pyre-gold)]/50 text-[var(--pyre-gold)]`}
                        disabled={busy}
                        onClick={requestSub}
                      >
                        Request sub
                      </button>
                      <button
                        type="button"
                        className={buttonClass}
                        onClick={() => setSubDraft(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                {isSelf && !hoursChange && hoursDraft && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded bg-white/5 px-2 py-1.5">
                    <span className="font-mono text-xs text-white/50">Arrive</span>
                    <input
                      type="time"
                      step={900}
                      className={`${inputClass} w-auto`}
                      value={hoursDraft.startsAt}
                      onChange={(e) => setHoursDraft({ ...hoursDraft, startsAt: e.target.value })}
                      aria-label="New arrive time"
                    />
                    <span className="font-mono text-xs text-white/50">Leave</span>
                    <input
                      type="time"
                      step={900}
                      className={`${inputClass} w-auto`}
                      value={hoursDraft.endsAt}
                      onChange={(e) => setHoursDraft({ ...hoursDraft, endsAt: e.target.value })}
                      aria-label="New leave time"
                    />
                    <input
                      className={`${inputClass} flex-1 min-w-48`}
                      maxLength={500}
                      placeholder="Why (optional) — e.g. stayed to finish laundry"
                      value={hoursDraft.note}
                      onChange={(e) => setHoursDraft({ ...hoursDraft, note: e.target.value })}
                      aria-label="Reason for the change"
                    />
                    <button
                      type="button"
                      className={`${buttonClass} border-[var(--pyre-sage)]/50 text-[var(--pyre-sage)]`}
                      disabled={
                        busy ||
                        !hoursDraft.startsAt ||
                        !hoursDraft.endsAt ||
                        hoursDraft.endsAt <= hoursDraft.startsAt ||
                        (hoursDraft.startsAt === hhmm(a.starts_at) &&
                          hoursDraft.endsAt === hhmm(a.ends_at))
                      }
                      onClick={() => {
                        const draft = hoursDraft;
                        setHoursDraft(null);
                        void run(() =>
                          api('POST', '/api/admin/hours-change-requests', {
                            assignmentId: a.id,
                            startsAt: draft.startsAt,
                            endsAt: draft.endsAt,
                            ...(draft.note.trim() ? { note: draft.note.trim() } : {}),
                          })
                        );
                      }}
                    >
                      Send for approval
                    </button>
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={() => setHoursDraft(null)}
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {hoursChange && canManage && (
                  <p className="mt-1 font-mono text-xs text-white/50">
                    Asked to change {formatCompactTime(hoursChange.from_starts_at)}–
                    {formatCompactTime(hoursChange.from_ends_at)} to{' '}
                    {formatCompactTime(hoursChange.requested_starts_at)}–
                    {formatCompactTime(hoursChange.requested_ends_at)} on{' '}
                    {new Date(hoursChange.created_at).toLocaleDateString()}
                    {hoursChange.note ? ` — ${hoursChange.note}` : ''}
                  </p>
                )}
                {hoursChange && decidingThisHours && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <input
                      className={`${inputClass} flex-1 min-w-48`}
                      maxLength={500}
                      placeholder="Reason (optional) — included in the email to them"
                      value={hoursDecisionNote}
                      onChange={(e) => setHoursDecisionNote(e.target.value)}
                      aria-label="Decision reason"
                    />
                    <button
                      type="button"
                      className={`${buttonClass} ${
                        decidingThisHours.action === 'approve'
                          ? 'border-[var(--pyre-sage)]/60 text-[var(--pyre-sage)]'
                          : 'text-[var(--pyre-red)]'
                      }`}
                      disabled={busy}
                      onClick={() => {
                        const note = hoursDecisionNote.trim();
                        setDecidingHours(null);
                        setHoursDecisionNote('');
                        void run(() =>
                          api('PATCH', '/api/admin/hours-change-requests', {
                            id: hoursChange.id,
                            action: decidingThisHours.action,
                            ...(note ? { note } : {}),
                          })
                        );
                      }}
                    >
                      {decidingThisHours.action === 'approve' ? 'Confirm approve' : 'Confirm deny'}
                    </button>
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={() => setDecidingHours(null)}
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {a.duties.length > 0 && (
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {normalizeDuties(dutyCatalog, a.duties).map((duty) => {
                      const sopSlug = dutyDef(dutyCatalog, duty)?.sopSlug;
                      return canViewSops && sopSlug ? (
                        <a
                          key={duty}
                          className={`${dutyChipClass} underline decoration-[var(--pyre-sage)]/40 hover:bg-[var(--pyre-sage)]/20 hover:text-[var(--pyre-creme)]`}
                          href={`/admin/sops/${sopSlug}`}
                          title={dutyTitle(dutyCatalog, duty)}
                        >
                          {dutyLabel(dutyCatalog, duty)}
                        </a>
                      ) : (
                        <span
                          key={duty}
                          className={dutyChipClass}
                          title={dutyTitle(dutyCatalog, duty)}
                        >
                          {dutyLabel(dutyCatalog, duty)}
                        </span>
                      );
                    })}
                    {mismatchedDutyPairs(dutyCatalog, a.duties).length > 0 && (
                      <span
                        className="font-mono text-[10px] text-[var(--pyre-gold)]"
                        title="Whoever takes A at set-up should take A at break down — the person who set a side up is the one who knows its state at close"
                      >
                        ⚠ letters split across phases
                      </span>
                    )}
                    {offDayDuties(dutyCatalog, a.duties, shift.shift_date).length > 0 && (
                      <span
                        className="font-mono text-[10px] text-[var(--pyre-gold)]"
                        title="The duty list says this isn't done on this day of the week"
                      >
                        ⚠{' '}
                        {offDayDuties(dutyCatalog, a.duties, shift.shift_date)
                          .map((key) => dutyLabel(dutyCatalog, key))
                          .join(', ')}{' '}
                        not done {DOW_LABELS[dayOfWeek(shift.shift_date)]}
                      </span>
                    )}
                    {a.duties.some((key) => dutyDef(dutyCatalog, key)?.phase === 'off_shift') && (
                      <span
                        className="font-mono text-[10px] text-[var(--pyre-gold)]"
                        title="This duty moved off-shift — it's handed out by the day now, in the off-shift row under the day. Take it off this shift."
                      >
                        ⚠{' '}
                        {formatDutyList(
                          dutyCatalog,
                          a.duties.filter((key) => dutyDef(dutyCatalog, key)?.phase === 'off_shift')
                        )}{' '}
                        is off-shift now
                      </span>
                    )}
                    {untrainedDuties(dutyCatalog, dutyTraining, a.staff_id, a.duties).length >
                      0 && (
                      <span
                        className="font-mono text-[10px] text-[var(--pyre-gold)]"
                        title="These duties require training this person isn't marked as having — they were given them before, so they stay until someone takes them off"
                      >
                        ⚠ not trained on{' '}
                        {formatDutyList(
                          dutyCatalog,
                          untrainedDuties(dutyCatalog, dutyTraining, a.staff_id, a.duties)
                        )}
                      </span>
                    )}
                  </div>
                )}
                {editing && (
                  <AssignmentEditor
                    assignment={a}
                    date={shift.shift_date}
                    onSave={(fields) =>
                      run(
                        () => api('PATCH', '/api/admin/shift-assignments', { id: a.id, ...fields }),
                        withAssignment(a.id, (row) => ({
                          ...row,
                          starts_at: toTime(fields.startsAt),
                          ends_at: toTime(fields.endsAt),
                          duties: fields.duties,
                        }))
                      )
                    }
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}

      {canManage && requests.length > 0 && (
        <div>
          <p className="mb-1.5 font-mono text-xs uppercase tracking-wide text-white/40">
            Shift requests
          </p>
          <ul className="space-y-1.5">
            {requests.map((r) => {
              // Availability against the hours they actually asked for, not
              // the whole shift — a partial offer may dodge their time off.
              const window = requestedWindow(r);
              const availability = availabilityFor(
                data.timeOff,
                r.staff_id,
                shift.shift_date,
                timeToMinutes(window.startsAt),
                timeToMinutes(window.endsAt)
              );
              const badge = availabilityBadge(availability);
              const decidingThis = deciding?.id === r.id ? deciding : null;
              return (
                <li key={r.id} className="rounded bg-[var(--pyre-blue)]/10 px-2 py-1.5">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-medium">
                      {staffById.get(r.staff_id)?.display_name ?? '?'}
                    </span>
                    <span
                      className="font-mono text-xs text-[var(--pyre-creme)]"
                      title="The hours they asked to work — approving assigns exactly these"
                    >
                      {formatCompactTime(window.startsAt)}–{formatCompactTime(window.endsAt)} ·{' '}
                      {assignmentHours(window.startsAt, window.endsAt)}h
                    </span>
                    <span className="font-mono text-xs text-white/50">
                      asked {new Date(r.created_at).toLocaleDateString()}
                    </span>
                    <span className={`font-mono text-xs ${badge.className}`}>{badge.label}</span>
                    {r.note && <span className="font-mono text-xs text-white/40">{r.note}</span>}
                    <span className="ml-auto flex items-center gap-2">
                      <button
                        type="button"
                        className="font-mono text-xs text-[var(--pyre-sage)] underline disabled:opacity-40"
                        title="Approve — puts them on the shift for the hours they asked"
                        disabled={busy}
                        onClick={() => {
                          setDecisionNote('');
                          setDeciding(
                            decidingThis?.action === 'approve'
                              ? null
                              : { id: r.id, action: 'approve' }
                          );
                        }}
                      >
                        approve
                      </button>
                      <button
                        type="button"
                        className="font-mono text-xs text-[var(--pyre-red)] underline disabled:opacity-40"
                        disabled={busy}
                        onClick={() => {
                          setDecisionNote('');
                          setDeciding(
                            decidingThis?.action === 'deny' ? null : { id: r.id, action: 'deny' }
                          );
                        }}
                      >
                        deny
                      </button>
                    </span>
                  </div>
                  {decidingThis && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <input
                        className={`${inputClass} flex-1 min-w-48`}
                        maxLength={500}
                        placeholder="Reason (optional) — included in the email to them"
                        value={decisionNote}
                        onChange={(e) => setDecisionNote(e.target.value)}
                        aria-label="Decision reason"
                      />
                      <button
                        type="button"
                        className={`${buttonClass} ${
                          decidingThis.action === 'approve'
                            ? 'border-[var(--pyre-sage)]/60 text-[var(--pyre-sage)]'
                            : 'text-[var(--pyre-red)]'
                        }`}
                        disabled={busy}
                        onClick={() => {
                          const note = decisionNote.trim();
                          setDeciding(null);
                          setDecisionNote('');
                          void run(() =>
                            api('PATCH', '/api/admin/shift-requests', {
                              id: r.id,
                              action: decidingThis.action,
                              ...(note ? { note } : {}),
                            })
                          );
                        }}
                      >
                        {decidingThis.action === 'approve' ? 'Confirm approve' : 'Confirm deny'}
                      </button>
                      <button
                        type="button"
                        className={buttonClass}
                        onClick={() => setDeciding(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {canManage && subs.length > 0 && (
        <div>
          <p className="mb-1.5 font-mono text-xs uppercase tracking-wide text-white/40">
            Sub requests
          </p>
          <ul className="space-y-1.5">
            {subs.map((sub) => (
              <li
                key={sub.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded bg-[var(--pyre-gold)]/10 px-2 py-1.5"
              >
                <span className="font-medium">
                  {staffById.get(sub.requester_staff_id)?.display_name ?? '?'}
                </span>
                <span className="font-mono text-xs text-[var(--pyre-gold)]">
                  needs a sub for {formatCompactTime(sub.starts_at)}–
                  {formatCompactTime(sub.ends_at)}
                </span>
                <EmergencyChip emergency={sub.is_emergency} />
                {sub.reason && (
                  <span className="font-mono text-xs text-white/60">{sub.reason}</span>
                )}
                <span className="font-mono text-xs text-white/50">
                  asked {new Date(sub.created_at).toLocaleDateString()}
                  {sub.notified_count > 0 && ` · ${sub.notified_count} people emailed`}
                </span>
                <span className="ml-auto">
                  <button
                    type="button"
                    className="font-mono text-xs text-white/50 underline hover:text-white disabled:opacity-40"
                    title="Cancel the sub request and remove the time off it logged"
                    disabled={busy}
                    onClick={() => cancelSub(sub)}
                  >
                    cancel sub
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {takeableSub && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 rounded bg-[var(--pyre-gold)]/10 px-2 py-1.5">
            <span className="font-mono text-xs text-[var(--pyre-gold)]">
              {staffById.get(takeableSub.requester_staff_id)?.display_name ?? 'Someone'} needs a sub
              for {formatCompactTime(takeableSub.starts_at)}–
              {formatCompactTime(takeableSub.ends_at)} — first come, first served.
            </span>
            <EmergencyChip emergency={takeableSub.is_emergency} />
            <button
              type="button"
              className={`${buttonClass} border-[var(--pyre-gold)]/50 text-[var(--pyre-gold)]`}
              disabled={busy}
              onClick={() => takeSub(takeableSub)}
            >
              Take this shift
            </button>
            {myOfferOnTakeable ? (
              <>
                <span className="font-mono text-xs text-[var(--pyre-sage)]">
                  You offered {describeOffered(myOfferOnTakeable)} — waiting on{' '}
                  {staffById.get(takeableSub.requester_staff_id)?.display_name ?? 'them'}.
                </span>
                <button
                  type="button"
                  className="font-mono text-xs text-white/50 underline hover:text-white disabled:opacity-40"
                  title="Withdraw your swap offer"
                  disabled={busy}
                  onClick={() => withdrawSwap(myOfferOnTakeable)}
                >
                  withdraw
                </button>
              </>
            ) : (
              swapCandidates.length > 0 && (
                <button
                  type="button"
                  className={`${buttonClass} border-[var(--pyre-sage)]/50 text-[var(--pyre-sage)]`}
                  title="Offer one of your shifts in exchange — they choose whether to accept"
                  disabled={busy}
                  onClick={() =>
                    setSwapDraft(
                      swapDraft ? null : { shiftId: swapCandidates[0]?.shiftId ?? null, note: '' }
                    )
                  }
                >
                  Offer a swap
                </button>
              )
            )}
          </div>
          {!myOfferOnTakeable && swapDraft && swapCandidates.length > 0 && (
            <div className="space-y-2 rounded bg-white/5 px-2 py-2">
              <p className="font-mono text-xs text-white/50">
                You take this shift, and{' '}
                {staffById.get(takeableSub.requester_staff_id)?.display_name ?? 'they'} take the one
                you pick. Nothing changes until they accept.
              </p>
              <ul className="space-y-1">
                {swapCandidates.map((c) => (
                  <li key={c.shiftId}>
                    <label className="flex cursor-pointer items-center gap-2 font-mono text-xs text-white/80">
                      <input
                        type="radio"
                        name={`swap-${takeableSub.id}`}
                        checked={swapDraft.shiftId === c.shiftId}
                        onChange={() => setSwapDraft({ ...swapDraft, shiftId: c.shiftId })}
                      />
                      {describeCandidate(c)}
                    </label>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  className={`${inputClass} flex-1 min-w-48`}
                  maxLength={500}
                  placeholder="Note (optional)"
                  value={swapDraft.note}
                  onChange={(e) => setSwapDraft({ ...swapDraft, note: e.target.value })}
                  aria-label="Note to go with the swap offer"
                />
                <button
                  type="button"
                  className={`${buttonClass} border-[var(--pyre-sage)]/50 text-[var(--pyre-sage)]`}
                  disabled={busy || !swapDraft.shiftId}
                  onClick={offerSwap}
                >
                  Send offer
                </button>
                <button type="button" className={buttonClass} onClick={() => setSwapDraft(null)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {canAddToCalendar && <AddToCalendar shiftId={shift.id} />}

      {canRequest && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            {selfRequest ? (
              <>
                <span className="font-mono text-xs text-[var(--pyre-creme)]">
                  Requested {formatCompactTime(requestedWindow(selfRequest).startsAt)}–
                  {formatCompactTime(requestedWindow(selfRequest).endsAt)} — waiting for a manager
                  to approve.
                </span>
                <button
                  type="button"
                  className={buttonClass}
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => api('DELETE', `/api/admin/shift-requests?id=${selfRequest.id}`),
                      (board) => ({
                        ...board,
                        shiftRequests: board.shiftRequests?.filter((r) => r.id !== selfRequest.id),
                      })
                    )
                  }
                >
                  Withdraw request
                </button>
              </>
            ) : (
              <>
                <span className="font-mono text-xs text-white/50">Request this shift:</span>
                <button
                  type="button"
                  className={`${buttonClass} border-[var(--pyre-sage)]/50 text-[var(--pyre-sage)]`}
                  title="Ask to work this shift — choose your hours next"
                  disabled={busy}
                  onClick={() => setRequestDraft(requestDraft ? null : { ...defaultWindow })}
                >
                  Request
                </button>
              </>
            )}
          </div>
          {!selfRequest && requestDraft && (
            <div className="flex flex-wrap items-center gap-2 rounded bg-white/5 px-2 py-1.5">
              <span className="font-mono text-xs text-white/50">Hours you want to work:</span>
              <input
                type="time"
                step={1800}
                className={`${inputClass} w-auto`}
                value={requestDraft.startsAt}
                onChange={(e) => setRequestDraft({ ...requestDraft, startsAt: e.target.value })}
                aria-label="Requested start"
              />
              <input
                type="time"
                step={1800}
                className={`${inputClass} w-auto`}
                value={requestDraft.endsAt}
                onChange={(e) => setRequestDraft({ ...requestDraft, endsAt: e.target.value })}
                aria-label="Requested end"
              />
              <button
                type="button"
                className={`${buttonClass} border-[var(--pyre-sage)]/50 text-[var(--pyre-sage)]`}
                disabled={busy || requestDraft.endsAt <= requestDraft.startsAt}
                onClick={() => {
                  const draft = requestDraft;
                  setRequestDraft(null);
                  void run(() =>
                    api('POST', '/api/admin/shift-requests', {
                      shiftId: shift.id,
                      startsAt: draft.startsAt,
                      endsAt: draft.endsAt,
                    })
                  );
                }}
              >
                Send request
              </button>
              <button type="button" className={buttonClass} onClick={() => setRequestDraft(null)}>
                Cancel
              </button>
            </div>
          )}
        </div>
      )}

      {canManage && editMode && shift.status === 'active' && !shift.is_draft && (
        <OnCallPicker shift={shift} staff={data.staff} busy={busy} run={run} />
      )}

      {canManage && editMode && candidates.length > 0 && shift.status === 'active' && (
        <div>
          <p className="mb-1.5 font-mono text-xs uppercase tracking-wide text-white/40">
            Add person{' '}
            <span className="normal-case tracking-normal text-white/30">
              · on {formatCompactTime(defaultWindow.startsAt)}–
              {formatCompactTime(defaultWindow.endsAt)}
            </span>
          </p>
          <div className="flex flex-wrap gap-2">
            {candidates.map((s) => {
              const availability = availabilityFor(
                data.timeOff,
                s.id,
                shift.shift_date,
                defaultStartMin,
                defaultEndMin
              );
              const badge = availabilityBadge(availability);
              const restNote = restCheck(
                s.id,
                shift.shift_date,
                defaultWindow.startsAt,
                defaultWindow.endsAt
              );
              const conflictNote = availability.conflicts
                .map((c) => {
                  const when = c.wholeDay
                    ? 'all day'
                    : `${formatCompactTime(minutesToTime(c.startMin))}–${formatCompactTime(minutesToTime(c.endMin))}`;
                  return c.note ? `${when}: ${c.note}` : when;
                })
                .join('; ');
              const workingNote = sameDayNote(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  disabled={busy}
                  className={`rounded border px-3 py-1.5 text-left text-sm hover:border-white/30 disabled:opacity-40 ${
                    workingNote
                      ? 'border-[var(--pyre-blue)]/50 bg-[var(--pyre-blue)]/15'
                      : 'border-white/10 bg-white/5'
                  }`}
                  title={
                    [
                      ...(availability.status === 'free'
                        ? []
                        : availability.conflicts.map((c) => c.note || 'unavailable')),
                      ...(restNote ? [restNote] : []),
                      ...(workingNote ? [`Already working today: ${workingNote}`] : []),
                    ].join('; ') || undefined
                  }
                  onClick={() =>
                    void run(
                      () =>
                        api('POST', '/api/admin/shift-assignments', {
                          shiftId: shift.id,
                          staffId: s.id,
                        }),
                      // The hours the server gives (arrive-before / leave-after
                      // the sessions) land with the reload; until then the
                      // person holds the shift's window.
                      withShift(shift.id, (sh) => ({
                        ...sh,
                        assignments: [
                          ...sh.assignments,
                          {
                            id: tempId(),
                            shift_id: sh.id,
                            staff_id: s.id,
                            starts_at: sh.starts_at,
                            ends_at: sh.ends_at,
                            duties: [],
                            notes: null,
                            proposal_id: null,
                            is_draft: false,
                            created_at: new Date().toISOString(),
                            updated_at: new Date().toISOString(),
                          },
                        ],
                      }))
                    )
                  }
                >
                  <StaffAvatar
                    email={s.email}
                    name={s.display_name}
                    size="xs"
                    className="mr-1.5 align-middle"
                  />
                  <span className="font-medium">{s.display_name}</span>{' '}
                  <span className={`font-mono text-xs ${badge.className}`}>{badge.label}</span>{' '}
                  <span className="font-mono text-xs text-white/40">
                    {(weekHours[s.id] ?? 0).toFixed(1)}h wk
                  </span>
                  {availability.status !== 'free' && conflictNote && (
                    <span className="block font-mono text-[10px] text-white/40">
                      {conflictNote}
                    </span>
                  )}
                  {workingNote && (
                    <span className="block font-mono text-[10px] text-[var(--pyre-creme)]/80">
                      Working today · {workingNote}
                    </span>
                  )}
                  {restNote && (
                    <span className="block font-mono text-[10px] text-[var(--pyre-gold)]">
                      ⚠ {restNote}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {canManage && (
        <div className="flex flex-wrap gap-2">
          {editMode ? (
            <>
              <button type="button" className={buttonClass} onClick={onEdit}>
                Edit shift
              </button>
              <button type="button" className={buttonClass} onClick={onToggleEditMode}>
                Done
              </button>
            </>
          ) : (
            <button
              type="button"
              className={buttonClass}
              title="Change anyone's hours or duties or add people to this shift"
              onClick={onToggleEditMode}
            >
              Edit
            </button>
          )}
          {shift.assignments.some((a) => !a.is_draft) && (
            <button
              type="button"
              className={`${buttonClass} text-[var(--pyre-red)]`}
              title="Remove everyone from this shift so it can be set up from scratch"
              disabled={busy}
              onClick={async () => {
                if (
                  !(await confirmAction({
                    title: 'Remove everyone from this shift?',
                    body: 'All assignments are deleted (the shift itself stays), so it can be set up from scratch.',
                    confirmLabel: 'Clear',
                    danger: true,
                  }))
                ) {
                  return;
                }
                void run(
                  () => api('DELETE', `/api/admin/shift-assignments?shiftId=${shift.id}`),
                  withShift(shift.id, (s) => ({ ...s, assignments: [] }))
                );
              }}
            >
              Clear
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Who's on call for the shift's day, in edit mode — on-call covers the whole
 * day, so a change here applies to every shift that day. "Auto" hands the day
 * to the rule (what Auto on-call fills); a name or "Nobody" picks by hand,
 * which the auto action then leaves alone.
 */
function OnCallPicker({
  shift,
  staff,
  busy,
  run,
}: {
  shift: BoardShift;
  staff: StaffRow[];
  busy: boolean;
  run: BoardRun;
}) {
  const people = onCallPeople(staff);
  const value = shift.on_call_manual ? (shift.on_call_staff_id ?? 'none') : 'auto';
  const autoName =
    !shift.on_call_manual && shift.on_call_staff_id
      ? staff.find((s) => s.id === shift.on_call_staff_id)?.display_name
      : null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label
        htmlFor={`on-call-${shift.id}`}
        className="font-mono text-xs uppercase tracking-wide text-white/40"
      >
        On call (all day)
      </label>
      <select
        id={`on-call-${shift.id}`}
        className={`${inputClass} w-auto`}
        value={value}
        disabled={busy}
        onChange={(e) => {
          const next = e.target.value;
          void run(
            () =>
              api(
                'PATCH',
                '/api/admin/shift-on-call',
                next === 'auto'
                  ? { id: shift.id, auto: true }
                  : { id: shift.id, staffId: next === 'none' ? null : next }
              ),
            // Back on auto, the rule's pick arrives with the reload.
            withShift(shift.id, (s) => ({
              ...s,
              on_call_manual: next !== 'auto',
              on_call_staff_id:
                next === 'auto' ? s.on_call_staff_id : next === 'none' ? null : next,
            }))
          );
        }}
      >
        <option value="auto">Auto{autoName ? ` (${autoName})` : ''}</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.display_name}
          </option>
        ))}
        {/* A hand-picked person who has since lost the flag stays selectable
            as the current value rather than silently reading as Auto. */}
        {shift.on_call_manual &&
          shift.on_call_staff_id &&
          !people.some((p) => p.id === shift.on_call_staff_id) && (
            <option value={shift.on_call_staff_id}>
              {staff.find((s) => s.id === shift.on_call_staff_id)?.display_name ?? '?'}
            </option>
          )}
        <option value="none">Nobody</option>
      </select>
      {shift.on_call_manual && (
        <span className="font-mono text-[10px] text-white/40">picked by hand</span>
      )}
    </div>
  );
}

/**
 * One minute-count schedule setting: a number field that saves when it loses
 * focus or on Enter, and snaps back to the saved value if what's typed isn't
 * a whole number of minutes in range.
 */
function MinutesSetting({
  label,
  value,
  disabled,
  onSave,
}: {
  label: string;
  value: number;
  disabled: boolean;
  onSave: (minutes: number) => Promise<string | null>;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const minutes = Number(draft);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_SHIFT_BUFFER_MIN) {
      setDraft(String(value));
      return;
    }
    if (minutes !== value) void onSave(minutes);
  };

  return (
    <label className="flex flex-wrap items-center gap-2 font-mono text-xs text-white/70">
      <input
        type="number"
        min={0}
        max={MAX_SHIFT_BUFFER_MIN}
        step={5}
        inputMode="numeric"
        className={`${inputClass} w-20`}
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      minutes — {label.toLowerCase()}
    </label>
  );
}

/**
 * One day-count schedule setting: like MinutesSetting — saves on blur or
 * Enter, snaps back if what's typed isn't a whole number of days in range.
 */
function DaysSetting({
  label,
  value,
  min,
  max,
  disabled,
  onSave,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onSave: (days: number) => Promise<string | null>;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const days = Number(draft);
    if (!Number.isInteger(days) || days < min || days > max) {
      setDraft(String(value));
      return;
    }
    if (days !== value) void onSave(days);
  };

  return (
    <label className="flex flex-wrap items-center gap-2 font-mono text-xs text-white/70">
      <input
        type="number"
        min={min}
        max={max}
        step={1}
        inputMode="numeric"
        className={`${inputClass} w-20`}
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      days — {label.toLowerCase()}
    </label>
  );
}

/**
 * Drop one shift into a personal calendar. All three targets are plain links
 * to /api/schedule/shift-calendar — the server builds the provider URLs and
 * the .ics, so nothing about calendars ships in this bundle.
 *
 * This is the immediate path; the subscribed feed on the Calendar tab is the
 * standing one, and Google can take hours to re-poll it.
 */
function AddToCalendar({ shiftId }: { shiftId: string }) {
  const [open, setOpen] = useState(false);
  const href = (to: string) => `/api/schedule/shift-calendar?shift=${shiftId}&to=${to}`;
  const linkClass = 'font-mono text-xs text-[var(--pyre-creme)] underline hover:text-white';

  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className={buttonClass} onClick={() => setOpen(!open)}>
        {open ? 'Close' : 'Add to calendar'}
      </button>
      {open && (
        <>
          <a className={linkClass} href={href('google')} target="_blank" rel="noreferrer">
            Google
          </a>
          <a className={linkClass} href={href('outlook')} target="_blank" rel="noreferrer">
            Outlook
          </a>
          <a className={linkClass} href={href('ics')}>
            Apple / download
          </a>
          <span className="font-mono text-[10px] text-white/40">
            Adds this one shift as it stands now — it won't follow later changes.
          </span>
        </>
      )}
    </div>
  );
}

type AssignmentFields = {
  startsAt: string;
  endsAt: string;
  duties: AssignmentDuty[];
};

/** How long the editor waits after the last change before saving — long
 * enough that a run of pill clicks lands as one save (one change-log entry
 * and one inbox notice for the person, not one per click). */
const ASSIGNMENT_AUTOSAVE_MS = 800;

const assignmentFieldsKey = (f: AssignmentFields) =>
  JSON.stringify([f.startsAt, f.endsAt, [...f.duties].sort()]);

type AutosaveStatus =
  | { state: 'idle' | 'pending' | 'saving' | 'saved' }
  | { state: 'invalid' | 'error'; message: string };

/**
 * One assignment's hours and duties, open for as long as the shift is
 * in edit mode. There's no Save button: each change saves itself after a
 * short pause, and a change still waiting when the editor closes (Done) is
 * saved on the way out.
 */
function AssignmentEditor({
  assignment,
  date,
  onSave,
}: {
  assignment: ShiftAssignmentRow;
  /** The shift's day: duties limited to other days aren't offered. */
  date: string;
  /** Resolves to the error message, or null once saved. */
  onSave: (fields: AssignmentFields) => Promise<string | null>;
}) {
  const [startsAt, setStartsAt] = useState(hhmm(assignment.starts_at));
  const [endsAt, setEndsAt] = useState(hhmm(assignment.ends_at));
  // Duties are a set, independent of the hours above: someone can work the
  // whole window and still hold only Set Up (A), or hold Host and Break Down (B).
  // Taking a half fills in the same letter in the other phase and that side's
  // in-session duty (toggleDuty); every part of that stays editable.
  const dutyCatalog = useDutyCatalog();
  const dutyTraining = useDutyTraining();
  const [duties, setDuties] = useState<AssignmentDuty[]>(() =>
    normalizeDuties(dutyCatalog, assignment.duties)
  );
  const mismatches = mismatchedDutyPairs(dutyCatalog, duties);
  // A duty that requires training is only for the people trained on it —
  // one they already hold stays, so it can be seen and taken off.
  const canHold = (key: string) =>
    assignment.duties.includes(key) ||
    isTrainedFor(dutyCatalog, dutyTraining, assignment.staff_id, key);
  // Retired duties, ones not done on this day of the week, and off-shift
  // duties (handed out by the day, not on a shift) aren't offered — but one
  // this person already holds stays on the picker so it can be taken off.
  const phases = dutyPhases(
    dutyCatalog.filter(
      (d) =>
        (isShiftDuty(d) && !d.archived && dutyRunsOn(d, date)) || assignment.duties.includes(d.key)
    ),
    { includeArchived: true }
  );

  const [status, setStatus] = useState<AutosaveStatus>({ state: 'idle' });
  // What the server has, so reloads and no-op toggles don't save again.
  const savedKeyRef = useRef(
    assignmentFieldsKey({
      startsAt: hhmm(assignment.starts_at),
      endsAt: hhmm(assignment.ends_at),
      duties: normalizeDuties(dutyCatalog, assignment.duties),
    })
  );
  // The change waiting out the debounce, flushed if the editor unmounts first.
  const pendingRef = useRef<AssignmentFields | null>(null);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const mountedRef = useRef(true);

  const save = useCallback(async (fields: AssignmentFields) => {
    const key = assignmentFieldsKey(fields);
    pendingRef.current = null;
    if (mountedRef.current) setStatus({ state: 'saving' });
    const error = await onSaveRef.current(fields);
    if (!error) savedKeyRef.current = key;
    if (mountedRef.current) {
      setStatus(error ? { state: 'error', message: error } : { state: 'saved' });
    }
  }, []);

  useEffect(() => {
    const fields = { startsAt, endsAt, duties };
    if (assignmentFieldsKey(fields) === savedKeyRef.current) {
      pendingRef.current = null;
      setStatus((s) => (s.state === 'pending' || s.state === 'invalid' ? { state: 'idle' } : s));
      return;
    }
    if (!startsAt || !endsAt || endsAt <= startsAt) {
      pendingRef.current = null;
      setStatus({ state: 'invalid', message: 'End must be after start — not saved yet' });
      return;
    }
    pendingRef.current = fields;
    setStatus({ state: 'pending' });
    const timer = setTimeout(() => void save(fields), ASSIGNMENT_AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [startsAt, endsAt, duties, save]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pendingRef.current) void save(pendingRef.current);
    };
  }, [save]);

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="time"
          step={1800}
          className={`${inputClass} w-auto`}
          value={startsAt}
          onChange={(e) => setStartsAt(e.target.value)}
          aria-label="Assignment start"
        />
        <input
          type="time"
          step={1800}
          className={`${inputClass} w-auto`}
          value={endsAt}
          onChange={(e) => setEndsAt(e.target.value)}
          aria-label="Assignment end"
        />
      </div>
      {phases.map((phase) => (
        <div key={phase.key} className="flex flex-wrap items-center gap-2">
          <span className="w-20 shrink-0 font-mono text-[10px] uppercase tracking-wide text-white/40">
            {phase.label}
          </span>
          {phase.duties.map((duty) => (
            <button
              key={duty.key}
              type="button"
              className={`${dutyPillClass(duties.includes(duty.key))}${
                duty.archived || !canHold(duty.key) ? ' opacity-50' : ''
              }${!canHold(duty.key) ? ' cursor-not-allowed line-through' : ''}`}
              title={
                duty.archived
                  ? `${dutyTitle(dutyCatalog, duty.key)} (retired)`
                  : !canHold(duty.key)
                    ? `${dutyTitle(dutyCatalog, duty.key)} — requires training this person doesn't have`
                    : dutyTitle(dutyCatalog, duty.key)
              }
              aria-pressed={duties.includes(duty.key)}
              disabled={!canHold(duty.key) && !duties.includes(duty.key)}
              onClick={() =>
                setDuties((current) =>
                  toggleDuty(dutyCatalog, current, duty.key, { date, canHold })
                )
              }
            >
              {duty.label}
              {duty.detail && (
                <span className="ml-1.5 normal-case tracking-normal opacity-60">{duty.detail}</span>
              )}
            </button>
          ))}
        </div>
      ))}
      <p
        className={`font-mono text-[10px] ${
          status.state === 'error' || status.state === 'invalid'
            ? 'text-[var(--pyre-red)]'
            : 'text-white/40'
        }`}
        aria-live="polite"
      >
        {status.state === 'pending' || status.state === 'saving'
          ? 'Saving…'
          : status.state === 'saved'
            ? 'Saved'
            : status.state === 'error'
              ? `Couldn't save: ${status.message}`
              : status.state === 'invalid'
                ? status.message
                : assignment.is_draft
                  ? 'Changing this AI draft accepts it onto the live schedule.'
                  : ''}
      </p>
    </div>
  );
}

/** One shift's on-call in a draft, as the proposals route stores it. */
interface OnCallRecommendation {
  shiftId: string;
  staffId: string | null;
}

/** A proposal's on-call recommendations (summary.onCall), tolerating old rows. */
/**
 * The To draft view's body: one row per upcoming week that still has
 * unstaffed shifts, ticked for the next draft run (up to MAX_DRAFT_WEEKS).
 * Weeks with a draft already waiting say so, and start unticked; their
 * proposals sit in the banners below for review. "Open" jumps to the week.
 */
function DraftWeekList({
  rows,
  picked,
  setEnd,
  loading,
  disabled,
  onToggle,
  onOpen,
}: {
  rows: DraftWeekRow[];
  picked: readonly string[];
  setEnd: string;
  loading: boolean;
  disabled: boolean;
  onToggle: (week: string) => void;
  onOpen: (week: string) => void;
}) {
  if (rows.length === 0) {
    if (loading) return null;
    return (
      <p className="rounded border border-[var(--pyre-sage)]/40 bg-[var(--pyre-sage)]/10 px-3 py-2 font-mono text-xs text-[var(--pyre-sage)]">
        Nothing to draft — every upcoming shift is fully staffed.
      </p>
    );
  }
  const pickedSet = new Set(picked);
  const atCap = picked.length >= MAX_DRAFT_WEEKS;
  return (
    <section className="space-y-2 rounded-lg border border-white/10 bg-white/[0.03] p-3">
      <p className="font-mono text-xs text-white/50">
        Tick the weeks to draft, then choose Draft selected. One run covers up to {MAX_DRAFT_WEEKS}{' '}
        weeks.
      </p>
      <ul className="divide-y divide-white/10">
        {rows.map((row) => {
          const checked = pickedSet.has(row.week);
          return (
            <li key={row.week} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <label className="flex min-w-0 flex-1 items-center gap-3 font-mono text-sm text-white/80">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled || (!checked && atCap)}
                  onChange={() => onToggle(row.week)}
                />
                <span className="font-bold">Week of {formatChipDate(row.week)}</span>
                <span className="text-xs text-white/50">
                  {row.shifts} shift{row.shifts === 1 ? '' : 's'} · {row.openSlots} open slot
                  {row.openSlots === 1 ? '' : 's'}
                </span>
              </label>
              <span className="flex items-center gap-2">
                {row.week <= setEnd && (
                  <span
                    className="rounded bg-white/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide text-white/60"
                    title="This week is part of the set schedule"
                  >
                    Set
                  </span>
                )}
                {row.hasDraft ? (
                  <span className="rounded bg-[var(--pyre-gold)]/20 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]">
                    Draft to review
                  </span>
                ) : (
                  <span className="rounded bg-[var(--pyre-red)]/20 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-red)]">
                    Needs a draft
                  </span>
                )}
                <button type="button" className={buttonClass} onClick={() => onOpen(row.week)}>
                  Open
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function proposalOnCall(proposal: ScheduleProposalRow): OnCallRecommendation[] {
  const raw = (proposal.summary as { onCall?: unknown }).onCall;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (r): r is OnCallRecommendation =>
      !!r &&
      typeof r === 'object' &&
      typeof (r as OnCallRecommendation).shiftId === 'string' &&
      ((r as OnCallRecommendation).staffId === null ||
        typeof (r as OnCallRecommendation).staffId === 'string')
  );
}

function ProposalBanner({
  proposal,
  messages,
  busy,
  refining,
  onAction,
  onRefine,
}: {
  proposal: ScheduleProposalRow;
  /** The drafting conversation (admin notes + agent rationales), oldest first. */
  messages: ScheduleDraftMessageRow[];
  busy: boolean;
  /** A refinement of this week is in flight; its proposal will replace this one. */
  refining: boolean;
  onAction: (body: Record<string, unknown>) => Promise<unknown>;
  onRefine: (prompt: string) => Promise<boolean>;
}) {
  const [showRationale, setShowRationale] = useState(true);
  const [refineNote, setRefineNote] = useState('');
  const summary = proposal.summary as {
    uncoveredShifts?: number;
    partialAvailabilityPlacements?: number;
    warnings?: string[];
  };
  const onCall = proposalOnCall(proposal);
  const onCallNobody = onCall.filter((r) => r.staffId === null).length;

  const submitRefine = async () => {
    const prompt = refineNote.trim();
    if (!prompt) return;
    if (await onRefine(prompt)) setRefineNote('');
  };

  return (
    <section className="rounded-lg border border-[var(--pyre-blue)]/50 bg-[var(--pyre-blue)]/10 p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="font-mono text-xs font-bold uppercase tracking-wide text-[var(--pyre-creme)]">
          ✦ AI draft — week of {proposal.week_start}
        </span>
        <span className="font-mono text-[10px] text-white/50">
          {proposal.source === 'cron' ? 'weekly auto-draft' : 'manual draft'} ·{' '}
          {new Date(proposal.created_at).toLocaleString()}
        </span>
        {(summary.uncoveredShifts ?? 0) > 0 && (
          <span className="rounded bg-[var(--pyre-gold)]/20 px-2 py-0.5 font-mono text-[10px] text-[var(--pyre-gold)]">
            {summary.uncoveredShifts} under-staffed
          </span>
        )}
        {(summary.partialAvailabilityPlacements ?? 0) > 0 && (
          <span className="rounded bg-[var(--pyre-gold)]/20 px-2 py-0.5 font-mono text-[10px] text-[var(--pyre-gold)]">
            {summary.partialAvailabilityPlacements} partial-availability
          </span>
        )}
        {onCall.length > 0 && (
          <span
            className="rounded bg-[var(--pyre-blue)]/25 px-2 py-0.5 font-mono text-[10px] text-[var(--pyre-creme)]"
            title="Shifts whose on-call person this draft would change, by the on-call rule. Shown on each shift as 'draft on call'."
          >
            {onCall.length} on-call change{onCall.length === 1 ? '' : 's'}
          </span>
        )}
        {onCallNobody > 0 && (
          <span className="rounded bg-[var(--pyre-gold)]/20 px-2 py-0.5 font-mono text-[10px] text-[var(--pyre-gold)]">
            {onCallNobody} with nobody on call
          </span>
        )}
        <span className="ml-auto flex gap-2">
          <button
            type="button"
            className={buttonClass}
            onClick={() => setShowRationale(!showRationale)}
          >
            {showRationale ? 'Hide notes' : 'Notes'}
          </button>
          <button
            type="button"
            className={`${buttonClass} border-[var(--pyre-sage)]/60 text-[var(--pyre-sage)]`}
            disabled={busy}
            onClick={() => void onAction({ action: 'approve', proposalId: proposal.id })}
          >
            Approve week
          </button>
          <button
            type="button"
            className={`${buttonClass} text-[var(--pyre-red)]`}
            disabled={busy}
            onClick={async () => {
              if (
                await confirmAction({
                  title: 'Discard the whole draft?',
                  body: 'Individual ✓/✗ is also available on each item.',
                  confirmLabel: 'Discard',
                  danger: true,
                })
              ) {
                void onAction({ action: 'discard', proposalId: proposal.id });
              }
            }}
          >
            Discard
          </button>
        </span>
      </div>
      {(summary.warnings ?? []).length > 0 && (
        <ul className="mt-2 space-y-0.5">
          {(summary.warnings ?? []).map((w) => (
            <li key={w} className="font-mono text-[10px] text-[var(--pyre-gold)]">
              ⚠ {w}
            </li>
          ))}
        </ul>
      )}
      {showRationale &&
        (messages.length > 0 ? (
          // The conversation so far: the admin's notes and the agent's
          // rationales (the latest agent entry is this proposal's rationale).
          <div className="mt-2 max-h-64 space-y-2 overflow-y-auto">
            {messages.map((m) =>
              m.role === 'admin' ? (
                <p
                  key={m.id}
                  className="whitespace-pre-wrap rounded bg-white/10 p-2 font-mono text-xs leading-relaxed text-white/80"
                >
                  <span className="font-bold text-[var(--pyre-gold)]">You: </span>
                  {m.content}
                </p>
              ) : (
                <pre
                  key={m.id}
                  className="whitespace-pre-wrap rounded bg-black/20 p-2 font-mono text-xs leading-relaxed text-white/80"
                >
                  {m.content}
                </pre>
              )
            )}
          </div>
        ) : (
          proposal.rationale && (
            <pre className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap rounded bg-black/20 p-2 font-mono text-xs leading-relaxed text-white/80">
              {proposal.rationale}
            </pre>
          )
        ))}
      {refining ? (
        <p className="mt-2 rounded border border-white/10 bg-white/5 px-3 py-2 font-mono text-xs text-white/60">
          Revising the draft with your note — the updated proposal will replace this one shortly…
        </p>
      ) : (
        <div className="mt-2 space-y-1">
          <textarea
            rows={2}
            maxLength={MAX_DRAFT_PROMPT_LENGTH}
            className={inputClass}
            placeholder='Refine this draft… e.g. "swap Liz and Omar on Thursday"'
            value={refineNote}
            onChange={(e) => setRefineNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submitRefine();
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={`${buttonClass} border-[var(--pyre-red)]/50 text-[var(--pyre-creme)]`}
              disabled={busy || !refineNote.trim()}
              onClick={() => void submitRefine()}
            >
              ✦ Revise draft
            </button>
            <span className="font-mono text-[10px] text-white/40">
              Sends your note back to the agent; its revised draft replaces this one. Availability
              and staffing limits still win. ⌘⏎ to send.
            </span>
            {refineNote.length > MAX_DRAFT_PROMPT_LENGTH - 100 && (
              <span className="font-mono text-[10px] text-white/40">
                {MAX_DRAFT_PROMPT_LENGTH - refineNote.length} left
              </span>
            )}
          </div>
        </div>
      )}
      <p className="mt-2 font-mono text-[10px] text-white/40">
        Dashed cards and "AI draft" chips are proposals — ✓/✗ individually, approve the whole week,
        or just edit an entry: saving an edit accepts it onto the live schedule with your changes.
        Nothing else is live until accepted.
      </p>
    </section>
  );
}
