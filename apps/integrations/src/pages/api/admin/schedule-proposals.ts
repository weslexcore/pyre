// Review actions for agent draft proposals, from the schedule board:
//   approve      — accept the whole batch (draft rows go live)
//   discard      — reject the whole batch (draft rows deleted)
//   approve-day / discard-day { proposalId, date } — the same for one day of
//                  the batch: its draft shifts, assignments and off-shift duties
//   accept-item  — one draft shift/assignment/off-shift duty goes live
//   reject-item  — one draft shift/assignment/off-shift duty is deleted
//   dismiss-on-call { proposalId, shiftIds } — drop the draft's on-call
//                  suggestion for those shifts (the board's ✓ / ✗ on a day's
//                  "draft on call", after it has set that day's on-call by hand)
// Accepting an assignment on a still-draft shift accepts that shift too (a
// live assignment must never point at an invisible shift). When a proposal
// has no draft rows left after an item action, it auto-resolves to approved.

import { dutyLabel } from '@pyre/schedule-core';
import type { APIRoute } from 'astro';
import { assertSameOrigin, requireScheduleManage } from '@/lib/auth/admin';
import { getDb } from '@/lib/db';
import { dbError, json } from '@/lib/http/route';
import {
  notifyAssignmentChange,
  notifyProposalApproved,
  type ShiftForNotice,
} from '@/lib/notifications/schedule';
import {
  actorFromGate,
  describeShift,
  logScheduleChange,
  staffNameOf,
} from '@/lib/schedule/change-log';
import {
  acceptDraftRow,
  decideDraftDay,
  dropOnCallSuggestions,
  resolveProposalIfDone,
  settleOnCallForWeek,
} from '@/lib/schedule/draft-accept';
import { loadDutyCatalog } from '@/lib/schedule/duties';
import { DATE_RE } from '@/lib/schedule/validate';

export const prerender = false;

