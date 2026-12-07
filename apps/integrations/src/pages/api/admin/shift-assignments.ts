// Assignment mutations for /admin/schedule: put a person on a shift (times
// default to the arrive-before / leave-after settings counted from the
// shift's sessions — see defaultAssignmentWindow), adjust their times/duties,
// or take them off.
// Admin-only, CSRF-guarded in-route. Availability is advisory — the UI warns
// about time-off overlaps but the API doesn't block them (the admin may have
// confirmed with the person, as the sheet's notes show). Training is not
// advisory: a duty that requires it can only go to someone trained on it.

import { type AssignmentDuty, defaultAssignmentWindow } from '@pyre/schedule-core';
import type { APIRoute } from 'astro';
import { requireScheduleManage } from '@/lib/auth/admin';
import { getDb, type ShiftAssignmentRow } from '@/lib/db';
import { dbError, gateMutation, json, readJsonBody } from '@/lib/http/route';
import { notifyAssignmentChange, type ShiftForNotice } from '@/lib/notifications/schedule';
import {
  actorFromGate,
  changedFields,
  describeShift,
  logScheduleChange,
  staffNameOf,
  summarizeDiff,
  timeWindow,
} from '@/lib/schedule/change-log';
import { acceptDraftRow } from '@/lib/schedule/draft-accept';
import { loadDutyCatalog, loadDutyTraining } from '@/lib/schedule/duties';
import { getShiftBufferSettings } from '@/lib/schedule/settings';
import { parseAssignmentFields, trainingError } from '@/lib/schedule/validate';

export const prerender = false;

/** "'Morning' on 2026-08-14", looked up for log summaries; tolerant of a
 * just-deleted or missing shift so logging can't fail the mutation. */
/** The shift an assignment hangs off, as the change log and the notice describe it. */
async function loadShiftLite(
  db: NonNullable<ReturnType<typeof getDb>>,
  shiftId: string
): Promise<ShiftForNotice | null> {
  const { data } = await db
    .from('shifts')
    .select('id, label, shift_date, starts_at, ends_at, is_draft')
    .eq('id', shiftId)
    .maybeSingle();
  return (data as ShiftForNotice | null) ?? null;
}

function shiftDescription(shift: ShiftForNotice | null): string {
  return shift ? describeShift(shift) : 'a shift';
}

