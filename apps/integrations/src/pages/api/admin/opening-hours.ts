// The opening hours the shift sync plans from (/admin/schedule/opening-hours):
// the regular weekly core hours and the one-off open days and closures. Reads
// and writes need the schedule's manage grant. Every change is logged in the
// schedule change log and then runs the shift sync, so the board shows the
// new shifts straight away (a failed sync doesn't undo the change; the
// hourly run picks it up).
//
//   GET → { coreHours, events (today on), planningHorizonDays, horizonEnd }
//   POST { action, ... } →
//     create-hours  { dayOfWeek, opensAt, closesAt, label?, startsOn?, endsOn?, notes? }
//     update-hours  { id, ...same }
//     delete-hours  { id }
//     replace-day   { dayOfWeek, spans: [{ opensAt, closesAt, label? }], startsOn?, endsOn? }
//                   — a weekday's open-ended core hours become exactly `spans`
//     create-event  { date, kind: open|closed, title, startsAt?, endsAt?, staffNeeded?, notes? }
//     update-event  { id, ...same }
//     delete-event  { id }
//   Any POST may carry skipSync: true (Pyre Agent sends it on all but the
//   last call of a multi-step change).
//
// One POST route with an action, rather than PATCH/DELETE, so a Pyre Agent
// proposal can be replayed through it as the person (lib/pyre-agent).

import {
  addDays,
  type CoreHoursRule,
  describeCoreHours,
  describeScheduleEvent,
  parseCoreHoursInput,
  parseDayOfWeek,
  parseScheduleEventInput,
  todayEastern,
} from '@pyre/schedule-core';
import type { APIRoute } from 'astro';
import { requireScheduleManage } from '@/lib/auth/admin';
import { getDb } from '@/lib/db';
import { gateMutation, isUuid, json, readJsonBody } from '@/lib/http/route';
import { actorFromGate, logScheduleChange } from '@/lib/schedule/change-log';
import {
  type CoreHoursRow,
  coreHoursFromRow,
  coreHoursToRow,
  loadCoreHours,
  loadScheduleEvents,
  type ScheduleEventRow,
  scheduleEventFromRow,
  scheduleEventToRow,
} from '@/lib/schedule/core-hours';
import { getScheduleSettings } from '@/lib/schedule/settings';
import { type SyncShiftsSummary, syncShifts } from '@/lib/schedule/sync';

export const prerender = false;

/** Most spans one weekday may hold. */
const MAX_SPANS_PER_DAY = 6;

async function state() {
  const db = getDb();
  if (!db) throw new Error('Storage unavailable');
  const today = todayEastern();
  const [coreHours, events, settings] = await Promise.all([
    loadCoreHours(db),
    loadScheduleEvents(db, today),
    getScheduleSettings(),
  ]);
  return {
    coreHours,
    events,
    planningHorizonDays: settings.planningHorizonDays,
    horizonEnd: addDays(today, settings.planningHorizonDays),
  };
}

export const GET: APIRoute = async ({ cookies }) => {
  const gate = await requireScheduleManage(cookies);
  if (gate instanceof Response) return gate;
  try {
    return json(await state());
  } catch (e) {
    return json(
      { error: e instanceof Error ? e.message : 'Could not load the opening hours' },
      500
    );
  }
};

type Outcome = { summary: string; details: Record<string, unknown>; entityId: string | null };