export const POST: APIRoute = async ({ cookies, request }) => {
  const gate = await requireScheduleManage(cookies);
  if (gate instanceof Response) return gate;

  const crossOrigin = assertSameOrigin(request);
  if (crossOrigin) return crossOrigin;

  if (!request.headers.get('content-type')?.includes('application/json')) {
    return json({ error: 'Content-Type must be application/json' }, 415);
  }

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const action = body.action;
  const now = new Date().toISOString();

  if (action === 'approve' || action === 'discard') {
    const proposalId = body.proposalId;
    if (typeof proposalId !== 'string' || !proposalId) {
      return json({ error: 'proposalId is required' }, 400);
    }

    const { data: proposal, error: fetchError } = await db
      .from('schedule_proposals')
      .select('id, status, week_start')
      .eq('id', proposalId)
      .maybeSingle();
    if (fetchError) return dbError(fetchError);
    if (!proposal) return json({ error: 'Proposal not found' }, 404);
    if (proposal.status !== 'draft') return json({ error: 'Proposal is not open' }, 409);

    // The draft crew, read before approval flips them live, so each person
    // can be told what they now have that week.
    const { data: draftAssignments } =
      action === 'approve'
        ? await db
            .from('shift_assignments')
            .select('staff_id, shift_id')
            .eq('proposal_id', proposalId)
            .eq('is_draft', true)
        : { data: null };

    const ops =
      action === 'approve'
        ? [
            db
              .from('shifts')
              .update({ is_draft: false })
              .eq('proposal_id', proposalId)
              .eq('is_draft', true),
            db
              .from('shift_assignments')
              .update({ is_draft: false })
              .eq('proposal_id', proposalId)
              .eq('is_draft', true),
            db
              .from('duty_assignments')
              .update({ is_draft: false })
              .eq('proposal_id', proposalId)
              .eq('is_draft', true),
            db
              .from('schedule_proposals')
              .update({ status: 'approved', decided_at: now })
              .eq('id', proposalId),
          ]
        : [
            db
              .from('shift_assignments')
              .delete()
              .eq('proposal_id', proposalId)
              .eq('is_draft', true),
            db.from('shifts').delete().eq('proposal_id', proposalId).eq('is_draft', true),
            db.from('duty_assignments').delete().eq('proposal_id', proposalId).eq('is_draft', true),
            db
              .from('schedule_proposals')
              .update({ status: 'discarded', decided_at: now })
              .eq('id', proposalId),
          ];
    for (const op of ops) {
      const { error } = await op;
      if (error) return dbError(error);
    }

    await logScheduleChange(db, {
      actor: actorFromGate(gate),
      entityType: 'proposal',
      entityId: proposalId,
      action: action === 'approve' ? 'approve' : 'discard',
      summary: `${action === 'approve' ? 'Approved' : 'Discarded'} draft schedule for week of ${proposal.week_start}`,
    });
    if (action === 'approve') {
      await settleOnCallForWeek(db, proposal.week_start as string, actorFromGate(gate));
      await notifyProposalApproved(db, {
        proposalId,
        weekStart: proposal.week_start as string,
        assignments: (draftAssignments ?? []) as { staff_id: string; shift_id: string }[],
        actorEmail: actorFromGate(gate).email,
      });
    }

    return json({ ok: true });
  }

  if (action === 'approve-day' || action === 'discard-day') {
    const { proposalId, date } = body;
    if (typeof proposalId !== 'string' || !proposalId) {
      return json({ error: 'proposalId is required' }, 400);
    }
    if (typeof date !== 'string' || !DATE_RE.test(date)) {
      return json({ error: 'date must be YYYY-MM-DD' }, 400);
    }
    const { data: proposal, error: fetchError } = await db
      .from('schedule_proposals')
      .select('id, status')
      .eq('id', proposalId)
      .maybeSingle();
    if (fetchError) return dbError(fetchError);
    if (!proposal) return json({ error: 'Proposal not found' }, 404);
    if (proposal.status !== 'draft') return json({ error: 'Proposal is not open' }, 409);

    const approve = action === 'approve-day';
    const actor = actorFromGate(gate);
    const decided = await decideDraftDay(db, { proposalId, date, approve, actor });
    if ('error' in decided) return dbError(decided.error);
    if (decided.count === 0) {
      return json({ error: 'Nothing left to review on that day' }, 409);
    }

    await logScheduleChange(db, {
      actor,
      entityType: 'proposal',
      entityId: proposalId,
      action: approve ? 'approve' : 'discard',
      summary: `${approve ? 'Approved' : 'Discarded'} the draft for ${date}`,
      details: { date, items: decided.count },
    });

    // Each person now on a live shift hears, as when they're accepted one by one.
    if (approve) {
      const shiftById = new Map(decided.shifts.map((s) => [s.id, s]));
      for (const a of decided.assignments) {
        const shift = shiftById.get(a.shift_id);
        if (!shift) continue;
        await notifyAssignmentChange(db, {
          change: 'added',
          shift: { ...shift, is_draft: false },
          staffId: a.staff_id,
          assignment: { starts_at: a.starts_at, ends_at: a.ends_at },
          actorEmail: actor.email,
        });
      }
    }

    await resolveProposalIfDone(db, proposalId);
    return json({ ok: true });
  }

  if (action === 'accept-item' || action === 'reject-item') {
    const kind = body.kind;
    const id = body.id;
    if (
      (kind !== 'shift' && kind !== 'assignment' && kind !== 'duty') ||
      typeof id !== 'string' ||
      !id
    ) {
      return json({ error: "kind ('shift'|'assignment'|'duty') and id are required" }, 400);
    }

    // A drafted off-shift duty day: no parent shift, no notice beyond the log.
    if (kind === 'duty') {
      const { data: dutyRow, error: dutyError } = await db
        .from('duty_assignments')
        .select('id, proposal_id, is_draft, duty_key, duty_date, staff_id')
        .eq('id', id)
        .maybeSingle();
      if (dutyError) return dbError(dutyError);
      if (!dutyRow?.is_draft) return json({ error: 'Draft item not found' }, 404);
      const accepted = action === 'accept-item';
      if (accepted) {
        const acceptError = await acceptDraftRow(db, {
          kind: 'duty',
          id,
          proposalId: dutyRow.proposal_id as string | null,
        });
        if (acceptError) return json({ error: acceptError }, 500);
      } else {
        const { error } = await db.from('duty_assignments').delete().eq('id', id);
        if (error) return dbError(error);
        if (dutyRow.proposal_id) await resolveProposalIfDone(db, dutyRow.proposal_id as string);
      }
      await logScheduleChange(db, {
        actor: actorFromGate(gate),
        entityType: 'duty_assignment',
        entityId: id,
        action: accepted ? 'accept_item' : 'reject_item',
        summary: `${accepted ? 'Accepted' : 'Rejected'} draft ${dutyLabel(await loadDutyCatalog(db), dutyRow.duty_key as string)} on ${dutyRow.duty_date} for ${await staffNameOf(db, dutyRow.staff_id as string)}`,
        details: { proposalId: dutyRow.proposal_id },
      });
      return json({ ok: true });
    }
    const table = kind === 'shift' ? 'shifts' : 'shift_assignments';

    // Plain string keeps supabase-js from literal-parsing the ternary select
    // (the union of column lists defeats its parser); shape the row ourselves.
    const columns: string =
      kind === 'shift'
        ? 'id, proposal_id, is_draft, label, shift_date'
        : 'id, proposal_id, is_draft, shift_id, staff_id, starts_at, ends_at';
    const { data, error: fetchError } = await db
      .from(table)
      .select(columns)
      .eq('id', id)
      .maybeSingle();
    if (fetchError) return dbError(fetchError);
    const row = data as {
      id: string;
      proposal_id: string | null;
      is_draft: boolean;
      shift_id?: string;
      staff_id?: string;
      starts_at?: string;
      ends_at?: string;
      label?: string;
      shift_date?: string;
    } | null;
    if (!row || !row.is_draft) return json({ error: 'Draft item not found' }, 404);

    if (action === 'accept-item') {
      const acceptError = await acceptDraftRow(db, {
        kind,
        id,
        shiftId: row.shift_id,
        proposalId: row.proposal_id,
      });
      if (acceptError) return json({ error: acceptError }, 500);
    } else {
      const { error } = await db.from(table).delete().eq('id', id);
      if (error) return dbError(error);
    }

    const accepted = action === 'accept-item';
    const itemDescription =
      kind === 'shift'
        ? `draft shift ${describeShift(row as { label: string; shift_date: string })}`
        : `draft assignment for ${await staffNameOf(db, row.staff_id as string)}`;
    await logScheduleChange(db, {
      actor: actorFromGate(gate),
      entityType: kind === 'shift' ? 'shift' : 'assignment',
      entityId: row.id,
      action: accepted ? 'accept_item' : 'reject_item',
      summary: `${accepted ? 'Accepted' : 'Rejected'} ${itemDescription}`,
      details: { proposalId: row.proposal_id },
    });

    // An accepted assignment is live now (its shift too), so its person hears.
    if (accepted && kind === 'assignment' && row.shift_id && row.staff_id) {
      const { data: shiftRow } = await db
        .from('shifts')
        .select('id, label, shift_date, starts_at, ends_at')
        .eq('id', row.shift_id)
        .maybeSingle();
      if (shiftRow) {
        await notifyAssignmentChange(db, {
          change: 'added',
          shift: { ...(shiftRow as ShiftForNotice), is_draft: false },
          staffId: row.staff_id,
          assignment:
            row.starts_at && row.ends_at
              ? { starts_at: row.starts_at, ends_at: row.ends_at }
              : null,
          actorEmail: actorFromGate(gate).email,
        });
      }
    }

    // Auto-resolve the proposal when nothing is left to review (the accept
    // path already did this inside acceptDraftRow).
    if (!accepted && row.proposal_id) await resolveProposalIfDone(db, row.proposal_id);
    return json({ ok: true });
  }

  if (action === 'dismiss-on-call') {
    const proposalId = body.proposalId;
    const shiftIds = body.shiftIds;
    if (typeof proposalId !== 'string' || !proposalId) {
      return json({ error: 'proposalId is required' }, 400);
    }
    if (!Array.isArray(shiftIds) || !shiftIds.every((id) => typeof id === 'string')) {
      return json({ error: 'shiftIds must be a list of shift ids' }, 400);
    }
    const { data: proposal, error: fetchError } = await db
      .from('schedule_proposals')
      .select('id, status')
      .eq('id', proposalId)
      .maybeSingle();
    if (fetchError) return dbError(fetchError);
    if (!proposal) return json({ error: 'Proposal not found' }, 404);
    if (proposal.status !== 'draft') return json({ error: 'That draft is no longer open' }, 409);
    const error = await dropOnCallSuggestions(db, proposalId, shiftIds as string[]);
    if (error) return dbError(error);
    return json({ ok: true });
  }

  return json({ error: 'Unknown action' }, 400);
};
