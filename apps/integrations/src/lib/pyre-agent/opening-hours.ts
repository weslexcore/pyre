// Pyre Agent and the opening hours, for someone who manages the schedule:
// read the core hours and one-off days (with their ids), propose changing
// them, and propose new shifts. Both proposals are pending Pyre Agent actions
// like any other: nothing changes until the person presses Apply, which
// replays the dashboard's own calls as them (/api/admin/opening-hours,
// /api/admin/shifts), so the same checks, change log and sync run as if they
// had clicked it through on /admin/schedule. Server-only.

import {
  addDays,
  type CoreHoursRule,
  DOW_LABELS,
  describeCoreHours,
  describeScheduleEvent,
  formatClock,
  parseCoreHoursInput,
  parseDayOfWeek,
  parseScheduleEventInput,
  type ScheduleEvent,
  timeToMinutes,
  todayEastern,
} from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  loadCoreHours,
  loadScheduleEvents,
  OPENING_HOURS_API,
  OPENING_HOURS_HREF,
} from '@/lib/schedule/core-hours';
import { getScheduleSettings } from '@/lib/schedule/settings';
import { parseShiftFields } from '@/lib/schedule/validate';
import type { ApplyStep } from './types';

export const SHIFTS_API = '/api/admin/shifts';

const MAX_CHANGES = 30;
const MAX_SHIFTS = 30;
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

type Checked =
  | {
      ok: true;
      proposal: {
        summary: string;
        details: string[];
        steps: ApplyStep[];
        target: { label: string; href: string };
      };
    }
  | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** The opening hours as the agent reads them: every core span and the one-off days ahead. */
export async function openingHoursForAgent(
  db: SupabaseClient,
  input: { from?: string; to?: string }
) {
  const today = todayEastern();
  const settings = await getScheduleSettings();
  const from = input.from && /^\d{4}-\d{2}-\d{2}$/.test(input.from) ? input.from : today;
  const to = input.to && /^\d{4}-\d{2}-\d{2}$/.test(input.to) ? input.to : addDays(from, 120);
  const [coreHours, events] = await Promise.all([
    loadCoreHours(db),
    loadScheduleEvents(db, from, to),
  ]);
  return {
    url: OPENING_HOURS_HREF,
    explanation:
      "Core hours are when the doors are open in a regular week; shifts are planned from them with set-up time before and shutdown after, merged with anything booked in Momence. Open events add hours on a date; closed events remove that day's core hours (all day without times) but never a Momence booking.",
    planningHorizonDays: settings.planningHorizonDays,
    shiftsPlannedThrough: addDays(today, settings.planningHorizonDays),
    week: [1, 2, 3, 4, 5, 6, 0].map((day) => ({
      day: DAY_NAMES[day],
      hours: coreHours
        .filter((r) => r.dayOfWeek === day)
        .map((r) => ({ id: r.id, line: describeCoreHours(r) })),
    })),
    events: events.map((e) => ({ id: e.id, line: describeScheduleEvent(e) })),
  };
}

function overlaps(spans: Array<{ opensAt: string; closesAt: string }>): boolean {
  const sorted = [...spans].sort((a, b) => a.opensAt.localeCompare(b.opensAt));
  return sorted.some((s, i) => i > 0 && s.opensAt < sorted[i - 1].closesAt);
}

/**
 * A list of opening-hours changes, checked against the live rows and turned
 * into the page's own calls:
 *   { op: 'setDay', day, spans: [{ opensAt, closesAt, label? }], startsOn?, endsOn? }
 *   { op: 'addHours', day, opensAt, closesAt, label?, startsOn?, endsOn? }
 *   { op: 'removeHours', id }
 *   { op: 'addEvent', date, kind, title, startsAt?, endsAt?, staffNeeded? }
 *   { op: 'updateEvent', id, ...fields to change }
 *   { op: 'removeEvent', id }
 */
