// Admin schedule settings — the employee-facing action toggles (shift
// requests, "unable to work") and when staff arrive before the first session
// and leave after the last, and how many days from each Monday the schedule
// is set in stone — the schedule_settings table behind
// lib/schedule/settings.ts. Admin-only: these change what every employee can
// do, so they sit above the schedule:manage capability.

import {
  MAX_CONFIRMED_HORIZON_DAYS,
  MAX_PLANNING_HORIZON_DAYS,
  MAX_SHIFT_BUFFER_MIN,
  MIN_CONFIRMED_HORIZON_DAYS,
  MIN_PLANNING_HORIZON_DAYS,
} from '@pyre/schedule-core';
import type { APIRoute } from 'astro';
import { assertSameOrigin, requireAdmin } from '@/lib/auth/admin';
import { json } from '@/lib/http/route';
import { actorFromGate } from '@/lib/schedule/change-log';
import {
  getScheduleSettings,
  MAX_DEFAULT_STAFF_NEEDED,
  parseSettingCount,
  parseSettingDays,
  parseSettingMinutes,
  SCHEDULE_COUNT_SETTING_KEYS,
  SCHEDULE_DAY_SETTING_KEYS,
  SCHEDULE_MINUTE_SETTING_KEYS,
  SCHEDULE_SETTING_KEYS,
  type ScheduleCountSettingKey,
  type ScheduleDaySettingKey,
  type ScheduleMinuteSettingKey,
  type ScheduleSettingKey,
  setScheduleCountSetting,
  setScheduleDaySetting,
  setScheduleMinuteSetting,
  setScheduleSetting,
} from '@/lib/schedule/settings';
import { syncShifts } from '@/lib/schedule/sync';

export const prerender = false;

export const GET: APIRoute = async ({ cookies }) => {
  const gate = await requireAdmin(cookies);
  if (gate instanceof Response) return gate;

  return json({ settings: await getScheduleSettings() });
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const gate = await requireAdmin(cookies);
  if (gate instanceof Response) return gate;
  const crossOrigin = assertSameOrigin(request);
  if (crossOrigin) return crossOrigin;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const key = body.key;
  const updatedBy = (gate.user.email ?? '').toLowerCase() || null;

  if (
    typeof key === 'string' &&
    (SCHEDULE_MINUTE_SETTING_KEYS as readonly string[]).includes(key)
  ) {
    const minutes = parseSettingMinutes(body.minutes);
    if (minutes === null) {
      return json(
        { error: `minutes must be a whole number from 0 to ${MAX_SHIFT_BUFFER_MIN}` },
        400
      );
    }
    const { error } = await setScheduleMinuteSetting(
      key as ScheduleMinuteSettingKey,
      minutes,
      updatedBy
    );
    if (error) return json({ error }, 500);
    return json({ settings: await getScheduleSettings() });
  }

  if (typeof key === 'string' && (SCHEDULE_DAY_SETTING_KEYS as readonly string[]).includes(key)) {
    const days = parseSettingDays(key as ScheduleDaySettingKey, body.days);
    if (days === null) {
      const [lo, hi] =
        key === 'planning_horizon_days'
          ? [MIN_PLANNING_HORIZON_DAYS, MAX_PLANNING_HORIZON_DAYS]
          : [MIN_CONFIRMED_HORIZON_DAYS, MAX_CONFIRMED_HORIZON_DAYS];
      return json({ error: `days must be a whole number from ${lo} to ${hi}` }, 400);
    }
    const { error } = await setScheduleDaySetting(key as ScheduleDaySettingKey, days, updatedBy);
    if (error) return json({ error }, 500);
    return json({ settings: await getScheduleSettings() });
  }

  if (typeof key === 'string' && (SCHEDULE_COUNT_SETTING_KEYS as readonly string[]).includes(key)) {
    const count = parseSettingCount(body.count);
    if (count === null) {
      return json(
        { error: `count must be a whole number from 0 to ${MAX_DEFAULT_STAFF_NEEDED}` },
        400
      );
    }
    const { error } = await setScheduleCountSetting(
      key as ScheduleCountSettingKey,
      count,
      updatedBy
    );
    if (error) return json({ error }, 500);
    // Re-plan straight away so the board's counts follow the new default.
    let sync: { staffingUpdated: number } | { error: string };
    try {
      sync = {
        staffingUpdated: (await syncShifts({ actor: actorFromGate(gate) })).staffingUpdated,
      };
    } catch (e) {
      sync = { error: e instanceof Error ? e.message : 'Sync failed' };
    }
    return json({ settings: await getScheduleSettings(), sync });
  }

  if (typeof key !== 'string' || !(SCHEDULE_SETTING_KEYS as readonly string[]).includes(key)) {
    const keys = [
      ...SCHEDULE_SETTING_KEYS,
      ...SCHEDULE_MINUTE_SETTING_KEYS,
      ...SCHEDULE_DAY_SETTING_KEYS,
      ...SCHEDULE_COUNT_SETTING_KEYS,
    ];
    return json({ error: `key must be one of: ${keys.join(', ')}` }, 400);
  }
  if (typeof body.enabled !== 'boolean') {
    return json({ error: 'enabled must be a boolean' }, 400);
  }

  const { error } = await setScheduleSetting(key as ScheduleSettingKey, body.enabled, updatedBy);
  if (error) return json({ error }, 500);

  return json({ settings: await getScheduleSettings() });
};
