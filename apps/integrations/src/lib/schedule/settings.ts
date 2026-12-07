// Admin settings for the staff schedule, backed by the schedule_settings
// table (see the shift_requests_and_leads and shift_arrival_departure
// migrations): on/off switches for the employee-facing actions, how long
// before the first session staff arrive and after the last one they leave,
// and how many days from each Monday the schedule is set in stone.
// Same shape as the email gate: DB rows as source of truth, a ~30s in-process
// cache, explicit invalidation from the mutation route. A missing row (or an
// unreachable DB) reads as enabled / the built-in minutes — the switches gate
// convenience features, and the mutations they guard re-check at request time
// anyway.

import {
  CONFIRMED_HORIZON_DAYS,
  DEFAULT_ARRIVE_BEFORE_MIN,
  DEFAULT_LEAVE_AFTER_MIN,
  DEFAULT_PLANNING_HORIZON_DAYS,
  DEFAULT_STAFF_NEEDED,
  isValidConfirmedHorizonDays,
  isValidPlanningHorizonDays,
  MAX_SHIFT_BUFFER_MIN,
  type ShiftBufferSettings,
} from '@pyre/schedule-core';
import { getDb } from '../db';

export const SCHEDULE_SETTING_KEYS = ['shift_requests', 'sub_requests', 'hours_changes'] as const;
export type ScheduleSettingKey = (typeof SCHEDULE_SETTING_KEYS)[number];

/** The minute-count settings: when staff arrive and leave, from the sessions. */
export const SCHEDULE_MINUTE_SETTING_KEYS = ['arrive_before_min', 'leave_after_min'] as const;
export type ScheduleMinuteSettingKey = (typeof SCHEDULE_MINUTE_SETTING_KEYS)[number];

/**
 * The day-count settings: how far ahead each Monday locks the schedule, and
 * how far ahead the sync plans shifts from Momence and the opening hours.
 */
export const SCHEDULE_DAY_SETTING_KEYS = [
  'confirmed_horizon_days',
  'planning_horizon_days',
] as const;
export type ScheduleDaySettingKey = (typeof SCHEDULE_DAY_SETTING_KEYS)[number];

/** The head-count settings: people on a shift that doesn't carry its own count. */
export const SCHEDULE_COUNT_SETTING_KEYS = ['default_staff_needed'] as const;
export type ScheduleCountSettingKey = (typeof SCHEDULE_COUNT_SETTING_KEYS)[number];

/** Bounds of a head count, as on a shift (shifts.staff_needed). */
export const MAX_DEFAULT_STAFF_NEEDED = 20;

export interface ScheduleSettings extends ShiftBufferSettings {
  /** Employees may request open shifts (manager approval creates the assignment). */
  shiftRequestsEnabled: boolean;
  /** Employees may request a sub for a shift they're assigned to. */
  subRequestsEnabled: boolean;
  /** Employees may ask to change their own hours on a shift (a manager approves). */
  hoursChangesEnabled: boolean;
  /** Days from each Monday the schedule is set in stone; later dates are tentative. */
  confirmedHorizonDays: number;
  /** Days ahead the shift sync creates shifts (Momence and opening hours). */
  planningHorizonDays: number;
  /**
   * People on a shift the sync makes that has no count of its own: padded
   * from opening hours on a day without slots, or from Momence sessions
   * outside every slot. Slots and one-off open days carry their own.
   */
  defaultStaffNeeded: number;
}

interface SettingRow {
  enabled: boolean | null;
  minutes: number | null;
  days: number | null;
  count: number | null;
}

const CACHE_TTL_MS = 30_000;
let cache: { rows: Record<string, SettingRow>; at: number } | null = null;

export function invalidateScheduleSettingsCache(): void {
  cache = null;
}

async function loadRows(): Promise<Record<string, SettingRow> | null> {
  const db = getDb();
  if (!db) return null;

  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.rows;

  const { data, error } = await db
    .from('schedule_settings')
    .select('key, enabled, minutes, days, count');
  if (error) {
    console.error('[schedule-settings] fetch failed:', error.message);
    // A stale snapshot beats flapping to defaults mid-flight.
    return cache?.rows ?? null;
  }

  const rows = Object.fromEntries(
    (data as Array<SettingRow & { key: string }>).map((r) => [
      r.key,
      { enabled: r.enabled, minutes: r.minutes, days: r.days, count: r.count },
    ])
  );
  cache = { rows, at: Date.now() };
  return rows;
}

