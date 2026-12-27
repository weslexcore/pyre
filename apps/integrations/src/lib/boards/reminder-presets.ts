// The reminder picker's quick picks: the three everyone gets, and the ones a
// person added for themselves (board_reminder_presets). Pure and client-safe.
//
// A pick is an amount of a unit from now. Minutes and hours count from the
// moment it is used; days and weeks land on a time of day, on the
// bathhouse's clock.

import { utcToEastern } from '@pyre/schedule-core';
import {
  DEFAULT_REMINDER_TIME,
  isReminderUnit,
  REMINDER_MAX_AHEAD_MS,
  type ReminderUnit,
  UNIT_MS,
  wallClockOf,
} from './reminder';

export const REMINDER_PRESETS_API = '/api/admin/reminder-presets';

/** How many one person can add. */
export const MAX_REMINDER_PRESETS = 12;

export interface ReminderPreset {
  amount: number;
  unit: ReminderUnit;
  /** 'HH:MM', Eastern, for days and weeks; null for minutes and hours. */
  time: string | null;
}

/** One a person added, with the id to remove it by. */
export interface SavedReminderPreset extends ReminderPreset {
  id: string;
}

export const BUILT_IN_PRESETS: readonly ReminderPreset[] = [
  { amount: 1, unit: 'hour', time: null },
  { amount: 1, unit: 'day', time: DEFAULT_REMINDER_TIME },
  { amount: 1, unit: 'week', time: DEFAULT_REMINDER_TIME },
];

/** Whether a pick of this unit lands on a time of day. */
export const unitTakesTime = (unit: ReminderUnit): boolean => unit === 'day' || unit === 'week';

/** "9 AM", "5:30 PM". */
function clockLabel(time: string): string {
  const [hours, minutes] = time.split(':').map(Number);
  const hour = hours % 12 || 12;
  return `${hour}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** "In 1 hour", "Tomorrow, 9 AM", "In 3 days, 5:30 PM". */
export function presetLabel({ amount, unit, time }: ReminderPreset): string {
  const when =
    unit === 'day' && amount === 1
      ? 'Tomorrow'
      : unit === 'week' && amount === 1
        ? 'In a week'
        : `In ${amount} ${unit}${amount === 1 ? '' : 's'}`;
  return time ? `${when}, ${clockLabel(time)}` : when;
}

/** The wall-clock time (Eastern) a pick means when used at `now`. */
export function presetAt({ amount, unit, time }: ReminderPreset, now: Date = new Date()): string {
  if (!time) return wallClockOf(new Date(now.getTime() + amount * UNIT_MS[unit]).toISOString());
  // Counted in calendar days from noon, so a clock change cannot shift the date.
  const today = utcToEastern(now.toISOString()).date;
  const noon = Date.parse(`${today}T12:00:00Z`);
  const day = new Date(noon + amount * UNIT_MS[unit]).toISOString().slice(0, 10);
  return `${day}T${time}`;
}

/** Read a pick from a request or a form, or say what is wrong with it. */
export function parsePreset(
  raw: Record<string, unknown>
): { ok: true; value: ReminderPreset } | { ok: false; error: string } {
  const { amount, unit } = raw;
  if (!isReminderUnit(unit)) return { ok: false, error: 'Pick minutes, hours, days, or weeks' };
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1 || amount > 999) {
    return { ok: false, error: 'Enter a whole number from 1 to 999' };
  }
  // A day short, so its time of day never carries it past the limit.
  if (amount * UNIT_MS[unit] > REMINDER_MAX_AHEAD_MS - UNIT_MS.day) {
    return { ok: false, error: 'A reminder can be set at most a year ahead' };
  }
  if (!unitTakesTime(unit)) return { ok: true, value: { amount, unit, time: null } };
  if (typeof raw.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(raw.time)) {
    return { ok: false, error: 'Enter a time of day' };
  }
  return { ok: true, value: { amount, unit, time: raw.time } };
}

export const samePreset = (a: ReminderPreset, b: ReminderPreset): boolean =>
  a.amount === b.amount && a.unit === b.unit && a.time === b.time;