export const POST: APIRoute = async ({ cookies, request }) => {
  const gate = await gateMutation(cookies, request, requireScheduleManage);
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const body = await readJsonBody(request);
  if (body instanceof Response) return body;

  const shiftId = body.shiftId;
  const staffId = body.staffId;
  if (typeof shiftId !== 'string' || !shiftId || typeof staffId !== 'string' || !staffId) {
    return json({ error: 'shiftId and staffId are required' }, 400);
  }

  const catalog = await loadDutyCatalog(db);
  const fields = parseAssignmentFields(body, catalog);
  if (typeof fields === 'string') return json({ error: fields }, 400);
  if (Array.isArray(fields.duties) && fields.duties.length > 0) {
    const untrained = trainingError(
      catalog,
      await loadDutyTraining(db),
      staffId,
      await staffNameOf(db, staffId),
      fields.duties as string[]
    );
    if (untrained) return json({ error: untrained }, 400);
  }

  const { data: shift, error: shiftError } = await db
    .from('shifts')
    .select(
      'id, shift_date, label, starts_at, ends_at, sessions_start_at, sessions_end_at, status, is_draft'
    )
    .eq('id', shiftId)
    .maybeSingle();
  if (shiftError) return dbError(shiftError);
  if (!shift) return json({ error: 'Shift not found' }, 404);
  if (shift.status !== 'active') return json({ error: 'Shift is cancelled' }, 400);

  // Read now, not when the shift was made: the settings decide the next
  // person's hours and never move anyone already on.
  const defaults = defaultAssignmentWindow(shift, await getShiftBufferSettings());
  const startsAt = (fields.starts_at as string) ?? defaults.startsAt;
  const endsAt = (fields.ends_at as string) ?? defaults.endsAt;
  if (endsAt.slice(0, 5) <= startsAt.slice(0, 5)) {
    return json({ error: 'endsAt must be after startsAt' }, 400);
  }

  const { data, error } = await db
    .from('shift_assignments')
    .insert({
      shift_id: shiftId,
      staff_id: staffId,
      starts_at: startsAt,
      ends_at: endsAt,
      duties: (fields.duties as AssignmentDuty[]) ?? [],
      notes: (fields.notes as string | null) ?? null,
    })
    .select('*')
    .single();
  // 23505 = unique_violation on (shift_id, staff_id)
  if (error) return dbError(error, 'Already assigned to this shift');

  const assignment = data as ShiftAssignmentRow;
  await logScheduleChange(db, {
    actor: actorFromGate(gate),
    entityType: 'assignment',
    entityId: assignment.id,
    action: 'create',
    summary: `Assigned ${await staffNameOf(db, staffId)} to ${describeShift(shift)} (${timeWindow(assignment)})`,
    details: { after: assignment },
  });
  await notifyAssignmentChange(db, {
    change: 'added',
    shift: shift as ShiftForNotice,
    staffId,
    assignment,
    actorEmail: actorFromGate(gate).email,
  });

  return json({ assignment }, 201);
};

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const gate = await gateMutation(cookies, request, requireScheduleManage);
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const body = await readJsonBody(request);
  if (body instanceof Response) return body;

  const id = body.id;
  if (typeof id !== 'string' || !id) return json({ error: 'id is required' }, 400);

  const { data: existing, error: fetchError } = await db
    .from('shift_assignments')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (fetchError) return dbError(fetchError);
  if (!existing) return json({ error: 'Assignment not found' }, 404);

  // Validated against what the row already holds, so an assignment carrying
  // a since-archived duty can still be edited without dropping it.
  const catalog = await loadDutyCatalog(db);
  const held = (existing.duties as string[] | null) ?? [];
  const fields = parseAssignmentFields(body, catalog, held);
  if (typeof fields === 'string') return json({ error: fields }, 400);
  if (Object.keys(fields).length === 0) return json({ error: 'No fields to update' }, 400);
  if (Array.isArray(fields.duties)) {
    const untrained = trainingError(
      catalog,
      await loadDutyTraining(db),
      existing.staff_id,
      await staffNameOf(db, existing.staff_id),
      fields.duties as string[],
      held
    );
    if (untrained) return json({ error: untrained }, 400);
  }

  const startsAt = (fields.starts_at as string) ?? existing.starts_at;
  const endsAt = (fields.ends_at as string) ?? existing.ends_at;
  if (endsAt.slice(0, 5) <= startsAt.slice(0, 5)) {
    return json({ error: 'endsAt must be after startsAt' }, 400);
  }

  const { data, error } = await db
    .from('shift_assignments')
    .update(fields)
    .eq('id', id)
    .select('*')
    .single();
  if (error) return dbError(error);

  let assignment = data as ShiftAssignmentRow;
  const actor = actorFromGate(gate);
  const shift = await loadShiftLite(db, assignment.shift_id);
  const diff = changedFields(existing as Record<string, unknown>, fields);
  if (diff) {
    await logScheduleChange(db, {
      actor,
      entityType: 'assignment',
      entityId: assignment.id,
      action: 'update',
      summary: `Updated ${await staffNameOf(db, assignment.staff_id)}'s assignment on ${shiftDescription(shift)}: ${summarizeDiff(diff)}`,
      details: diff,
    });
    // Only a change to their hours is news for the person: duties and notes
    // are shown on the board, the Monday email and their calendar, and
    // re-arranging them (often a pill at a time) shouldn't fill the inbox.
    // A draft being edited is accepted below, and that notice says "added".
    const hoursChanged = 'starts_at' in diff.after || 'ends_at' in diff.after;
    if (shift && !existing.is_draft && hoursChanged) {
      await notifyAssignmentChange(db, {
        change: 'updated',
        shift,
        staffId: assignment.staff_id,
        assignment,
        detail: hoursDetail(diff),
        actorEmail: actor.email,
      });
    }
  }

  // Editing an AI draft accepts it — the admin adjusted the recommendation,
  // so their version goes live (parent shift included) rather than staying a
  // proposal they'd still have to ✓ separately.
  if (existing.is_draft) {
    const acceptError = await acceptDraftRow(db, {
      kind: 'assignment',
      id: assignment.id,
      shiftId: assignment.shift_id,
      proposalId: assignment.proposal_id,
    });
    if (acceptError) return json({ error: acceptError }, 500);
    assignment = { ...assignment, is_draft: false };
    await logScheduleChange(db, {
      actor,
      entityType: 'assignment',
      entityId: assignment.id,
      action: 'accept_item',
      summary: `Accepted draft assignment for ${await staffNameOf(db, assignment.staff_id)} on ${shiftDescription(shift)} (edited)`,
      details: { proposalId: assignment.proposal_id },
    });
    // acceptDraftRow took the parent shift live too, whatever it read as above.
    if (shift) {
      await notifyAssignmentChange(db, {
        change: 'added',
        shift: { ...shift, is_draft: false },
        staffId: assignment.staff_id,
        assignment,
        actorEmail: actor.email,
      });
    }
  }

  return json({ assignment });
};

