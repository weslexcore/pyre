// Sub-request engine shared by the authed board route (/api/admin/shift-sub)
// and the signed email claim link (/api/schedule/sub-claim): claiming an open
// sub request swaps the shift assignment from the requester to the claimer,
// with the status transition as the first-come-first-served gate. Also the
// home of the small formatting helpers the sub emails use.

import { formatCompactTime, formatDutyList, isTrainedFor, todayEastern } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { listStaff } from '@/lib/auth/access';
import type { ShiftAssignmentRow, ShiftRow, StaffRow, SubRequestRow } from '@/lib/db';
import { sendToEach } from '@/lib/email/send-each';
import { adminEmails } from '@/lib/notifications/recipients';
import { notifySubEvent } from '@/lib/notifications/schedule';
import {
  type ChangeActor,
  describeShift,
  logScheduleChange,
  staffNameOf,
} from '@/lib/schedule/change-log';
import { loadDutyCatalog, loadDutyTraining } from '@/lib/schedule/duties';

/** "Thursday, August 14" from YYYY-MM-DD (dates are already ET wall-clock). */
export const formatDateLabel = (date: string): string =>
  new Date(`${date}T00:00:00`).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

/** "2:30p–8:30p" */
export const formatWindowLabel = (row: { starts_at: string; ends_at: string }): string =>
  `${formatCompactTime(row.starts_at)}–${formatCompactTime(row.ends_at)}`;

/** Everyone with a dashboard admin flag and an email — the notice audience. */
export async function listAdminRecipients(): Promise<string[]> {
  return adminEmails((await listStaff()) ?? []);
}

/**
 * Close out the pending swap offers on a sub request that just resolved
 * another way — taken outright, or cancelled. Best-effort: the sub is already
 * settled, so a failure here only leaves stale offers the board hides anyway
 * (it shows offers on open subs only).
 */
export async function declinePendingOffersForSub(db: SupabaseClient, subId: string): Promise<void> {
  const { error } = await db
    .from('sub_swap_offers')
    .update({ status: 'declined', decided_at: new Date().toISOString() })
    .eq('sub_request_id', subId)
    .eq('status', 'pending');
  if (error) console.warn('[shift-sub] declining swap offers failed:', error.message);
}

export type ClaimOutcome =
  | { outcome: 'claimed'; sub: SubRequestRow; shift: ShiftRow }
  | { outcome: 'already-claimed'; byName: string | null }
  | { outcome: 'cancelled' }
  | { outcome: 'not-found' }
  | { outcome: 'shift-gone' }
  | { outcome: 'past' }
  | { outcome: 'own-request' }
  | { outcome: 'already-assigned' }
  | { outcome: 'error'; message: string };

/**
 * Claim an open sub request for `claimerId`: flips the row to claimed (the
 * atomic first-come-first-served gate), swaps the assignment from the
 * requester to the claimer, logs both sides, and emails the admins that
 * cover was found. The caller has already authenticated the claimer (session
 * or signed link).
 */