export async function getScheduleSettings(): Promise<ScheduleSettings> {
  const rows = (await loadRows()) ?? {};
  return {
    shiftRequestsEnabled: rows.shift_requests?.enabled ?? true,
    subRequestsEnabled: rows.sub_requests?.enabled ?? true,
    hoursChangesEnabled: rows.hours_changes?.enabled ?? true,
    arriveBeforeMin: rows.arrive_before_min?.minutes ?? DEFAULT_ARRIVE_BEFORE_MIN,
    leaveAfterMin: rows.leave_after_min?.minutes ?? DEFAULT_LEAVE_AFTER_MIN,
    confirmedHorizonDays: rows.confirmed_horizon_days?.days ?? CONFIRMED_HORIZON_DAYS,
    planningHorizonDays: rows.planning_horizon_days?.days ?? DEFAULT_PLANNING_HORIZON_DAYS,
    defaultStaffNeeded: rows.default_staff_needed?.count ?? DEFAULT_STAFF_NEEDED,
  };
}

/** Just the commitment horizon, for anything that only needs the tentative boundary. */
export async function getConfirmedHorizonDays(): Promise<number> {
  return (await getScheduleSettings()).confirmedHorizonDays;
}

/** Just the arrive-before / leave-after minutes, for defaulting a new assignment's hours. */
export async function getShiftBufferSettings(): Promise<ShiftBufferSettings> {
  const { arriveBeforeMin, leaveAfterMin } = await getScheduleSettings();
  return { arriveBeforeMin, leaveAfterMin };
}

/** A minute setting's value if it's a whole number of minutes in range, else null. */
export function parseSettingMinutes(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_SHIFT_BUFFER_MIN
    ? value
    : null;
}

/** A day setting's value if it's a whole number of days in that setting's range, else null. */
export function parseSettingDays(key: ScheduleDaySettingKey, value: unknown): number | null {
  if (key === 'planning_horizon_days') return isValidPlanningHorizonDays(value) ? value : null;
  return isValidConfirmedHorizonDays(value) ? value : null;
}

export async function setScheduleSetting(
  key: ScheduleSettingKey,
  enabled: boolean,
  updatedBy: string | null
): Promise<{ error: string | null }> {
  const db = getDb();
  if (!db) return { error: 'Storage unavailable' };

  const { error } = await db
    .from('schedule_settings')
    .upsert({ key, enabled, updated_by: updatedBy }, { onConflict: 'key' });
  if (error) return { error: error.message };

  invalidateScheduleSettingsCache();
  return { error: null };
}

/**
 * Save a minute setting. Only ever read when someone is next added to a
 * shift — hours already on the board keep what they were given.
 */
export async function setScheduleMinuteSetting(
  key: ScheduleMinuteSettingKey,
  minutes: number,
  updatedBy: string | null
): Promise<{ error: string | null }> {
  const db = getDb();
  if (!db) return { error: 'Storage unavailable' };

  const { error } = await db
    .from('schedule_settings')
    .upsert({ key, minutes, enabled: null, updated_by: updatedBy }, { onConflict: 'key' });
  if (error) return { error: error.message };

  invalidateScheduleSettingsCache();
  return { error: null };
}

/**
 * Save a day setting. The commitment horizon is purely a display boundary;
 * the planning horizon takes effect on the next sync run.
 */
export async function setScheduleDaySetting(
  key: ScheduleDaySettingKey,
  days: number,
  updatedBy: string | null
): Promise<{ error: string | null }> {
  const db = getDb();
  if (!db) return { error: 'Storage unavailable' };

  const { error } = await db
    .from('schedule_settings')
    .upsert(
      { key, days, enabled: null, minutes: null, updated_by: updatedBy },
      { onConflict: 'key' }
    );
  if (error) return { error: error.message };

  invalidateScheduleSettingsCache();
  return { error: null };
}

/** A head count if it's a whole number in range, else null. */
export function parseSettingCount(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_DEFAULT_STAFF_NEEDED
    ? value
    : null;
}

/** Save a head-count setting. The next sync applies it to the shifts it maintains. */
export async function setScheduleCountSetting(
  key: ScheduleCountSettingKey,
  count: number,
  updatedBy: string | null
): Promise<{ error: string | null }> {
  const db = getDb();
  if (!db) return { error: 'Storage unavailable' };

  const { error } = await db
    .from('schedule_settings')
    .upsert(
      { key, count, enabled: null, minutes: null, days: null, updated_by: updatedBy },
      { onConflict: 'key' }
    );
  if (error) return { error: error.message };

  invalidateScheduleSettingsCache();
  return { error: null };
}
