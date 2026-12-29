// Coverage-window derivation: turn the day's Momence sessions and private
// appointments into staffing shift windows, and diff those windows against
// the shifts already in the database so the sync can create/update/cancel/
// flag without ever silently changing staffed work. Pure functions — the
// Momence fetch and the DB writes live in apps/integrations.

import { minutesToTime, timeToMinutes } from './availability';
import { addDays } from './hours';
import { easternToUtc, utcToEastern } from './tz';

/**
 * What a coverage event came from: a Momence session or private appointment,
 * a core hours span, or a one-off open event (core-hours.ts).
 */
export type CoverageKind = 'session' | 'appointment' | 'hours' | 'event' | 'slot';

/** A shift's link back to what it covers (shifts.momence_session_ids). */
export interface CoverageRef {
  type: CoverageKind;
  /** Momence ids are numbers; core hours and event occurrences are text. */
  id: number | string;
}

export interface CoverageEvent {
  kind: CoverageKind;
  id: number | string;
  title: string;
  /** Local ET wall-clock (converted from Momence UTC before this layer). */
  date: string;
  startMin: number;
  endMin: number;
  /** Momence tags on the session (staffing rules can match on them). */
  tags?: string[];
  /** A head count set on the event itself (a one-off event's), over the staffing rules. */
  staffNeeded?: number;
}

export interface WindowOptions {
  /**
   * The window opens this many minutes before the first session. Fixed on
   * purpose: when staff actually arrive is a schedule setting applied as each
   * person is added (see defaultAssignmentWindow), so changing it never moves
   * a shift that's already on the board.
   */
  leadMin: number;
  /** The window closes this many minutes after the last session. */
  closeMin: number;
  /** Sessions closer together than this share one window. */
  mergeGapMin: number;
  defaultStaffNeeded: number;
  /**
   * A window longer than this is split into shifts, halved (at a :00/:30
   * boundary) until every piece fits — nobody is scheduled for a nine-hour
   * shift because Momence ran sessions all day.
   */
  maxShiftMin: number;
}

/** The longest a single shift may run; anything longer is two shifts. */
export const MAX_SHIFT_MIN = 8 * 60;

export const DEFAULT_WINDOW_OPTIONS: WindowOptions = {
  // 1.5h setup before the first session, 30min shutdown after the last.
  leadMin: 90,
  closeMin: 30,
  mergeGapMin: 90,
  defaultStaffNeeded: 2,
  maxShiftMin: MAX_SHIFT_MIN,
};

export interface CoverageWindow {
  date: string;
  startMin: number;
  endMin: number;
  label: string;
  staffNeeded: number;
  sessionRefs: CoverageRef[];
  /**
   * The highest head count set on a covered event itself (one-off events),
   * which outranks the staffing rules. Absent when none set one.
   */
  staffNeededOverride?: number;
  /** The slot's say on whether its shift needs a lead. Absent on other windows. */
  needsShiftLead?: boolean;
  /** Set when the window is a shift slot's (slots.ts): its times and label are the slot's. */
  slotId?: string;
  /** The slot's own notes, shown ahead of the sessions it covers. */
  slotNotes?: string | null;
  /**
   * The first session's start, when the window opens for it (the lead before
   * the day's sessions). Null when the window opens at a split cut instead —
   * nobody arrives early for the second half of a long day.
   */
  sessionsStartMin: number | null;
  /**
   * The last session's end, when the window closes after it (the shutdown
   * buffer). Null when the window ends at a split cut.
   */
  sessionsEndMin: number | null;
  /**
   * Distinct titles of the covered events in first-seen order, for shift
   * notes/debugging. A day of hourly Open Hours slots is one session type, not
   * six — the count lives in sessionRefs.
   */
  titles: string[];
  /** Distinct Momence tags across the covered events, for staffing rules. */
  tags?: string[];
}

const DAY_MIN = 24 * 60;

/** Round outward to :00/:30 so windows look like human-made shifts. */
const floorHalfHour = (min: number) => Math.floor(min / 30) * 30;
const ceilHalfHour = (min: number) => Math.ceil(min / 30) * 30;

