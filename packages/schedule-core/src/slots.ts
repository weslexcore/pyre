// Shift slots: the shifts a regular week is staffed with, per weekday
// (/admin/schedule/opening-hours). On a date that has slots, the shift sync
// makes that day's shifts from them instead of padding the core hours:
// each slot is a coverage window with its own times, label and head count,
// any coverage event that falls wholly inside a slot is covered by it, and
// whatever falls outside every slot (a Momence special event, a one-off open
// event) still gets a padded window of its own. Pure functions; the reads
// live in apps/integrations lib/schedule/core-hours.ts.

import { dayOfWeek, timeToMinutes } from './availability';
import type { ScheduleEvent } from './core-hours';
import { formatClock, normalizeTime, parseDayOfWeek } from './core-hours';
import { addDays } from './hours';
import {
  type CoverageEvent,
  type CoverageWindow,
  DEFAULT_WINDOW_OPTIONS,
  labelForWindow,
  deriveCoverageWindows,
  MAX_SHIFT_MIN,
  type WindowOptions,
} from './windows';

export interface ShiftSlot {
  id: string;
  /** 0 = Sunday .. 6 = Saturday. */
  dayOfWeek: number;
  label: string;
  /** HH:MM, local wall-clock. */
  startsAt: string;
  endsAt: string;
  staffNeeded: number;
  /** Someone on its shifts must be able to lead (leads.ts). */
  needsShiftLead: boolean;
  notes: string | null;
  /** Inclusive YYYY-MM-DD bounds; null = open-ended. */
  startsOn: string | null;
  endsOn: string | null;
  /** Who usually works it, in order (staff ids). */
  regularStaffIds: string[];
}

/** The ref a slot's shift carries for one date (shifts.momence_session_ids). */
export function slotRefId(slotId: string, date: string): string {
  return `${slotId}@${date}`;
}

/** The slot id behind a shift's refs, if the shift was made from a slot. */
export function slotIdOfRefs(refs: Array<{ type: string; id: number | string }>): string | null {
  const ref = refs.find((r) => r.type === 'slot');
  return ref ? String(ref.id).split('@')[0] : null;
}

function slotAppliesOn(slot: ShiftSlot, date: string): boolean {
  if (dayOfWeek(date) !== slot.dayOfWeek) return false;
  if (slot.startsOn && date < slot.startsOn) return false;
  if (slot.endsOn && date > slot.endsOn) return false;
  return true;
}