export async function checkOpeningHoursChange(
  db: SupabaseClient,
  input: Record<string, unknown>
): Promise<Checked> {
  const changes = input.changes;
  if (!Array.isArray(changes) || changes.length === 0) {
    return fail('changes must be a non-empty list');
  }
  if (changes.length > MAX_CHANGES) return fail(`At most ${MAX_CHANGES} changes at once`);

  const today = todayEastern();
  const [coreHours, events] = await Promise.all([
    loadCoreHours(db),
    loadScheduleEvents(db, addDays(today, -1)),
  ]);
  const hoursById = new Map<string, CoreHoursRule>(coreHours.map((r) => [r.id, r]));
  const eventsById = new Map<string, ScheduleEvent>(events.map((e) => [e.id, e]));

  const steps: ApplyStep[] = [];
  const details: string[] = [];
  for (const [index, raw] of changes.entries()) {
    const change = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const where = `changes[${index}]`;
    switch (change.op) {
      case 'setDay': {
        const day = parseDayOfWeek(change.day);
        if (day === null) return fail(`${where}: day must be a weekday name or 0–6`);
        if (!Array.isArray(change.spans))
          return fail(`${where}: spans must be a list (empty = closed)`);
        const spans: Array<{ opensAt: string; closesAt: string; label: string | null }> = [];
        for (const s of change.spans) {
          const parsed = parseCoreHoursInput({
            ...(s && typeof s === 'object' ? s : {}),
            dayOfWeek: day,
            startsOn: change.startsOn,
            endsOn: change.endsOn,
          });
          if (typeof parsed === 'string') return fail(`${where}: ${parsed}`);
          spans.push({ opensAt: parsed.opensAt, closesAt: parsed.closesAt, label: parsed.label });
        }
        if (overlaps(spans)) return fail(`${where}: the spans overlap; merge them into one`);
        const startsOn = typeof change.startsOn === 'string' ? change.startsOn : null;
        const endsOn = typeof change.endsOn === 'string' ? change.endsOn : null;
        const replaced = coreHours.filter(
          (r) => r.dayOfWeek === day && r.startsOn === startsOn && r.endsOn === endsOn
        );
        steps.push({
          method: 'POST',
          path: OPENING_HOURS_API,
          body: { action: 'replace-day', dayOfWeek: day, spans, startsOn, endsOn },
        });
        const was = replaced.length
          ? replaced.map((r) => `${formatClock(r.opensAt)}–${formatClock(r.closesAt)}`).join(', ')
          : 'closed';
        const now = spans.length
          ? spans
              .map(
                (s) =>
                  `${formatClock(s.opensAt)}–${formatClock(s.closesAt)}${s.label ? ` ${s.label}` : ''}`
              )
              .join(', ')
          : 'closed';
        const bounds = startsOn || endsOn ? ` (${startsOn ?? '…'} to ${endsOn ?? '…'})` : '';
        details.push(`${DAY_NAMES[day]}s${bounds}: ${was} → ${now}`);
        break;
      }
      case 'addHours': {
        const parsed = parseCoreHoursInput({
          ...change,
          dayOfWeek: change.day ?? change.dayOfWeek,
        });
        if (typeof parsed === 'string') return fail(`${where}: ${parsed}`);
        const clash = coreHours.find(
          (r) =>
            r.dayOfWeek === parsed.dayOfWeek &&
            timeToMinutes(r.opensAt) < timeToMinutes(parsed.closesAt) &&
            timeToMinutes(r.closesAt) > timeToMinutes(parsed.opensAt) &&
            (r.endsOn ?? '9999') >= (parsed.startsOn ?? '0000') &&
            (r.startsOn ?? '0000') <= (parsed.endsOn ?? '9999')
        );
        if (clash) {
          return fail(
            `${where}: overlaps the existing ${describeCoreHours(clash)} (id ${clash.id}); use setDay to replace the day`
          );
        }
        steps.push({
          method: 'POST',
          path: OPENING_HOURS_API,
          body: { action: 'create-hours', ...parsed },
        });
        details.push(`Add ${describeCoreHours({ id: '', ...parsed })}`);
        break;
      }
      case 'removeHours': {
        const rule = typeof change.id === 'string' ? hoursById.get(change.id) : undefined;
        if (!rule)
          return fail(`${where}: no core hours with that id; read get_opening_hours again`);
        steps.push({
          method: 'POST',
          path: OPENING_HOURS_API,
          body: { action: 'delete-hours', id: rule.id },
        });
        details.push(`Remove ${describeCoreHours(rule)}`);
        break;
      }
      case 'addEvent': {
        const parsed = parseScheduleEventInput(change);
        if (typeof parsed === 'string') return fail(`${where}: ${parsed}`);
        if (parsed.date < today) return fail(`${where}: ${parsed.date} is in the past`);
        steps.push({
          method: 'POST',
          path: OPENING_HOURS_API,
          body: { action: 'create-event', ...parsed },
        });
        details.push(`Add ${describeScheduleEvent({ id: '', ...parsed })}`);
        break;
      }
      case 'updateEvent': {
        const event = typeof change.id === 'string' ? eventsById.get(change.id) : undefined;
        if (!event)
          return fail(`${where}: no upcoming event with that id; read get_opening_hours again`);
        const { op: _op, ...patch } = change;
        const parsed = parseScheduleEventInput({ ...event, ...patch });
        if (typeof parsed === 'string') return fail(`${where}: ${parsed}`);
        steps.push({
          method: 'POST',
          path: OPENING_HOURS_API,
          body: { action: 'update-event', id: event.id, ...parsed },
        });
        details.push(
          `Change ${describeScheduleEvent(event)} → ${describeScheduleEvent({ id: event.id, ...parsed })}`
        );
        break;
      }
      case 'removeEvent': {
        const event = typeof change.id === 'string' ? eventsById.get(change.id) : undefined;
        if (!event)
          return fail(`${where}: no upcoming event with that id; read get_opening_hours again`);
        steps.push({
          method: 'POST',
          path: OPENING_HOURS_API,
          body: { action: 'delete-event', id: event.id },
        });
        details.push(`Remove ${describeScheduleEvent(event)}`);
        break;
      }
      default:
        return fail(
          `${where}: op must be setDay, addHours, removeHours, addEvent, updateEvent, or removeEvent`
        );
    }
  }

  // Only the last call re-plans the shifts; the rest skip the sync.
  steps.forEach((step, i) => {
    if (i < steps.length - 1) step.body = { ...step.body, skipSync: true };
  });

  return {
    ok: true,
    proposal: {
      summary:
        details.length === 1
          ? `Opening hours: ${details[0]}`
          : `Opening hours: ${details.length} changes`,
      details: [...details, 'Shifts are re-planned from the new hours once applied.'],
      steps,
      target: { label: 'Opening hours', href: OPENING_HOURS_HREF },
    },
  };
}