/** Label heuristic matching the sheet's vocabulary; admins can rename. */
export function labelForWindow(startMin: number, endMin: number): string {
  const startHour = startMin / 60;
  if (startHour < 10) return endMin - startMin > 6 * 60 ? 'Day' : 'Morning';
  if (startHour < 13.5) return 'Afternoon';
  return 'Evening';
}

/** Carry an event's own head count onto its window (the highest wins). */
function applyOverride(window: CoverageWindow, event: CoverageEvent): void {
  if (event.staffNeeded === undefined) return;
  window.staffNeededOverride = Math.max(window.staffNeededOverride ?? 0, event.staffNeeded);
}

/**
 * Merge a date-sorted set of events into padded coverage windows. Events on
 * different dates never merge; duplicate events (same kind + id) are dropped
 * so a session can never be counted into a window twice.
 */
export function deriveCoverageWindows(
  events: CoverageEvent[],
  options: WindowOptions = DEFAULT_WINDOW_OPTIONS
): CoverageWindow[] {
  const byDate = new Map<string, CoverageEvent[]>();
  const seen = new Set<string>();
  for (const event of events) {
    const key = `${event.kind}:${event.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const list = byDate.get(event.date) ?? [];
    list.push(event);
    byDate.set(event.date, list);
  }

  const windows: CoverageWindow[] = [];
  for (const [date, dayEvents] of [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = [...dayEvents].sort((a, b) => a.startMin - b.startMin);
    const dayWindows: CoverageWindow[] = [];
    // The events behind each merged window, so a split can hand each one to
    // the piece it starts in.
    const eventsOf = new Map<CoverageWindow, CoverageEvent[]>();
    let current: CoverageWindow | null = null;
    let currentPaddedEnd = 0;
    let currentSessionsEnd = 0;

    for (const event of sorted) {
      const paddedStart = Math.max(0, event.startMin - options.leadMin);
      const paddedEnd = Math.min(DAY_MIN, event.endMin + options.closeMin);

      if (current && paddedStart <= currentPaddedEnd + options.mergeGapMin) {
        currentPaddedEnd = Math.max(currentPaddedEnd, paddedEnd);
        currentSessionsEnd = Math.max(currentSessionsEnd, event.endMin);
        current.endMin = ceilHalfHour(currentPaddedEnd);
        current.sessionsEndMin = currentSessionsEnd;
        current.sessionRefs.push({ type: event.kind, id: event.id });
        if (!current.titles.includes(event.title)) current.titles.push(event.title);
        for (const tag of event.tags ?? []) {
          if (!current.tags?.includes(tag)) current.tags?.push(tag);
        }
        eventsOf.get(current)?.push(event);
        applyOverride(current, event);
      } else {
        current = {
          date,
          startMin: floorHalfHour(paddedStart),
          endMin: ceilHalfHour(paddedEnd),
          label: '',
          staffNeeded: options.defaultStaffNeeded,
          sessionRefs: [{ type: event.kind, id: event.id }],
          sessionsStartMin: event.startMin,
          sessionsEndMin: event.endMin,
          titles: [event.title],
          tags: [...new Set(event.tags ?? [])],
        };
        applyOverride(current, event);
        currentPaddedEnd = paddedEnd;
        currentSessionsEnd = event.endMin;
        dayWindows.push(current);
        eventsOf.set(current, [event]);
      }
    }

    for (const window of dayWindows) {
      for (const piece of splitLongWindow(window, eventsOf.get(window) ?? [], options.maxShiftMin)) {
        piece.label = labelForWindow(piece.startMin, piece.endMin);
        windows.push(piece);
      }
    }
  }

  return windows;
}

/**
 * Halve a window longer than `maxShiftMin`, and keep halving until every
 * piece fits, so an all-day run of sessions becomes two shifts instead of
 * one nine-hour one. The cut lands on a :00/:30 boundary (rounded toward the
 * start). Each event belongs to the piece it starts in — never to both, so
 * the sync planner can't match one session to two shifts and swap them.
 */
export function splitLongWindow(
  window: CoverageWindow,
  events: CoverageEvent[],
  maxShiftMin: number
): CoverageWindow[] {
  const length = window.endMin - window.startMin;
  if (length <= maxShiftMin) return [window];

  const splitMin = window.startMin + floorHalfHour(length / 2);
  // The cut is nobody's arrival or departure: the first piece keeps the
  // window's opening edge, the second its closing one.
  const piece = (
    startMin: number,
    endMin: number,
    own: CoverageEvent[],
    edges: Pick<CoverageWindow, 'sessionsStartMin' | 'sessionsEndMin'>
  ): CoverageWindow => ({
    date: window.date,
    startMin,
    endMin,
    label: '',
    staffNeeded: window.staffNeeded,
    sessionRefs: own.map((e) => ({ type: e.kind, id: e.id })),
    ...edges,
    titles: [...new Set(own.map((e) => e.title))],
    tags: [...new Set(own.flatMap((e) => e.tags ?? []))],
    ...overrideOf(own),
  });
  const first = events.filter((e) => e.startMin < splitMin);
  const second = events.filter((e) => e.startMin >= splitMin);
  return [
    ...splitLongWindow(
      piece(window.startMin, splitMin, first, {
        sessionsStartMin: window.sessionsStartMin,
        sessionsEndMin: null,
      }),
      first,
      maxShiftMin
    ),
    ...splitLongWindow(
      piece(splitMin, window.endMin, second, {
        sessionsStartMin: null,
        sessionsEndMin: window.sessionsEndMin,
      }),
      second,
      maxShiftMin
    ),
  ];
}

function overrideOf(events: CoverageEvent[]): { staffNeededOverride?: number } {
  const counts = events.flatMap((e) => (e.staffNeeded === undefined ? [] : [e.staffNeeded]));
  return counts.length ? { staffNeededOverride: Math.max(...counts) } : {};
}

/** The shifts.notes column's cap. */
const NOTES_MAX_LENGTH = 200;

/**
 * Notes for a Momence-sourced shift: the window's distinct session titles,
 * comma-joined, so the schedule reads "Open Hours, Yoga" however many slots
 * of each the day holds. The one place that shape is defined — the sync
 * writes it on create AND on update, so a special event added to a day the
 * sync had already shifted still reaches the board.
 */
export function notesForTitles(titles: string[]): string | null {
  const joined = [...new Set(titles.map((t) => t.trim()).filter(Boolean))].join(', ');
  return joined ? joined.slice(0, NOTES_MAX_LENGTH) : null;
}

/**
 * A window's shift notes: a slot's own notes ahead of the sessions it
 * covers, or just the session titles for a padded window.
 */
export function notesForWindow(window: Pick<CoverageWindow, 'titles' | 'slotId' | 'slotNotes'>): string | null {
  const titles = notesForTitles(window.titles);
  if (!window.slotId) return titles;
  const parts = [window.slotNotes?.trim() || null, titles].filter(Boolean);
  return parts.length ? parts.join(' · ').slice(0, NOTES_MAX_LENGTH) : null;
}

/** Drop repeated titles from a notes string — rows written before dedup repeat them. */
function collapseNotes(notes: string): string {
  const seen = new Set<string>();
  for (const part of notes.split(',')) {
    const title = part.trim();
    if (title) seen.add(title);
  }
  return seen.size > 0 ? [...seen].join(', ') : notes;
}

/**
 * Same session titles? Compared through collapseNotes on both sides so a
 * legacy row repeating a title isn't rewritten on every sync run.
 */
export function sameShiftNotes(a: string | null, b: string | null): boolean {
  return collapseNotes(a ?? '') === collapseNotes(b ?? '');
}

/**
 * Notes as the screen should read them: collapsed for a Momence shift (see
 * collapseNotes). Manual notes are free text and pass through untouched.
 */
export function formatShiftNotes(shift: {
  source: 'momence' | 'manual';
  notes: string | null;
}): string | null {
  if (!shift.notes || shift.source !== 'momence') return shift.notes;
  return collapseNotes(shift.notes);
}

// --- Sync range: which instants to fetch, which shift dates to reconcile ---

export interface SyncRange {
  /** UTC ISO bounds for the Momence fetch. */
  startAfter: string;
  startBefore: string;
  /** Inclusive ET dates of the shifts to reconcile against those events. */
  rangeStart: string;
  rangeEnd: string;
}

/**
 * The sync's fetch and reconcile bounds for one run. Both start at ET
 * midnight of the first reconciled day, never at `now`: the planner diffs
 * whole shift rows, so it has to see every session on a day it touches.
 * Fetching from `now` made today's already-started sessions invisible — each
 * hourly run walked a staffed shift's start later and then, once the last
 * session had begun, flagged it as cancelled.
 *
 * `lookbackDays` pulls earlier days back into range so a manual run can repair
 * rows a past run got wrong; the cron uses 0.
 */
export function syncRange(
  nowIso: string,
  options: { horizonDays: number; lookbackDays?: number }
): SyncRange {
  const lookbackDays = options.lookbackDays ?? 0;
  const today = utcToEastern(nowIso).date;
  const rangeStart = addDays(today, -lookbackDays);
  const horizonEnd = new Date(Date.parse(nowIso) + options.horizonDays * 86_400_000);
  const startBefore = horizonEnd.toISOString();
  return {
    startAfter: easternToUtc(rangeStart, '00:00'),
    startBefore,
    rangeStart,
    rangeEnd: utcToEastern(startBefore).date,
  };
}

// --- Sync planning: diff derived windows against existing shifts ---

/** The slice of a shifts row (plus assignment count) the planner needs. */
export interface SyncShiftInput {
  id: string;
  shift_date: string;
  starts_at: string;
  ends_at: string;
  source: 'momence' | 'manual';
  momence_session_ids: Array<{ type: string; id: number | string }>;
  sync_locked: boolean;
  status: 'active' | 'cancelled';
  sync_flag: 'sessions_cancelled' | 'times_changed' | null;
  is_draft: boolean;
  assignmentCount: number;
  /** Current notes, so the planner can spot a session list that changed name. */
  notes: string | null;
  /** The session edges last recorded (CoverageWindow.sessionsStartMin/EndMin as times). */
  sessions_start_at: string | null;
  sessions_end_at: string | null;
  /** Current head count, so the planner can re-apply the staffing rules. */
  staff_needed?: number;
  /** An admin set the head count by hand — staffing rules leave it alone. */
  staff_needed_manual?: boolean;
  /** Whether it needs a shift lead, so a slot's setting reaches its shifts. */
  needs_shift_lead?: boolean;
  /** An admin set that by hand — the slot leaves it alone. */
  needs_shift_lead_manual?: boolean;
  /** The board label, so a slot's renamed label reaches its shifts. */
  label?: string;
}

export interface SyncPlan {
  create: CoverageWindow[];
  /** Unlocked momence shifts whose window, sessions, or titles moved — safe in-place updates. */
  update: Array<{
    shiftId: string;
    startsAt: string;
    endsAt: string;
    sessionRefs: CoverageWindow['sessionRefs'];
    notes: string | null;
    sessionsStartAt: string | null;
    sessionsEndAt: string | null;
    /** A slot window's label, when the slot was renamed. */
    label?: string;
    /**
     * The shift had been cancelled by the sync and its window is back (a
     * session re-listed, hours or a slot restored): it goes live again.
     */
    revive?: boolean;
  }>;
  /**
   * Matched shifts whose window stands but whose session edges moved or were
   * never recorded (staffed and locked shifts included — the edges only feed
   * the default hours of people added later, never anyone's current times).
   */
  edges: Array<{ shiftId: string; sessionsStartAt: string | null; sessionsEndAt: string | null }>;
  /** Unassigned, unlocked momence shifts whose sessions all disappeared. */
  cancel: Array<{ shiftId: string; reason: string }>;
  /** Divergence on staffed/locked shifts — admin decides, nothing auto-changes. */
  flag: Array<{ shiftId: string; flag: 'sessions_cancelled' | 'times_changed' }>;
  /** Previously-flagged shifts whose divergence resolved. */
  clearFlag: string[];
  /**
   * Matched shifts whose head count no longer matches what the staffing rules
   * give their window (staffed and locked shifts included — it changes the
   * coverage target, never anyone's hours). Skips shifts set by hand.
   */
  staffing: Array<{ shiftId: string; staffNeeded: number }>;
  /**
   * Slot shifts whose shift-lead setting no longer matches their slot's
   * (staffed and locked shifts included). Skips shifts set by hand.
   */
  leads: Array<{ shiftId: string; needsShiftLead: boolean }>;
}

const refKey = (ref: { type: string; id: number | string }) => `${ref.type}:${ref.id}`;

// Midnight as 23:59, like the window columns — minutesToTime would wrap it to 00:00.
const minutesOrNull = (min: number | null) =>
  min === null ? null : minutesToTime(Math.min(min, DAY_MIN - 1));

/** Same wall-clock time, whether or not either side carries seconds. */
const sameTime = (a: string | null, b: string | null) =>
  a === null || b === null ? a === b : timeToMinutes(a) === timeToMinutes(b);

/**
 * Plan the sync for one horizon: match derived windows to existing
 * momence-sourced shifts (session-ref overlap first, then time overlap),
 * then classify every difference. Manual and draft shifts are never modified
 * — but an active manual shift that already covers a window (by session ref
 * or time overlap) suppresses creating a momence duplicate alongside it.
 */
export function planShiftSync(
  windows: CoverageWindow[],
  existing: SyncShiftInput[],
  // Off when the window's head counts can't be trusted this run (the tag feed
  // was unreachable, so tag rules couldn't match) — creates still use them.
  options: { applyStaffing?: boolean } = {}
): SyncPlan {
  const applyStaffing = options.applyStaffing ?? true;
  const plan: SyncPlan = {
    create: [],
    update: [],
    cancel: [],
    flag: [],
    clearFlag: [],
    edges: [],
    staffing: [],
    leads: [],
  };
  const candidates = existing.filter((s) => s.source === 'momence' && !s.is_draft);
  const manualCover = existing.filter(
    (s) => s.source === 'manual' && !s.is_draft && s.status === 'active'
  );
  const matchedShiftIds = new Set<string>();
  // Where each matched shift will sit after this run, for the double-cover
  // check below: the window's times, or its own when it's locked.
  const keptSpans: Array<{ date: string; startMin: number; endMin: number; shiftId?: string }> =
    [];
  // Padded windows matched to an unstaffed, unlocked shift: if another shift
  // that stays already covers it, that shift is a duplicate and goes.
  const matchedPadded: Array<{ shift: SyncShiftInput; window: CoverageWindow }> = [];
  // Padded windows with no shift of their own, created only if nothing that
  // stays on the board already covers them (decided once cancels are known).
  const unmatched: CoverageWindow[] = [];
  const slotOf = (shift: SyncShiftInput) =>
    shift.momence_session_ids.find((ref) => ref.type === 'slot')?.id ?? null;

  // Slot windows first: a slot adopts the shift already covering its time
  // (one the hours or Momence made before the slot existed) before a padded
  // window can claim it.
  const ordered = [...windows.filter((w) => w.slotId), ...windows.filter((w) => !w.slotId)];

  for (const window of ordered) {
    const windowRefs = new Set(window.sessionRefs.map(refKey));
    const windowSlot = window.sessionRefs.find((ref) => ref.type === 'slot')?.id ?? null;
    // A slot's shift is only ever its own slot's (or an unslotted one it
    // adopts); a padded window never takes a slot's shift, however they overlap.
    // Live shifts are matched before cancelled ones, so a window takes the
    // shift on the board rather than reviving an old row beside it.
    const sameDay = candidates
      .filter(
        (s) =>
          s.shift_date === window.date &&
          !matchedShiftIds.has(s.id) &&
          (slotOf(s) === null || slotOf(s) === windowSlot)
      )
      .sort((a, b) => (a.status === b.status ? 0 : a.status === 'active' ? -1 : 1));

    const match =
      sameDay.find((s) => s.momence_session_ids.some((ref) => windowRefs.has(refKey(ref)))) ??
      sameDay.find(
        (s) =>
          slotOf(s) === null &&
          timeToMinutes(s.starts_at) < window.endMin &&
          timeToMinutes(s.ends_at) > window.startMin
      );

    if (!match) {
      const coveredManually = manualCover.some(
        (s) =>
          s.shift_date === window.date &&
          (s.momence_session_ids.some((ref) => windowRefs.has(refKey(ref))) ||
            (timeToMinutes(s.starts_at) < window.endMin &&
              timeToMinutes(s.ends_at) > window.startMin))
      );
      if (coveredManually) continue;
      // A slot is that time's shift by definition; anything else waits for
      // the double-cover check.
      if (window.slotId) {
        plan.create.push(window);
        keptSpans.push({ date: window.date, startMin: window.startMin, endMin: window.endMin });
      } else {
        unmatched.push(window);
      }
      continue;
    }
    matchedShiftIds.add(match.id);
    keptSpans.push(
      match.sync_locked
        ? {
            date: match.shift_date,
            startMin: timeToMinutes(match.starts_at),
            endMin: timeToMinutes(match.ends_at),
            shiftId: match.id,
          }
        : { date: window.date, startMin: window.startMin, endMin: window.endMin, shiftId: match.id }
    );
    if (!window.slotId && !match.sync_locked && match.assignmentCount === 0) {
      matchedPadded.push({ shift: match, window });
    }

    if (
      (applyStaffing || window.staffNeededOverride !== undefined) &&
      match.staff_needed !== undefined &&
      !match.staff_needed_manual &&
      match.staff_needed !== window.staffNeeded
    ) {
      plan.staffing.push({ shiftId: match.id, staffNeeded: window.staffNeeded });
    }

    if (
      window.needsShiftLead !== undefined &&
      match.needs_shift_lead !== undefined &&
      !match.needs_shift_lead_manual &&
      match.needs_shift_lead !== window.needsShiftLead
    ) {
      plan.leads.push({ shiftId: match.id, needsShiftLead: window.needsShiftLead });
    }

    const startsAt = minutesToTime(window.startMin);
    // A window that runs to midnight is stored as 23:59 (ends_at must be after
    // starts_at, and minutesToTime wraps 24:00 to 00:00), so compare and write
    // it that way — otherwise every re-sync "changes" it to 00:00.
    const storedEndMin = Math.min(window.endMin, DAY_MIN - 1);
    const endsAt = minutesToTime(storedEndMin);
    const notes = notesForWindow(window);
    // A slot's label follows the slot; padded windows keep whatever the shift is called.
    const label = window.slotId && match.label !== undefined && match.label !== window.label ? window.label : undefined;
    const timesMatch =
      timeToMinutes(match.starts_at) === window.startMin &&
      timeToMinutes(match.ends_at) === storedEndMin;
    const refsMatch =
      match.momence_session_ids.length === window.sessionRefs.length &&
      match.momence_session_ids.every((ref) => windowRefs.has(refKey(ref)));
    // Titles drift on their own: a special event added to an evening the sync
    // had already shifted keeps the window and (once matched) the refs, so
    // without this the shift would read "Open Hours" all the way to the day.
    const notesMatch = sameShiftNotes(match.notes, notes);
    const sessionsStartAt = minutesOrNull(window.sessionsStartMin);
    const sessionsEndAt = minutesOrNull(window.sessionsEndMin);
    const edgesMatch =
      sameTime(match.sessions_start_at, sessionsStartAt) &&
      sameTime(match.sessions_end_at, sessionsEndAt);
    const edges = { shiftId: match.id, sessionsStartAt, sessionsEndAt };

    // A shift the sync cancelled whose window is back comes back live. One an
    // admin edited (cancelled by hand included) is locked and stays as is.
    const revive = match.status === 'cancelled' && !match.sync_locked;
    if (timesMatch && refsMatch && notesMatch && label === undefined && !revive) {
      if (match.sync_flag) plan.clearFlag.push(match.id);
      if (!edgesMatch) plan.edges.push(edges);
      continue;
    }
    if (match.sync_locked) {
      if (!timesMatch && match.sync_flag !== 'times_changed') {
        plan.flag.push({ shiftId: match.id, flag: 'times_changed' });
      }
      if (!edgesMatch) plan.edges.push(edges);
      continue;
    }
    plan.update.push({
      shiftId: match.id,
      startsAt,
      endsAt,
      sessionRefs: window.sessionRefs,
      notes,
      sessionsStartAt,
      sessionsEndAt,
      ...(label !== undefined ? { label } : {}),
      ...(revive ? { revive: true } : {}),
    });
  }

  // The slot shift each session now sits on, so a shift whose sessions moved
  // onto a slot says so rather than reading as a Momence cancellation.
  const slotLabelByRef = new Map<string, string>();
  for (const window of windows) {
    if (!window.slotId) continue;
    for (const ref of window.sessionRefs) slotLabelByRef.set(refKey(ref), window.label);
  }

  // Shifts whose sessions all disappeared (deleted or cancelled in Momence),
  // or now sit on a shift slot's shift.
  for (const shift of candidates) {
    if (matchedShiftIds.has(shift.id) || shift.status === 'cancelled') continue;
    if (shift.assignmentCount === 0 && !shift.sync_locked) {
      const fromHours = shift.momence_session_ids.some(
        (ref) => ref.type === 'hours' || ref.type === 'event'
      );
      const coveredBy = shift.momence_session_ids
        .map((ref) => slotLabelByRef.get(refKey(ref)))
        .find(Boolean);
      plan.cancel.push({
        shiftId: shift.id,
        reason: coveredBy
          ? `Covered by the ${coveredBy} shift slot`
          : slotOf(shift)
            ? 'Shift slot removed'
            : fromHours
              ? 'Opening hours removed'
              : 'Momence sessions removed',
      });
    } else if (shift.sync_flag !== 'sessions_cancelled') {
      plan.flag.push({ shiftId: shift.id, flag: 'sessions_cancelled' });
    }
  }

  // Never double-cover: a padded window is only created when no shift that
  // stays on the board already covers at least half of it — a slot's shift,
  // one an admin entered, one a closure or a slot left flagged (staffed), or
  // one matched to another window this run. Without this a session just
  // outside a slot made a second shift inside an existing one (4–5:30pm under
  // an 11:30am–5:30pm shift). Shifts this run cancels don't count.
  const cancelled = new Set(plan.cancel.map((c) => c.shiftId));
  for (const shift of existing) {
    if (
      shift.is_draft ||
      shift.status !== 'active' ||
      matchedShiftIds.has(shift.id) ||
      cancelled.has(shift.id)
    ) {
      continue;
    }
    keptSpans.push({
      date: shift.shift_date,
      startMin: timeToMinutes(shift.starts_at),
      endMin: timeToMinutes(shift.ends_at),
      shiftId: shift.id,
    });
  }
  // A duplicate already on the board (made before this check existed): an
  // unstaffed, unlocked padded shift that another kept shift covers at least
  // half of is cancelled, and nothing else this run touches it.
  for (const { shift, window } of matchedPadded) {
    const length = window.endMin - window.startMin;
    const cover = keptSpans.find(
      (span) =>
        span.shiftId !== shift.id &&
        span.date === window.date &&
        (Math.min(span.endMin, window.endMin) - Math.max(span.startMin, window.startMin)) * 2 >=
          length
    );
    if (!cover) continue;
    const index = keptSpans.findIndex((span) => span.shiftId === shift.id);
    if (index >= 0) keptSpans.splice(index, 1);
    plan.update = plan.update.filter((u) => u.shiftId !== shift.id);
    plan.edges = plan.edges.filter((e) => e.shiftId !== shift.id);
    plan.staffing = plan.staffing.filter((c) => c.shiftId !== shift.id);
    plan.flag = plan.flag.filter((f) => f.shiftId !== shift.id);
    plan.clearFlag = plan.clearFlag.filter((id) => id !== shift.id);
    if (shift.status === 'active') {
      plan.cancel.push({ shiftId: shift.id, reason: 'Already covered by another shift' });
    }
  }
  for (const window of unmatched) {
    const length = window.endMin - window.startMin;
    const covered = keptSpans.some(
      (span) =>
        span.date === window.date &&
        (Math.min(span.endMin, window.endMin) - Math.max(span.startMin, window.startMin)) * 2 >=
          length
    );
    if (covered) continue;
    plan.create.push(window);
    keptSpans.push({ date: window.date, startMin: window.startMin, endMin: window.endMin });
  }

  return plan;
}
