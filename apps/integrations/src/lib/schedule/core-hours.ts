// The core_hours and schedule_events tables behind /admin/schedule/opening-hours:
// the regular weekly opening hours and the one-off open days and closures the
// shift sync plans shifts from (expansion in @pyre/schedule-core core-hours.ts).
// Server-only; the routes gate on the schedule's manage grant.

import type { CoreHoursRule, ScheduleEvent } from '@pyre/schedule-core';
import { shortTime } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';

export const OPENING_HOURS_API = '/api/admin/opening-hours';
export const OPENING_HOURS_HREF = '/admin/schedule/opening-hours';

export interface CoreHoursRow {
  id: string;
  day_of_week: number;
  opens_at: string;
  closes_at: string;
  label: string | null;
  starts_on: string | null;
  ends_on: string | null;
  notes: string | null;
}

export interface ScheduleEventRow {
  id: string;
  event_date: string;
  kind: 'open' | 'closed';
  starts_at: string | null;
  ends_at: string | null;
  title: string;
  staff_needed: number | null;
  notes: string | null;
}

const CORE_COLUMNS = 'id, day_of_week, opens_at, closes_at, label, starts_on, ends_on, notes';
const EVENT_COLUMNS = 'id, event_date, kind, starts_at, ends_at, title, staff_needed, notes';

export function coreHoursFromRow(row: CoreHoursRow): CoreHoursRule {
  return {
    id: row.id,
    dayOfWeek: row.day_of_week,
    opensAt: shortTime(row.opens_at) ?? row.opens_at,
    closesAt: shortTime(row.closes_at) ?? row.closes_at,
    label: row.label,
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    notes: row.notes,
  };
}

export function scheduleEventFromRow(row: ScheduleEventRow): ScheduleEvent {
  return {
    id: row.id,
    date: row.event_date,
    kind: row.kind,
    startsAt: shortTime(row.starts_at),
    endsAt: shortTime(row.ends_at),
    title: row.title,
    staffNeeded: row.staff_needed,
    notes: row.notes,
  };
}

export function coreHoursToRow(rule: Omit<CoreHoursRule, 'id'>) {
  return {
    day_of_week: rule.dayOfWeek,
    opens_at: rule.opensAt,
    closes_at: rule.closesAt,
    label: rule.label,
    starts_on: rule.startsOn,
    ends_on: rule.endsOn,
    notes: rule.notes,
  };
}

export function scheduleEventToRow(event: Omit<ScheduleEvent, 'id'>) {
  return {
    event_date: event.date,
    kind: event.kind,
    starts_at: event.startsAt,
    ends_at: event.endsAt,
    title: event.title,
    staff_needed: event.staffNeeded,
    notes: event.notes,
  };
}

/** Every core hours row, by weekday (Monday first) then opening time. */
export async function loadCoreHours(db: SupabaseClient): Promise<CoreHoursRule[]> {
  const { data, error } = await db.from('core_hours').select(CORE_COLUMNS);
  if (error) throw new Error(`core hours: ${error.message}`);
  return ((data ?? []) as CoreHoursRow[])
    .map(coreHoursFromRow)
    .sort(
      (a, b) =>
        ((a.dayOfWeek + 6) % 7) - ((b.dayOfWeek + 6) % 7) || a.opensAt.localeCompare(b.opensAt)
    );
}

/** The one-off events dated between `from` and `to` (inclusive), in date order. */
export async function loadScheduleEvents(
  db: SupabaseClient,
  from: string,
  to?: string
): Promise<ScheduleEvent[]> {
  let query = db.from('schedule_events').select(EVENT_COLUMNS).gte('event_date', from);
  if (to) query = query.lte('event_date', to);
  const { data, error } = await query
    .order('event_date', { ascending: true })
    .order('starts_at', { ascending: true, nullsFirst: true });
  if (error) throw new Error(`schedule events: ${error.message}`);
  return ((data ?? []) as ScheduleEventRow[]).map(scheduleEventFromRow);
}
