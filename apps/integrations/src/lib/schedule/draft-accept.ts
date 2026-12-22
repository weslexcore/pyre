// Shared "this draft row goes live" mechanics, used by the proposal review
// actions (✓ on an item) and by the edit routes — editing a draft shift or
// assignment counts as accepting it, so an admin can tweak the agent's
// recommendation and land it on the schedule in one move.

import { addDays } from '@pyre/schedule-core';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import type { ChangeActor } from '@/lib/schedule/change-log';
import { fillOnCall } from '@/lib/schedule/on-call';

/** Who the log credits when a proposal closes itself after its last item. */
const RESOLVE_ACTOR: ChangeActor = { kind: 'system', email: null, label: 'Draft review' };

/**
 * Flip a draft row live: clear is_draft, and for an assignment also clear the
 * parent shift's (a live assignment must never reference a draft shift). Then
 * auto-resolve the owning proposal to approved when no draft rows remain.
 * Returns an error message, or null on success.
 */
export async function acceptDraftRow(
  db: SupabaseClient,
  item: {
    kind: 'shift' | 'assignment' | 'duty';
    id: string;
    /** The assignment's parent shift — required when kind is 'assignment'. */
    shiftId?: string;
    proposalId: string | null;
  }
): Promise<string | null> {
  const table =
    item.kind === 'shift'
      ? 'shifts'
      : item.kind === 'duty'
        ? 'duty_assignments'
        : 'shift_assignments';
  const { error } = await db.from(table).update({ is_draft: false }).eq('id', item.id);
  if (error) return error.message;

  if (item.kind === 'assignment' && item.shiftId) {
    const { error: shiftError } = await db
      .from('shifts')
      .update({ is_draft: false })
      .eq('id', item.shiftId)
      .eq('is_draft', true);
    if (shiftError) return shiftError.message;
  }

  if (item.proposalId) await resolveProposalIfDone(db, item.proposalId);
  return null;
}

/** Take the draft's on-call suggestion for these shifts off the proposal. */
export async function dropOnCallSuggestions(
  db: SupabaseClient,
  proposalId: string,
  shiftIds: string[]
): Promise<PostgrestError | null> {
  const { data, error } = await db
    .from('schedule_proposals')
    .select('summary')
    .eq('id', proposalId)
    .single();
  if (error) return error;
  const summary = (data.summary ?? {}) as Record<string, unknown>;
  const onCall = Array.isArray(summary.onCall) ? summary.onCall : [];
  const drop = new Set(shiftIds);
  const kept = onCall.filter(
    (r) => !(r && typeof r === 'object' && drop.has(String((r as { shiftId?: unknown }).shiftId)))
  );
  if (kept.length === onCall.length) return null;
  const { error: updateError } = await db
    .from('schedule_proposals')
    .update({ summary: { ...summary, onCall: kept } })
    .eq('id', proposalId);
  return updateError;
}

interface DraftDayShift {
  id: string;
  label: string;
  shift_date: string;
  starts_at: string;
  ends_at: string;
}

interface DraftDayAssignment {
  id: string;
  shift_id: string;
  staff_id: string;
  starts_at: string;
  ends_at: string;
}

/**
 * Take one day of a proposal live, or delete it: its draft shifts, the draft
 * assignments on any shift that day, and its draft off-shift duties. An
 * approved day's on-call is planned from what went live; either way the
 * draft's on-call suggestion for the day is settled and dropped. The caller
 * closes the proposal (resolveProposalIfDone). `count` is how many draft rows
 * were decided.
 */
export async function decideDraftDay(
  db: SupabaseClient,
  opts: { proposalId: string; date: string; approve: boolean; actor: ChangeActor }
): Promise<
  | { count: number; shifts: DraftDayShift[]; assignments: DraftDayAssignment[] }
  | { error: PostgrestError }
