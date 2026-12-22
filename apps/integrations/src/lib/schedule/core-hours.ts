// The core_hours and schedule_events tables behind /admin/schedule/opening-hours:
// the regular weekly opening hours and the one-off open days and closures the
// shift sync plans shifts from (expansion in @pyre/schedule-core core-hours.ts).
// Server-only; the routes gate on the schedule's manage grant.

import type {
  BusinessDayRule,
  CoreHoursRule,
  PayMode,
  RepeatUnit,
  ScheduleEvent,
  ScheduleEventColor,
  ShiftSlot,
} from '@pyre/schedule-core';
import { expandScheduleEvents, shortTime } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';

export const OPENING_HOURS_API = '/api/admin/opening-hours';
export const OPENING_HOURS_HREF = '/admin/schedule/settings#opening-hours';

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
  kind: 'open' | 'closed' | 'label';
  starts_at: string | null;
  ends_at: string | null;
  title: string;
  staff_needed: number | null;
  notes: string | null;
  color: ScheduleEventColor | null;
  repeat_unit: RepeatUnit | null;
  repeat_every: number;
  repeat_days_of_month: number[] | null;
  repeat_until: string | null;
  business_day_rule: BusinessDayRule;
  pay_mode: PayMode | null;
  pay_value: number | string | null;
}

const CORE_COLUMNS = 'id, day_of_week, opens_at, closes_at, label, starts_on, ends_on, notes';
const EVENT_COLUMNS =
  'id, event_date, kind, starts_at, ends_at, title, staff_needed, notes, color, repeat_unit, repeat_every, repeat_days_of_month, repeat_until, business_day_rule, pay_mode, pay_value';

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
    color: row.color ?? null,
    repeat: row.repeat_unit
      ? {
          unit: row.repeat_unit,
          every: row.repeat_every ?? 1,
          daysOfMonth: row.repeat_days_of_month ?? [],
          until: row.repeat_until,
          businessDayRule: row.business_day_rule ?? 'none',
        }
      : null,
    // numeric comes back from PostgREST as a number, or a string past JS precision.
    pay:
      row.pay_mode && row.pay_value !== null && row.pay_value !== undefined
        ? { mode: row.pay_mode, value: Number(row.pay_value) }
        : null,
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
    color: event.color ?? null,
    repeat_unit: event.repeat?.unit ?? null,
    repeat_every: event.repeat?.every ?? 1,
    repeat_days_of_month: event.repeat?.daysOfMonth ?? [],
    repeat_until: event.repeat?.until ?? null,
    business_day_rule: event.repeat?.businessDayRule ?? 'none',
    pay_mode: event.pay?.mode ?? null,
    pay_value: event.pay?.value ?? null,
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

export interface ShiftSlotRow {
  id: string;
  day_of_week: number;
  label: string;
  starts_at: string;
  ends_at: string;
  staff_needed: number;
  needs_shift_lead: boolean;
  notes: string | null;
  starts_on: string | null;
  ends_on: string | null;
  shift_slot_staff?: Array<{ staff_id: string; position: number }>;
}

const SLOT_COLUMNS =
  'id, day_of_week, label, starts_at, ends_at, staff_needed, needs_shift_lead, notes, starts_on, ends_on, shift_slot_staff(staff_id, position)';

export function shiftSlotFromRow(row: ShiftSlotRow): ShiftSlot {
  return {
    id: row.id,
    dayOfWeek: row.day_of_week,
    label: row.label,
    startsAt: shortTime(row.starts_at) ?? row.starts_at,
    endsAt: shortTime(row.ends_at) ?? row.ends_at,
    staffNeeded: row.staff_needed,
    needsShiftLead: row.needs_shift_lead,
    notes: row.notes,
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    regularStaffIds: [...(row.shift_slot_staff ?? [])]
      .sort((a, b) => a.position - b.position)
      .map((r) => r.staff_id),
  };
}

export function shiftSlotToRow(slot: Omit<ShiftSlot, 'id' | 'regularStaffIds'>) {
  return {
    day_of_week: slot.dayOfWeek,
    label: slot.label,
    starts_at: slot.startsAt,
    ends_at: slot.endsAt,
    staff_needed: slot.staffNeeded,
    needs_shift_lead: slot.needsShiftLead,
    notes: slot.notes,
    starts_on: slot.startsOn,
    ends_on: slot.endsOn,
  };
}

/** Every shift slot with its regulars, by weekday (Monday first) then start. */
export async function loadShiftSlots(db: SupabaseClient): Promise<ShiftSlot[]> {
  const { data, error } = await db.from('shift_slots').select(SLOT_COLUMNS);
  if (error) throw new Error(`shift slots: ${error.message}`);
  return ((data ?? []) as ShiftSlotRow[])
    .map(shiftSlotFromRow)
    .sort(
      (a, b) =>
        ((a.dayOfWeek + 6) % 7) - ((b.dayOfWeek + 6) % 7) || a.startsAt.localeCompare(b.startsAt)
    );
}

/** Replace a slot's regulars with `staffIds`, in that order. */
export async function saveSlotRegulars(
  db: SupabaseClient,
  slotId: string,
  staffIds: string[]
): Promise<string | null> {
  const { error: deleteError } = await db.from('shift_slot_staff').delete().eq('slot_id', slotId);
  if (deleteError) return deleteError.message;
  if (staffIds.length === 0) return null;
  const { error } = await db
    .from('shift_slot_staff')
    .insert(staffIds.map((staff_id, position) => ({ slot_id: slotId, staff_id, position })));
  return error ? error.message : null;
}

/**
 * The special days that can land between `from` and `to` (inclusive), as
 * saved: one-off days dated inside the window, and repeating ones that have
 * started by `to` and not ended before `from`. A repeating row keeps its start
 * date here; loadScheduleEventDates expands rows into the days they land on.
 */
export async function loadScheduleEvents(
  db: SupabaseClient,
  from: string,
  to?: string
): Promise<ScheduleEvent[]> {
  let query = db
    .from('schedule_events')
    .select(EVENT_COLUMNS)
    .or(
      `and(repeat_unit.is.null,event_date.gte.${from}),and(repeat_unit.not.is.null,or(repeat_until.is.null,repeat_until.gte.${from}))`
    );
  if (to) query = query.lte('event_date', to);
  const { data, error } = await query
    .order('event_date', { ascending: true })
    .order('starts_at', { ascending: true, nullsFirst: true });
  if (error) throw new Error(`schedule events: ${error.message}`);
  return ((data ?? []) as ScheduleEventRow[]).map(scheduleEventFromRow);
}

/** Every special day between `from` and `to`, one entry per date it lands on. */
export async function loadScheduleEventDates(
  db: SupabaseClient,
  from: string,
  to: string
): Promise<ScheduleEvent[]> {
  return expandScheduleEvents(await loadScheduleEvents(db, from, to), from, to);
}
