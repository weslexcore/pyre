// Overtime and special-day pay rules (see the overtime_and_holiday_pay
// migration): the single pay_settings row for weekly overtime, and the pay
// rules on special days (schedule_events.pay_mode / pay_value). The math is
// in @pyre/schedule-core pay.ts; this module only loads and saves.
// Server-only. Pay rules are payroll settings: edits are admin-only.

import {
  DEFAULT_OVERTIME_AFTER_HOURS,
  dayPayRulesOf,
  type OvertimeRule,
  type PayMode,
  type PayRules,
  type ScheduleEvent,
} from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadScheduleEventDates } from './core-hours';

/** What the settings page edits: the rule plus whether it's on. */
export interface OvertimeSettings extends OvertimeRule {
  enabled: boolean;
}

export const DEFAULT_OVERTIME_SETTINGS: OvertimeSettings = {
  enabled: false,
  afterHours: DEFAULT_OVERTIME_AFTER_HOURS,
  mode: 'multiplier',
  value: 1.5,
};

interface PaySettingsRow {
  overtime_enabled: boolean;
  overtime_after_hours: number | string;
  overtime_mode: PayMode;
  overtime_value: number | string;
}

/** The saved overtime settings; the defaults (off) when the row is missing. */
export async function loadOvertimeSettings(db: SupabaseClient): Promise<OvertimeSettings> {
  const { data, error } = await db
    .from('pay_settings')
    .select('overtime_enabled, overtime_after_hours, overtime_mode, overtime_value')
    .maybeSingle();
  if (error) throw new Error(`pay settings: ${error.message}`);
  if (!data) return DEFAULT_OVERTIME_SETTINGS;
  const row = data as PaySettingsRow;
  return {
    enabled: row.overtime_enabled,
    afterHours: Number(row.overtime_after_hours),
    mode: row.overtime_mode,
    value: Number(row.overtime_value),
  };
}

export async function saveOvertimeSettings(
  db: SupabaseClient,
  settings: OvertimeSettings,
  updatedBy: string | null
): Promise<string | null> {
  const { error } = await db.from('pay_settings').upsert(
    {
      id: true,
      overtime_enabled: settings.enabled,
      overtime_after_hours: settings.afterHours,
      overtime_mode: settings.mode,
      overtime_value: settings.value,
      updated_by: updatedBy,
    },
    { onConflict: 'id' }
  );
  return error ? error.message : null;
}

/** The overtime rule pricing applies: null when overtime is off. */
export function overtimeRuleOf(settings: OvertimeSettings): OvertimeRule | null {
  if (!settings.enabled) return null;
  return { afterHours: settings.afterHours, mode: settings.mode, value: settings.value };
}

/**
 * Everything priceWeek() needs for the dates from `from` to `to`: overtime,
 * and the special days with pay that land in between. Pass `events` when the
 * caller already expanded the special days for the same dates. Throws when
 * either read fails, so a caller never shows base-rate amounts as if they
 * were the real ones without knowing.
 */
export async function loadPayRules(
  db: SupabaseClient,
  from: string,
  to: string,
  events?: ScheduleEvent[]
): Promise<PayRules> {
  const [overtime, days] = await Promise.all([
    loadOvertimeSettings(db),
    events ?? loadScheduleEventDates(db, from, to),
  ]);
  return { overtime: overtimeRuleOf(overtime), days: dayPayRulesOf(days) };
}