/** Minutes of [aStart, aEnd) inside [bStart, bEnd). */
function overlapMin(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

/**
 * The slots that run on a date: matching weekday and bounds, less any a
 * closure takes away (all of them when it is all day; otherwise those it
 * covers more than half of).
 */
export function slotsOn(slots: ShiftSlot[], events: ScheduleEvent[], date: string): ShiftSlot[] {
  const closures = events.filter((e) => e.kind === 'closed' && e.date === date);
  if (closures.some((c) => c.startsAt === null)) return [];
  return slots
    .filter((slot) => slotAppliesOn(slot, date))
    .filter((slot) => {
      const start = timeToMinutes(slot.startsAt);
      const end = timeToMinutes(slot.endsAt);
      const closed = closures.reduce(
        (sum, c) =>
          sum +
          overlapMin(start, end, timeToMinutes(c.startsAt ?? '00:00'), timeToMinutes(c.endsAt ?? '00:00')),
        0
      );
      return closed * 2 <= end - start;
    })
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

/**
 * Every coverage window from `from` to `to`: slot windows on days with slots
 * (absorbing the events wholly inside them), padded windows for everything
 * else. Core hours spans (kind 'hours') are dropped on a day with slots — the
 * slots are that day's shifts.
 */
export function buildCoverageWindows(
  events: CoverageEvent[],
  slots: ShiftSlot[],
  scheduleEvents: ScheduleEvent[],
  from: string,
  to: string,
  options: WindowOptions = DEFAULT_WINDOW_OPTIONS
): CoverageWindow[] {
  const slotWindows: CoverageWindow[] = [];
  const loose: CoverageEvent[] = [];
  const slotsByDate = new Map<string, ShiftSlot[]>();
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const daySlots = slotsOn(slots, scheduleEvents, date);
    if (daySlots.length > 0) slotsByDate.set(date, daySlots);
  }

  const absorbed = new Map<string, CoverageEvent[]>();
  for (const event of events) {
    const daySlots = slotsByDate.get(event.date);
    if (!daySlots) {
      loose.push(event);
      continue;
    }
    if (event.kind === 'hours') continue;
    // Any overlap puts a session on the slot (the one it overlaps most): the
    // slot is that time's shift, and a second padded shift on top of it is
    // a duplicate, not extra cover.
    let home: ShiftSlot | null = null;
    let best = 0;
    for (const s of daySlots) {
      const overlap = overlapMin(
        event.startMin,
        event.endMin,
        timeToMinutes(s.startsAt),
        timeToMinutes(s.endsAt)
      );
      if (overlap > best) {
        best = overlap;
        home = s;
      }
    }
    if (!home) {
      loose.push(event);
      continue;
    }
    const key = slotRefId(home.id, event.date);
    absorbed.set(key, [...(absorbed.get(key) ?? []), event]);
  }

  for (const [date, daySlots] of slotsByDate) {
    for (const slot of daySlots) {
      const key = slotRefId(slot.id, date);
      const inside = absorbed.get(key) ?? [];
      const titles = [...new Set(inside.map((e) => e.title))];
      slotWindows.push({
        date,
        startMin: timeToMinutes(slot.startsAt),
        endMin: timeToMinutes(slot.endsAt),
        label: slot.label,
        staffNeeded: slot.staffNeeded,
        staffNeededOverride: slot.staffNeeded,
        needsShiftLead: slot.needsShiftLead,
        sessionRefs: [
          { type: 'slot', id: key },
          ...inside.map((e) => ({ type: e.kind, id: e.id })),
        ],
        // A slot's own times are everyone's default hours.
        sessionsStartMin: null,
        sessionsEndMin: null,
        titles,
        tags: [...new Set(inside.flatMap((e) => e.tags ?? []))],
        slotId: slot.id,
        slotNotes: slot.notes,
      });
    }
  }

  // A session outside every slot still gets a padded shift, but the padding
  // stops at a slot's edge: the slot's crew is already there.
  const padded = deriveCoverageWindows(loose, options).flatMap((window) => {
    const daySlots = slotsByDate.get(window.date);
    return daySlots ? clipAroundSlots(window, daySlots, loose) : [window];
  });

  return [...slotWindows, ...padded].sort(
    (a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin
  );
}

/**
 * Cut a padded window around the slots on its day. Each remaining piece keeps
 * the sessions that overlap it, and a piece with none is dropped. A cut edge
 * is nobody's arrival or departure, so its session edge clears.
 */
function clipAroundSlots(
  window: CoverageWindow,
  daySlots: ShiftSlot[],
  events: CoverageEvent[]
): CoverageWindow[] {
  let pieces = [{ startMin: window.startMin, endMin: window.endMin }];
  for (const slot of daySlots) {
    const s = timeToMinutes(slot.startsAt);
    const e = timeToMinutes(slot.endsAt);
    pieces = pieces.flatMap((p) => {
      if (e <= p.startMin || s >= p.endMin) return [p];
      return [
        ...(s > p.startMin ? [{ startMin: p.startMin, endMin: s }] : []),
        ...(e < p.endMin ? [{ startMin: e, endMin: p.endMin }] : []),
      ];
    });
  }
  if (pieces.length === 1 && pieces[0].startMin === window.startMin && pieces[0].endMin === window.endMin) {
    return [window];
  }
  const refKeys = new Set(window.sessionRefs.map((r) => `${r.type}:${r.id}`));
  const own = events.filter((e) => e.date === window.date && refKeys.has(`${e.kind}:${e.id}`));
  const out: CoverageWindow[] = [];
  for (const piece of pieces) {
    const inside = own.filter((e) => overlapMin(e.startMin, e.endMin, piece.startMin, piece.endMin) > 0);
    if (inside.length === 0) continue;
    out.push({
      ...window,
      startMin: piece.startMin,
      endMin: piece.endMin,
      label: labelForWindow(piece.startMin, piece.endMin),
      sessionRefs: inside.map((e) => ({ type: e.kind, id: e.id })),
      sessionsStartMin: piece.startMin === window.startMin ? window.sessionsStartMin : null,
      sessionsEndMin: piece.endMin === window.endMin ? window.sessionsEndMin : null,
      titles: [...new Set(inside.map((e) => e.title))],
      tags: [...new Set(inside.flatMap((e) => e.tags ?? []))],
    });
  }
  return out;
}

/** A slot from an API body (camelCase), or the error to show. */
export function parseShiftSlotInput(raw: unknown): Omit<ShiftSlot, 'id'> | string {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const day = parseDayOfWeek(body.dayOfWeek);
  if (day === null) return 'dayOfWeek must be 0 (Sunday) to 6 (Saturday) or a day name';
  const label = typeof body.label === 'string' ? body.label.trim() : '';
  if (!label || label.length > 40) return 'label must be 1–40 characters';
  const startsAt = normalizeTime(body.startsAt);
  const endsAt = normalizeTime(body.endsAt);
  if (!startsAt || !endsAt) return 'startsAt and endsAt must be times as HH:MM (24-hour)';
  const length = timeToMinutes(endsAt) - timeToMinutes(startsAt);
  if (length <= 0) return 'endsAt must be after startsAt';
  if (length > MAX_SHIFT_MIN) return `A shift runs at most ${MAX_SHIFT_MIN / 60} hours; make it two slots`;
  const staffNeeded = body.staffNeeded === undefined ? 2 : Number(body.staffNeeded);
  if (!Number.isInteger(staffNeeded) || staffNeeded < 0 || staffNeeded > 20) {
    return 'staffNeeded must be a whole number from 0 to 20';
  }
  const needsShiftLead = body.needsShiftLead ?? true;
  if (typeof needsShiftLead !== 'boolean') return 'needsShiftLead must be true or false';
  let notes: string | null = null;
  if (body.notes !== undefined && body.notes !== null) {
    if (typeof body.notes !== 'string') return 'notes must be text';
    if (body.notes.trim().length > 500) return 'notes must be 500 characters or fewer';
    notes = body.notes.trim() || null;
  }
  const date = (value: unknown, field: string): string | null | Error => {
    if (value === undefined || value === null || value === '') return null;
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? value
      : new Error(`${field} must be a YYYY-MM-DD date`);
  };
  const startsOn = date(body.startsOn, 'startsOn');
  if (startsOn instanceof Error) return startsOn.message;
  const endsOn = date(body.endsOn, 'endsOn');
  if (endsOn instanceof Error) return endsOn.message;
  if (startsOn && endsOn && endsOn < startsOn) return 'endsOn must be on or after startsOn';
  const regulars = body.regularStaffIds === undefined ? [] : body.regularStaffIds;
  if (!Array.isArray(regulars) || regulars.length > 12 || !regulars.every((r) => typeof r === 'string')) {
    return 'regularStaffIds must be a list of at most 12 staff ids';
  }
  return {
    dayOfWeek: day,
    label,
    startsAt,
    endsAt,
    staffNeeded,
    needsShiftLead,
    notes,
    startsOn,
    endsOn,
    regularStaffIds: [...new Set(regulars as string[])],
  };
}

/** "Thu Morning 6:30am–12:30pm (6h), needs 2, usually Sarah, Omar". */
export function describeShiftSlot(slot: ShiftSlot, names: Record<string, string> = {}): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const hours = (timeToMinutes(slot.endsAt) - timeToMinutes(slot.startsAt)) / 60;
  const regulars = slot.regularStaffIds.map((id) => names[id] ?? 'someone');
  const bounds =
    slot.startsOn || slot.endsOn ? ` (${slot.startsOn ?? '…'} to ${slot.endsOn ?? '…'})` : '';
  return `${days[slot.dayOfWeek]} ${slot.label} ${formatClock(slot.startsAt)}–${formatClock(slot.endsAt)} (${Number.isInteger(hours) ? hours : hours.toFixed(1)}h), needs ${slot.staffNeeded}${slot.needsShiftLead ? '' : ', no shift lead needed'}${regulars.length ? `, usually ${regulars.join(', ')}` : ''}${bounds}`;
}