export async function claimSubRequest(
  db: SupabaseClient,
  subRequestId: string,
  claimerId: string,
  actor: ChangeActor,
  scheduleUrl: string
): Promise<ClaimOutcome> {
  const { data: subRow, error: subError } = await db
    .from('sub_requests')
    .select('*')
    .eq('id', subRequestId)
    .maybeSingle();
  if (subError) return { outcome: 'error', message: subError.message };
  if (!subRow) return { outcome: 'not-found' };
  const sub = subRow as SubRequestRow;

  if (sub.status === 'cancelled') return { outcome: 'cancelled' };
  if (sub.status === 'claimed') {
    return {
      outcome: 'already-claimed',
      byName: sub.claimed_by_staff_id ? await staffNameOf(db, sub.claimed_by_staff_id) : null,
    };
  }
  if (sub.requester_staff_id === claimerId) return { outcome: 'own-request' };

  const { data: shiftRow, error: shiftError } = await db
    .from('shifts')
    .select('*')
    .eq('id', sub.shift_id)
    .maybeSingle();
  if (shiftError) return { outcome: 'error', message: shiftError.message };
  const shift = shiftRow as ShiftRow | null;
  if (!shift || shift.status !== 'active') return { outcome: 'shift-gone' };
  if (shift.shift_date < todayEastern()) return { outcome: 'past' };

  const { data: existing, error: existingError } = await db
    .from('shift_assignments')
    .select('id')
    .eq('shift_id', sub.shift_id)
    .eq('staff_id', claimerId)
    .maybeSingle();
  if (existingError) return { outcome: 'error', message: existingError.message };
  if (existing) return { outcome: 'already-assigned' };

  // The taker gets the requester's duties, except any that require training
  // they don't have — those stay with nobody, and the admins are told.
  const dutyCatalog = await loadDutyCatalog(db);
  let dutyTraining: Awaited<ReturnType<typeof loadDutyTraining>>;
  try {
    dutyTraining = await loadDutyTraining(db);
  } catch (e) {
    return { outcome: 'error', message: e instanceof Error ? e.message : String(e) };
  }
  const carried = sub.duties.filter((key) =>
    isTrainedFor(dutyCatalog, dutyTraining, claimerId, key)
  );
  const dropped = sub.duties.filter((key) => !carried.includes(key));
  const droppedLabel = dropped.length > 0 ? formatDutyList(dutyCatalog, dropped) : null;

  // The status transition is the claim gate: only one caller can move
  // open -> claimed, so a second click loses here rather than double-swapping.
  const { data: claimedRow, error: claimError } = await db
    .from('sub_requests')
    .update({
      status: 'claimed',
      claimed_by_staff_id: claimerId,
      claimed_at: new Date().toISOString(),
    })
    .eq('id', subRequestId)
    .eq('status', 'open')
    .select('*')
    .maybeSingle();
  if (claimError) return { outcome: 'error', message: claimError.message };
  if (!claimedRow) {
    const { data: lost } = await db
      .from('sub_requests')
      .select('claimed_by_staff_id')
      .eq('id', subRequestId)
      .maybeSingle();
    const winnerId = (lost?.claimed_by_staff_id as string | null) ?? null;
    return {
      outcome: 'already-claimed',
      byName: winnerId ? await staffNameOf(db, winnerId) : null,
    };
  }
  const claimed = claimedRow as SubRequestRow;

  // Swap: requester off (their assignment may already be gone — fine), the
  // claimer on with the window and duties captured at request time.
  const { data: removedRows, error: removeError } = await db
    .from('shift_assignments')
    .delete()
    .eq('shift_id', sub.shift_id)
    .eq('staff_id', sub.requester_staff_id)
    .select('*');
  if (removeError) return { outcome: 'error', message: removeError.message };
  const removed = (removedRows ?? [])[0] as ShiftAssignmentRow | undefined;

  const { data: insertedRow, error: insertError } = await db
    .from('shift_assignments')
    .insert({
      shift_id: sub.shift_id,
      staff_id: claimerId,
      starts_at: sub.starts_at,
      ends_at: sub.ends_at,
      duties: carried,
      notes: null,
    })
    .select('*')
    .single();
  if (insertError) {
    // Put things back the way they were so the request stays claimable.
    if (removed) {
      const { id: _dropped, ...restore } = removed;
      await db.from('shift_assignments').insert(restore);
    }
    await db
      .from('sub_requests')
      .update({ status: 'open', claimed_by_staff_id: null, claimed_at: null })
      .eq('id', subRequestId);
    return { outcome: 'error', message: insertError.message };
  }
  const assignment = insertedRow as ShiftAssignmentRow;

  // Anyone who offered a swap instead lost the race to a plain take.
  await declinePendingOffersForSub(db, sub.id);

  // Short names in the schedule's history, full names in the admins' email.
  const requester = await staffRow(db, sub.requester_staff_id);
  const claimer = await staffRow(db, claimerId);
  const requesterName = await staffNameOf(db, sub.requester_staff_id);
  const claimerName = await staffNameOf(db, claimerId);
  const shiftDesc = describeShift(shift);

  await logScheduleChange(db, {
    actor,
    entityType: 'sub_request',
    entityId: claimed.id,
    action: 'approve',
    summary: `${claimerName} took ${requesterName}'s ${shiftDesc} (sub claimed)`,
    details: { before: sub, after: claimed },
  });
  await logScheduleChange(db, {
    actor,
    entityType: 'assignment',
    entityId: assignment.id,
    action: 'create',
    summary: `Assigned ${claimerName} to ${shiftDesc} (sub for ${requesterName})${
      droppedLabel ? `; not trained on ${droppedLabel}, so it was left unassigned` : ''
    }`,
    details: { before: removed ?? null, after: assignment },
  });

  // Same news in the dashboard: the requester, and the admins.
  await notifySubEvent(db, {
    event: 'claimed',
    subId: claimed.id,
    shift,
    window: sub,
    requesterStaffId: sub.requester_staff_id,
    claimerStaffId: claimerId,
    actorEmail: actor.email,
  });

  // Close the loop for the admins — best-effort per recipient.
  const props = {
    takerName: claimer?.display_name ?? 'Unknown staff',
    requesterName: requester?.display_name ?? 'Unknown staff',
    shiftLabel: shift.label,
    dateLabel: formatDateLabel(shift.shift_date),
    timeLabel: formatWindowLabel(sub),
    scheduleUrl,
    ...(droppedLabel && { untrainedDuties: droppedLabel }),
  };
  await sendToEach(
    await listAdminRecipients(),
    () => ({ template: 'sub-claimed-notice', props, kind: 'transactional' }),
    'shift-sub'
  );

  return { outcome: 'claimed', sub: claimed, shift };
}

async function staffRow(db: SupabaseClient, staffId: string | null): Promise<StaffRow | null> {
  if (!staffId) return null;
  const { data } = await db.from('staff').select('*').eq('id', staffId).maybeSingle();
  return data as StaffRow | null;
}