/**
 * New shifts on the board, each as the board's own "Add shift" makes them
 * (source manual: the sync never moves or cancels them). People are added
 * on the board or by a draft, not here.
 */
export function checkShiftCreate(input: Record<string, unknown>): Checked {
  const shifts = input.shifts;
  if (!Array.isArray(shifts) || shifts.length === 0) return fail('shifts must be a non-empty list');
  if (shifts.length > MAX_SHIFTS) return fail(`At most ${MAX_SHIFTS} shifts at once`);
  const today = todayEastern();
  const steps: ApplyStep[] = [];
  const details: string[] = [];
  for (const [index, raw] of shifts.entries()) {
    const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const body = {
      shiftDate: s.date ?? s.shiftDate,
      label: s.label,
      startsAt: s.startsAt,
      endsAt: s.endsAt,
      staffNeeded: s.staffNeeded ?? 2,
      notes: s.notes ?? null,
    };
    const fields = parseShiftFields(body);
    if (typeof fields === 'string') return fail(`shifts[${index}]: ${fields}`);
    for (const required of ['shift_date', 'label', 'starts_at', 'ends_at'] as const) {
      if (fields[required] === undefined) {
        return fail(`shifts[${index}]: date, label, startsAt and endsAt are required`);
      }
    }
    if (String(fields.shift_date) < today)
      return fail(`shifts[${index}]: that date is in the past`);
    steps.push({ method: 'POST', path: SHIFTS_API, body });
    const date = String(fields.shift_date);
    const dow = DOW_LABELS[new Date(`${date}T12:00:00Z`).getUTCDay()];
    details.push(
      `${dow} ${date} · ${String(fields.label)} ${formatClock(String(fields.starts_at))}–${formatClock(String(fields.ends_at))} · needs ${String(fields.staff_needed)}${fields.notes ? ` · ${String(fields.notes)}` : ''}`
    );
  }
  return {
    ok: true,
    proposal: {
      summary: details.length === 1 ? `New shift: ${details[0]}` : `${details.length} new shifts`,
      details,
      steps,
      target: { label: 'Staff schedule', href: '/admin/schedule' },
    },
  };
}

/** Replay a multi-call schedule change: run every call and say how many did not go. */
export async function replayAll(
  steps: ApplyStep[],
  run: (step: ApplyStep) => Promise<{ status: number; body: Record<string, unknown> }>
): Promise<
  | { ok: true; failed: number; total: number; firstError: string | null }
  | { ok: false; error: string }
> {
  let failed = 0;
  let firstError: string | null = null;
  for (const step of steps) {
    const response = await run(step);
    if (response.status >= 300) {
      failed += 1;
      firstError ??=
        typeof response.body.error === 'string' ? response.body.error : `HTTP ${response.status}`;
    }
  }
  if (failed === steps.length) return { ok: false, error: firstError ?? 'The change failed' };
  return { ok: true, failed, total: steps.length, firstError };
}
