// Labor measures for the business overview: the completed weeks behind it, and
// coverage-window hours for the cost-per-open-hour metric. Pure functions,
// pinned down in insights.test.ts.

import { addDays, assignmentHours, weekStartOf } from './hours';
import type { ShiftRow } from './types';
import { DEFAULT_WINDOW_OPTIONS } from './windows';

/** Mondays of the last `count` COMPLETED Mon–Sun weeks (current week excluded). */
export function completedWeekStarts(today: string, count = 8): string[] {
  const thisWeek = weekStartOf(today);
  return Array.from({ length: count }, (_, i) => addDays(thisWeek, -7 * (count - i)));
}

/**
 * Customer-facing (revenue-generating) hours per day, keyed by shift_date — the
 * denominator for "labor cost per open hour", which tells you the revenue
 * per open hour needed to break even on labor.
 *
 * Only Momence-synced shifts count: all sessions live in Momence, and
 * manual shifts are maintenance/other non-revenue work — they contribute 0
 * open hours (their labor still lands in the cost numerator, where it
 * belongs). Synced windows include staff-only padding (deriveCoverageWindows
 * pads leadMin before the first session and closeMin after the last), so
 * each is trimmed back to first-session-start → last-session-end and floored
 * at zero. Deliberately NOT × staff_needed: it measures hours customers can
 * be paying, not demanded staff-hours. Callers re-bucket the days into weeks
 * or months.
 */
export function openHoursByDay(
  shifts: Array<Pick<ShiftRow, 'shift_date' | 'starts_at' | 'ends_at' | 'status' | 'source'>>
): Record<string, number> {
  const padHours = (DEFAULT_WINDOW_OPTIONS.leadMin + DEFAULT_WINDOW_OPTIONS.closeMin) / 60;
  const hours: Record<string, number> = {};
  for (const shift of shifts) {
    if (shift.status !== 'active' || shift.source !== 'momence') continue;
    const open = Math.max(0, assignmentHours(shift.starts_at, shift.ends_at) - padHours);
    hours[shift.shift_date] = (hours[shift.shift_date] ?? 0) + open;
  }
  return hours;
}
