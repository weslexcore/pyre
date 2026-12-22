// The shift chips on the /admin directory: the soonest shift still ahead of
// the ET clock — the viewer's own (staffId given), or the next one on the
// schedule regardless of who's on it (admins) — and the viewer's set shifts
// from the current week onward (tentative ones, past the commitment horizon
// and not confirmed by hand, are left out). Read-only; drafts and cancelled
// shifts never count. The
// chips are decorative, so every failure path returns null rather than
// surfacing an error on the admin home.

import type { LocalWallClock } from '@pyre/schedule-core';
import {
  CONFIRMED_HORIZON_DAYS,
  isTentativeShift,
  timeToMinutes,
  utcToEastern,
  weekStartOf,
} from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ShiftAssignmentRow, ShiftRow } from '@/lib/db';

export interface NextShift {
  shift: ShiftRow;
  /** Non-draft assignments on the shift, in starts_at order. */
  assignments: ShiftAssignmentRow[];
  /** On today's ET date — the shift may already be in progress. */
  isToday: boolean;
  /** Started and not yet ended on the ET clock: the shift is live right now. */
  isInSession: boolean;
}

/**
 * A shift stays "upcoming" until it ends: today's in-progress shift is the
 * one the viewer most needs to see.
 */
export function isUpcoming(
  shift: Pick<ShiftRow, 'shift_date' | 'ends_at'>,
  now: LocalWallClock
): boolean {
  if (shift.shift_date > now.date) return true;
  return shift.shift_date === now.date && timeToMinutes(shift.ends_at) > now.minutes;
}

/** Today's shift whose window contains the ET clock — live right now. */
export function isInSession(
  shift: Pick<ShiftRow, 'shift_date' | 'starts_at' | 'ends_at'>,
  now: LocalWallClock
): boolean {
  return (
    shift.shift_date === now.date &&
    timeToMinutes(shift.starts_at) <= now.minutes &&
    timeToMinutes(shift.ends_at) > now.minutes
  );
}

// Plenty for the schedule's ~2-week commitment horizon plus any working plan
// beyond it; the ordered query means the first upcoming hit is the answer.
const CANDIDATE_LIMIT = 200;

/**
 * Next non-cancelled, non-draft shift on/after now (ET). With `staffId`, the
 * next shift that person is assigned to; without, the next shift overall.
 */
export async function getNextUpcomingShift(
  db: SupabaseClient,
  staffId?: string
): Promise<NextShift | null> {
  const now = utcToEastern(new Date().toISOString());

  const { data: shiftRows, error } = await db
    .from('shifts')
    .select('*')
    .eq('is_draft', false)
    .eq('status', 'active')
    .gte('shift_date', now.date)
    .order('shift_date')
    .order('starts_at')
    .limit(CANDIDATE_LIMIT);
  if (error) return null;

  // Today's already-ended shifts survive the date filter; drop them here.
  const candidates = ((shiftRows ?? []) as ShiftRow[]).filter((s) => isUpcoming(s, now));
  if (candidates.length === 0) return null;

  if (!staffId) {
    const shift = candidates[0];
    const { data: assignments, error: aError } = await db
      .from('shift_assignments')
      .select('*')
      .eq('shift_id', shift.id)
      .eq('is_draft', false)
      .order('starts_at');
    if (aError) return null;
    return {
      shift,
      assignments: (assignments ?? []) as ShiftAssignmentRow[],
      isToday: shift.shift_date === now.date,
      isInSession: isInSession(shift, now),
    };
  }

  const { data: mine, error: mError } = await db
    .from('shift_assignments')
    .select('*')
    .eq('staff_id', staffId)
    .eq('is_draft', false)
    .in(
      'shift_id',
      candidates.map((s) => s.id)
    )
    .order('starts_at');
  if (mError) return null;

  const byShift = new Map<string, ShiftAssignmentRow[]>();
  for (const assignment of (mine ?? []) as ShiftAssignmentRow[]) {
    const list = byShift.get(assignment.shift_id) ?? [];
    list.push(assignment);
    byShift.set(assignment.shift_id, list);
  }
  const shift = candidates.find((s) => byShift.has(s.id));
  if (!shift) return null;
  return {
    shift,
    assignments: byShift.get(shift.id) ?? [],
    isToday: shift.shift_date === now.date,
    isInSession: isInSession(shift, now),
  };
}

export interface WeekShift {
  shift: ShiftRow;
  /** The viewer's non-draft assignments on the shift, in starts_at order. */
  assignments: ShiftAssignmentRow[];
  isToday: boolean;
  isInSession: boolean;
  /** Already ended on the ET clock — shown, but dimmed. */
  isPast: boolean;
}