export const POST: APIRoute = async ({ cookies, request }) => {
  const gate = await gateMutation(cookies, request, requireScheduleManage);
  if (gate instanceof Response) return gate;
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;

  const email = (gate.user.email ?? '').toLowerCase() || null;
  const action = body.action;
  let outcome: Outcome | Response;

  const fetchHours = async (id: unknown) => {
    if (!isUuid(id)) return null;
    const { data } = await db.from('core_hours').select('*').eq('id', id).maybeSingle();
    return data ? coreHoursFromRow(data as CoreHoursRow) : null;
  };
  const fetchEvent = async (id: unknown) => {
    if (!isUuid(id)) return null;
    const { data } = await db.from('schedule_events').select('*').eq('id', id).maybeSingle();
    return data ? scheduleEventFromRow(data as ScheduleEventRow) : null;
  };

  switch (action) {
    case 'create-hours': {
      const fields = parseCoreHoursInput(body);
      if (typeof fields === 'string') return json({ error: fields }, 400);
      const { data, error } = await db
        .from('core_hours')
        .insert({ ...coreHoursToRow(fields), created_by: email, updated_by: email })
        .select('*')
        .single();
      if (error) return json({ error: error.message }, 500);
      const rule = coreHoursFromRow(data as CoreHoursRow);
      outcome = {
        summary: `Added core hours ${describeCoreHours(rule)}`,
        details: { after: rule },
        entityId: rule.id,
      };
      break;
    }
    case 'update-hours': {
      const before = await fetchHours(body.id);
      if (!before) return json({ error: 'Those core hours were not found' }, 404);
      const fields = parseCoreHoursInput({ ...before, ...body });
      if (typeof fields === 'string') return json({ error: fields }, 400);
      const { data, error } = await db
        .from('core_hours')
        .update({ ...coreHoursToRow(fields), updated_by: email })
        .eq('id', before.id)
        .select('*')
        .single();
      if (error) return json({ error: error.message }, 500);
      const rule = coreHoursFromRow(data as CoreHoursRow);
      outcome = {
        summary: `Changed core hours ${describeCoreHours(before)} to ${describeCoreHours(rule)}`,
        details: { before, after: rule },
        entityId: rule.id,
      };
      break;
    }
    case 'delete-hours': {
      const before = await fetchHours(body.id);
      if (!before) return json({ error: 'Those core hours were not found' }, 404);
      const { error } = await db.from('core_hours').delete().eq('id', before.id);
      if (error) return json({ error: error.message }, 500);
      outcome = {
        summary: `Removed core hours ${describeCoreHours(before)}`,
        details: { before },
        entityId: before.id,
      };
      break;
    }
    case 'replace-day': {
      const day = parseDayOfWeek(body.dayOfWeek);
      if (day === null) return json({ error: 'dayOfWeek must be 0–6 or a day name' }, 400);
      if (!Array.isArray(body.spans) || body.spans.length > MAX_SPANS_PER_DAY) {
        return json({ error: `spans must be a list of at most ${MAX_SPANS_PER_DAY}` }, 400);
      }
      const spans: Omit<CoreHoursRule, 'id'>[] = [];
      for (const raw of body.spans) {
        const span = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const fields = parseCoreHoursInput({
          ...span,
          dayOfWeek: day,
          startsOn: body.startsOn,
          endsOn: body.endsOn,
        });
        if (typeof fields === 'string') return json({ error: fields }, 400);
        spans.push(fields);
      }
      const sorted = [...spans].sort((a, b) => a.opensAt.localeCompare(b.opensAt));
      for (let i = 1; i < sorted.length; i += 1) {
        if (sorted[i].opensAt < sorted[i - 1].closesAt) {
          return json({ error: 'The spans overlap; merge them into one' }, 400);
        }
      }
      // Only the day's rows with the same date bounds are replaced, so a
      // seasonal timetable set beside the regular one stays put.
      const all = await loadCoreHours(db);
      const startsOn =
        spans[0]?.startsOn ?? (typeof body.startsOn === 'string' ? body.startsOn : null);
      const endsOn = spans[0]?.endsOn ?? (typeof body.endsOn === 'string' ? body.endsOn : null);
      const before = all.filter(
        (r) =>
          r.dayOfWeek === day &&
          (r.startsOn ?? null) === (startsOn || null) &&
          (r.endsOn ?? null) === (endsOn || null)
      );
      if (before.length > 0) {
        const { error } = await db
          .from('core_hours')
          .delete()
          .in(
            'id',
            before.map((r) => r.id)
          );
        if (error) return json({ error: error.message }, 500);
      }
      let after: CoreHoursRule[] = [];
      if (spans.length > 0) {
        const { data, error } = await db
          .from('core_hours')
          .insert(
            spans.map((s) => ({ ...coreHoursToRow(s), created_by: email, updated_by: email }))
          )
          .select('*');
        if (error) return json({ error: error.message }, 500);
        after = ((data ?? []) as CoreHoursRow[]).map(coreHoursFromRow);
      }
      const dayName = [
        'Sunday',
        'Monday',
        'Tuesday',
        'Wednesday',
        'Thursday',
        'Friday',
        'Saturday',
      ][day];
      outcome = {
        summary:
          after.length === 0
            ? `Closed on ${dayName}s (core hours removed)`
            : `Set ${dayName} core hours: ${after.map(describeCoreHours).join('; ')}`,
        details: { before, after },
        entityId: null,
      };
      break;
    }
    case 'create-event': {
      const fields = parseScheduleEventInput(body);
      if (typeof fields === 'string') return json({ error: fields }, 400);
      const { data, error } = await db
        .from('schedule_events')
        .insert({ ...scheduleEventToRow(fields), created_by: email, updated_by: email })
        .select('*')
        .single();
      if (error) return json({ error: error.message }, 500);
      const event = scheduleEventFromRow(data as ScheduleEventRow);
      outcome = {
        summary: `Added ${describeScheduleEvent(event)}`,
        details: { after: event },
        entityId: event.id,
      };
      break;
    }
    case 'update-event': {
      const before = await fetchEvent(body.id);
      if (!before) return json({ error: 'That event was not found' }, 404);
      const fields = parseScheduleEventInput({ ...before, ...body });
      if (typeof fields === 'string') return json({ error: fields }, 400);
      const { data, error } = await db
        .from('schedule_events')
        .update({ ...scheduleEventToRow(fields), updated_by: email })
        .eq('id', before.id)
        .select('*')
        .single();
      if (error) return json({ error: error.message }, 500);
      const event = scheduleEventFromRow(data as ScheduleEventRow);
      outcome = {
        summary: `Changed ${describeScheduleEvent(before)} to ${describeScheduleEvent(event)}`,
        details: { before, after: event },
        entityId: event.id,
      };
      break;
    }
    case 'delete-event': {
      const before = await fetchEvent(body.id);
      if (!before) return json({ error: 'That event was not found' }, 404);
      const { error } = await db.from('schedule_events').delete().eq('id', before.id);
      if (error) return json({ error: error.message }, 500);
      outcome = {
        summary: `Removed ${describeScheduleEvent(before)}`,
        details: { before },
        entityId: before.id,
      };
      break;
    }
    default:
      return json(
        {
          error:
            'action must be one of: create-hours, update-hours, delete-hours, replace-day, create-event, update-event, delete-event',
        },
        400
      );
  }

  const actor = actorFromGate(gate);
  await logScheduleChange(db, {
    actor,
    entityType: 'opening_hours',
    entityId: outcome.entityId,
    action:
      action === 'replace-day'
        ? 'update'
        : (String(action).split('-')[0] as 'create' | 'update' | 'delete'),
    summary: outcome.summary,
    details: outcome.details,
  });

  let sync: SyncShiftsSummary | { error: string } | null = null;
  if (body.skipSync !== true) {
    try {
      sync = await syncShifts({ actor });
    } catch (e) {
      sync = { error: e instanceof Error ? e.message : 'Sync failed' };
    }
  }

  try {
    return json({ ok: true, summary: outcome.summary, sync, ...(await state()) });
  } catch {
    return json({ ok: true, summary: outcome.summary, sync });
  }
};