export const DELETE: APIRoute = async ({ cookies, request, url }) => {
  const gate = await gateMutation(cookies, request, requireScheduleManage);
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  // Two modes: ?id= removes one assignment; ?shiftId= clears the whole
  // shift's live crew (the board's Clear button) so it can be rebuilt from
  // scratch. Draft assignments stay — the proposal review flow owns those.
  const id = url.searchParams.get('id');
  const shiftId = url.searchParams.get('shiftId');
  if (!id && !shiftId) return json({ error: 'id or shiftId is required' }, 400);

  if (shiftId) {
    const { data: rows, error: fetchError } = await db
      .from('shift_assignments')
      .select('*')
      .eq('shift_id', shiftId)
      .eq('is_draft', false);
    if (fetchError) return dbError(fetchError);
    const assignments = (rows ?? []) as ShiftAssignmentRow[];
    if (assignments.length === 0) return json({ ok: true, cleared: 0 });

    const { error } = await db
      .from('shift_assignments')
      .delete()
      .eq('shift_id', shiftId)
      .eq('is_draft', false);
    if (error) return dbError(error);

    const shift = await loadShiftLite(db, shiftId);
    const shiftDesc = shiftDescription(shift);
    const actor = actorFromGate(gate);
    for (const assignment of assignments) {
      await logScheduleChange(db, {
        actor,
        entityType: 'assignment',
        entityId: assignment.id,
        action: 'delete',
        summary: `Removed ${await staffNameOf(db, assignment.staff_id)} from ${shiftDesc} (cleared shift)`,
        details: { before: assignment },
      });
      if (shift) {
        await notifyAssignmentChange(db, {
          change: 'removed',
          shift,
          staffId: assignment.staff_id,
          assignment,
          actorEmail: actor.email,
        });
      }
    }

    return json({ ok: true, cleared: assignments.length });
  }

  // Snapshot before the delete so the change log can describe the row.
  const { data: existing, error: fetchError } = await db
    .from('shift_assignments')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (fetchError) return dbError(fetchError);
  if (!existing) return json({ error: 'Assignment not found' }, 404);

  const { error, count } = await db
    .from('shift_assignments')
    .delete({ count: 'exact' })
    .eq('id', id);
  if (error) return dbError(error);
  if (!count) return json({ error: 'Assignment not found' }, 404);

  const assignment = existing as ShiftAssignmentRow;
  const shift = await loadShiftLite(db, assignment.shift_id);
  const actor = actorFromGate(gate);
  await logScheduleChange(db, {
    actor,
    entityType: 'assignment',
    entityId: assignment.id,
    action: 'delete',
    summary: `Removed ${await staffNameOf(db, assignment.staff_id)} from ${shiftDescription(shift)}`,
    details: { before: assignment },
  });
  if (shift && !assignment.is_draft) {
    await notifyAssignmentChange(db, {
      change: 'removed',
      shift,
      staffId: assignment.staff_id,
      assignment,
      actorEmail: actor.email,
    });
  }

  return json({ ok: true });
};

/** What the person's inbox notice says changed: their hours only. */
function hoursDetail(diff: { before: Record<string, unknown>; after: Record<string, unknown> }) {
  const keys = ['starts_at', 'ends_at'].filter((key) => key in diff.after);
  const pick = (row: Record<string, unknown>) =>
    Object.fromEntries(keys.map((key) => [key, row[key]]));
  return summarizeDiff({ before: pick(diff.before), after: pick(diff.after) });
}