/**
 * The viewer's set shifts, in date/start order, each with the assignments
 * that put them there. Tentative shifts (beyond the commitment horizon and
 * not confirmed by hand) are dropped: they may still move. Pure — the query
 * lives in getSetShifts.
 */
export function pickWeekShifts(
  shifts: ShiftRow[],
  assignments: ShiftAssignmentRow[],
  now: LocalWallClock,
  horizonDays: number = CONFIRMED_HORIZON_DAYS
): WeekShift[] {
  const byShift = new Map<string, ShiftAssignmentRow[]>();
  for (const assignment of assignments) {
    const list = byShift.get(assignment.shift_id) ?? [];
    list.push(assignment);
    byShift.set(assignment.shift_id, list);
  }
  return shifts
    .filter((s) => byShift.has(s.id) && !isTentativeShift(s, now.date, horizonDays))
    .sort(
      (a, b) =>
        a.shift_date.localeCompare(b.shift_date) ||
        timeToMinutes(a.starts_at) - timeToMinutes(b.starts_at)
    )
    .map((shift) => ({
      shift,
      assignments: (byShift.get(shift.id) ?? []).sort(
        (a, b) => timeToMinutes(a.starts_at) - timeToMinutes(b.starts_at)
      ),
      isToday: shift.shift_date === now.date,
      isInSession: isInSession(shift, now),
      isPast: !isUpcoming(shift, now),
    }));
}

/**
 * Every non-cancelled, non-draft, set shift `staffId` is on from the start
 * of the current ET week (Monday) onward, this week's past ones included.
 * Null on any failure — like the next-shift chip, this is a convenience on
 * the admin home.
 */
export async function getSetShifts(
  db: SupabaseClient,
  staffId: string,
  horizonDays: number = CONFIRMED_HORIZON_DAYS
): Promise<WeekShift[] | null> {
  const now = utcToEastern(new Date().toISOString());
  const weekStart = weekStartOf(now.date);

  const { data: shiftRows, error } = await db
    .from('shifts')
    .select('*')
    .eq('is_draft', false)
    .eq('status', 'active')
    .gte('shift_date', weekStart)
    .order('shift_date')
    .order('starts_at')
    .limit(CANDIDATE_LIMIT);
  if (error) return null;
  const shifts = (shiftRows ?? []) as ShiftRow[];
  if (shifts.length === 0) return [];

  const { data: mine, error: mError } = await db
    .from('shift_assignments')
    .select('*')
    .eq('staff_id', staffId)
    .eq('is_draft', false)
    .in(
      'shift_id',
      shifts.map((s) => s.id)
    );
  if (mError) return null;

  return pickWeekShifts(shifts, (mine ?? []) as ShiftAssignmentRow[], now, horizonDays);
}

export interface OnCallNow {
  shift: ShiftRow;
  /** Who the crew calls for this shift; null when nobody is on call. */
  onCallStaffId: string | null;
  isToday: boolean;
  isInSession: boolean;
}

/**
 * The shifts whose on-call person the admin home shows: every shift live
 * right now (overlapping windows can each have their own), or — between
 * shifts — just the next one ahead. Pure; the query lives in getOnCallNow.
 */
export function pickOnCallShifts(shifts: ShiftRow[], now: LocalWallClock): OnCallNow[] {
  const upcoming = shifts
    .filter((s) => s.status === 'active' && !s.is_draft && isUpcoming(s, now))
    .sort(
      (a, b) =>
        a.shift_date.localeCompare(b.shift_date) ||
        timeToMinutes(a.starts_at) - timeToMinutes(b.starts_at)
    );
  const live = upcoming.filter((s) => isInSession(s, now));
  return (live.length > 0 ? live : upcoming.slice(0, 1)).map((shift) => ({
    shift,
    onCallStaffId: shift.on_call_staff_id,
    isToday: shift.shift_date === now.date,
    isInSession: isInSession(shift, now),
  }));
}

/**
 * Who to reach for the shift happening now (or the next one), for everyone on
 * the admin home. Null on any failure — a convenience, like the chips above.
 */
export async function getOnCallNow(db: SupabaseClient): Promise<OnCallNow[] | null> {
  const now = utcToEastern(new Date().toISOString());
  const { data, error } = await db
    .from('shifts')
    .select('*')
    .eq('is_draft', false)
    .eq('status', 'active')
    .gte('shift_date', now.date)
    .order('shift_date')
    .order('starts_at')
    .limit(CANDIDATE_LIMIT);
  if (error) return null;
  return pickOnCallShifts((data ?? []) as ShiftRow[], now);
}