> {
  const { proposalId, date, approve, actor } = opts;
  const [shiftsRes, dutiesRes] = await Promise.all([
    db
      .from('shifts')
      .select('id, label, shift_date, starts_at, ends_at, is_draft, proposal_id')
      .eq('shift_date', date),
    db
      .from('duty_assignments')
      .select('id')
      .eq('proposal_id', proposalId)
      .eq('duty_date', date)
      .eq('is_draft', true),
  ]);
  const readError = shiftsRes.error ?? dutiesRes.error;
  if (readError) return { error: readError };
  const shifts = (shiftsRes.data ?? []) as Array<
    DraftDayShift & { is_draft: boolean; proposal_id: string | null }
  >;
  const dayShiftIds = shifts.map((s) => s.id);

  let assignments: DraftDayAssignment[] = [];
  if (dayShiftIds.length > 0) {
    const { data, error } = await db
      .from('shift_assignments')
      .select('id, shift_id, staff_id, starts_at, ends_at')
      .eq('proposal_id', proposalId)
      .eq('is_draft', true)
      .in('shift_id', dayShiftIds);
    if (error) return { error };
    assignments = (data ?? []) as DraftDayAssignment[];
  }

  // Shifts go live before the people on them, and are deleted after them.
  const shiftStep = {
    table: 'shifts',
    ids: shifts.filter((s) => s.is_draft && s.proposal_id === proposalId).map((s) => s.id),
  };
  const assignmentStep = { table: 'shift_assignments', ids: assignments.map((a) => a.id) };
  const dutyStep = {
    table: 'duty_assignments',
    ids: ((dutiesRes.data ?? []) as Array<{ id: string }>).map((d) => d.id),
  };
  const steps = approve
    ? [shiftStep, assignmentStep, dutyStep]
    : [assignmentStep, shiftStep, dutyStep];
  const count = steps.reduce((sum, step) => sum + step.ids.length, 0);
  if (count === 0) return { count, shifts, assignments };

  for (const { table, ids } of steps) {
    if (ids.length === 0) continue;
    const { error } = approve
      ? await db.from(table).update({ is_draft: false }).in('id', ids)
      : await db.from(table).delete().in('id', ids).eq('is_draft', true);
    if (error) return { error };
  }

  // On-call is best-effort, as in settleOnCallForWeek.
  if (approve) {
    const filled = await fillOnCall(db, {
      start: date,
      end: date,
      actor,
      why: `Draft for ${date} approved`,
    });
    if ('error' in filled) {
      console.warn('[draft-accept] on-call re-plan failed:', filled.error.message);
    }
  }
  const dropError = await dropOnCallSuggestions(db, proposalId, dayShiftIds);
  if (dropError) console.warn('[draft-accept] on-call drop failed:', dropError.message);

  return { count, shifts, assignments };
}

/**
 * Once a draft week has gone live, re-plan its on-call from what actually
 * landed (the proposal's onCall was the recommendation for the whole draft;
 * rejected items may have changed the answer). Best-effort: a failure is
 * warned and the board's Auto on-call fixes it.
 */
export async function settleOnCallForWeek(
  db: SupabaseClient,
  weekStart: string,
  actor: ChangeActor
): Promise<void> {
  const result = await fillOnCall(db, {
    start: weekStart,
    end: addDays(weekStart, 6),
    actor,
    why: `Draft for week of ${weekStart} approved`,
  });
  if ('error' in result) {
    console.warn('[draft-accept] on-call re-plan failed:', result.error.message);
  }
}

/**
 * Mark a proposal approved once nothing in it is left to review, and settle
 * that week's on-call. Best-effort: a failed count just leaves the proposal
 * open for the next action to close.
 */
export async function resolveProposalIfDone(db: SupabaseClient, proposalId: string): Promise<void> {
  const [shiftsLeft, assignmentsLeft, dutiesLeft] = await Promise.all([
    db
      .from('shifts')
      .select('id', { count: 'exact', head: true })
      .eq('proposal_id', proposalId)
      .eq('is_draft', true),
    db
      .from('shift_assignments')
      .select('id', { count: 'exact', head: true })
      .eq('proposal_id', proposalId)
      .eq('is_draft', true),
    db
      .from('duty_assignments')
      .select('id', { count: 'exact', head: true })
      .eq('proposal_id', proposalId)
      .eq('is_draft', true),
  ]);
  const left = [shiftsLeft, assignmentsLeft, dutiesLeft];
  if (left.every((r) => !r.error && !r.count)) {
    const { data } = await db
      .from('schedule_proposals')
      .update({ status: 'approved', decided_at: new Date().toISOString() })
      .eq('id', proposalId)
      .eq('status', 'draft')
      .select('week_start');
    // Only the call that actually closed it settles on-call.
    const closed = (data ?? [])[0] as { week_start: string } | undefined;
    if (closed) await settleOnCallForWeek(db, closed.week_start, RESOLVE_ACTOR);
  }
}
