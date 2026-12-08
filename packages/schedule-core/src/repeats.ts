// Repeating special days: a schedule_events row with a repeat ("Payday every
// two weeks", "closed every Dec 25", "inventory count on the 1st") expanded
// into the dates it lands on. The shift sync, the board and the calendar
// feed all work from the expanded dates; a row without a repeat is its one
// date. Pure; nothing here touches a clock or a time zone.

import type { EventRepeat, ScheduleEvent } from './core-hours';
import { addDays } from './hours';
import { adjustPayday } from './payday';

const DAY_MS = 86_400_000;

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function ymd(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * The nominal dates a repeat produces between `from` and `to` (inclusive),
 * before the business-day rule moves any. Starts at the event's own date.
 */
function nominalDates(start: string, repeat: EventRepeat, from: string, to: string): string[] {
  const out: string[] = [];
  const first = from > start ? from : start;
  const last = repeat.until && repeat.until < to ? repeat.until : to;
  if (first > last) return out;

  if (repeat.unit === 'week') {
    const step = 7 * repeat.every;
    const skip = Math.max(0, Math.ceil(daysBetween(start, first) / step));
    for (let date = addDays(start, skip * step); date <= last; date = addDays(date, step)) {
      out.push(date);
    }
    return out;
  }

  const startYear = Number(start.slice(0, 4));
  const startMonth = Number(start.slice(5, 7));
  const startDay = Number(start.slice(8, 10));

  if (repeat.unit === 'month') {
    const days = repeat.daysOfMonth.length ? repeat.daysOfMonth : [startDay];
    const lastYear = Number(last.slice(0, 4));
    const lastMonth = Number(last.slice(5, 7));
    for (let index = 0; ; index += repeat.every) {
      const total = startMonth - 1 + index;
      const year = startYear + Math.floor(total / 12);
      const month = (total % 12) + 1;
      if (year > lastYear || (year === lastYear && month > lastMonth)) break;
      for (const day of days) {
        const date = ymd(year, month, Math.min(day, daysInMonth(year, month)));
        if (date >= first && date <= last) out.push(date);
      }
    }
    return [...new Set(out)];
  }

  // Yearly: the start's month and day, Feb 29 falling back to the 28th.
  const lastYear = Number(last.slice(0, 4));
  for (let year = startYear; year <= lastYear; year += repeat.every) {
    const date = ymd(year, startMonth, Math.min(startDay, daysInMonth(year, startMonth)));
    if (date >= first && date <= last) out.push(date);
  }
  return out;
}

/** The dates one special day lands on between `from` and `to` (inclusive). */
export function occurrenceDates(
  event: Pick<ScheduleEvent, 'date' | 'repeat'>,
  from: string,
  to: string
): string[] {
  const repeat = event.repeat;
  if (!repeat) return event.date >= from && event.date <= to ? [event.date] : [];
  // Widen by a week each side so a date the business-day rule moves into
  // (or out of) the window is caught, then keep what lands inside.
  const moved = nominalDates(event.date, repeat, addDays(from, -7), addDays(to, 7)).map((d) =>
    adjustPayday(d, repeat.businessDayRule)
  );
  return [...new Set(moved)].filter((d) => d >= from && d <= to).sort();
}

/**
 * Every special day between `from` and `to` as one event per date it lands
 * on (the row's id kept, `date` set to that day), in date order.
 */
export function expandScheduleEvents(
  events: ScheduleEvent[],
  from: string,
  to: string
): ScheduleEvent[] {
  return events
    .flatMap((event) => occurrenceDates(event, from, to).map((date) => ({ ...event, date })))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.startsAt ?? '').localeCompare(b.startsAt ?? ''));
}

/** The next date a special day lands on, on or after `today`, or null. */
export function nextOccurrence(event: Pick<ScheduleEvent, 'date' | 'repeat'>, today: string): string | null {
  return occurrenceDates(event, today, addDays(today, 3 * 366))[0] ?? null;
}
