// Time-off entries (trip ranges + recurring weekly patterns) for
// /admin/schedule/availability. Entries auto-approve — there is no status
// workflow; conflicts with existing assignments are surfaced by the UI, not
// blocked here. Managers (schedule:manage / admins) work on anyone's entries;
// everyone else with the schedule page manages only their own — "own" means
// the staff row whose email matches their login.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { APIRoute } from 'astro';
import { hasScheduleManage } from '@/components/admin/adminTools';
import { type AdminGate, requirePage } from '@/lib/auth/admin';
import { getDb, type StaffRow, type TimeOffRow } from '@/lib/db';
import { dbError, gateMutation, json, readJsonBody } from '@/lib/http/route';
import {
  actorFromGate,
  changedFields,
  describeTimeOff,
  logScheduleChange,
  staffNameOf,
  summarizeDiff,
} from '@/lib/schedule/change-log';
import { parseTimeOffEntry } from '@/lib/schedule/time-off-validate';

export const prerender = false;

export const GET: APIRoute = async ({ cookies, url }) => {
  const gate = await requirePage(cookies, '/admin/schedule');
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  let query = db.from('time_off').select('*').order('created_at', { ascending: false });
  const staffId = url.searchParams.get('staffId');
  if (staffId) query = query.eq('staff_id', staffId);

  const { data, error } = await query;
  if (error) return dbError(error);

  // Other people's time off is manage-side information — employees only ever
  // read their own entries, whatever staffId the request asked for.
  let entries = (data ?? []) as TimeOffRow[];
  if (!hasScheduleManage(gate.access)) {
    const own = await selfStaffId(db, gate);
    entries = entries.filter((e) => own !== null && e.staff_id === own);
  }

  return json({ entries });
};

/**
 * The staff row belonging to the caller's login email, or null when their
 * login isn't linked to the roster. Employees may only touch entries for this
 * row.
 */
async function selfStaffId(db: SupabaseClient, gate: AdminGate): Promise<string | null> {
  const email = (gate.user.email ?? '').toLowerCase();
  if (!email) return null;

  const { data } = await db.from('staff').select('id, email');
  const rows = (data ?? []) as Pick<StaffRow, 'id' | 'email'>[];
  return rows.find((s) => (s.email ?? '').toLowerCase() === email)?.id ?? null;
}

/**
 * Gate for mutations: any schedule-page holder passes, but non-managers get
 * back the single staff id they may act on (ownStaffId; null = their login
 * has no roster row, so they may touch nothing).
 */
async function gateSchedule(
  cookies: Parameters<APIRoute>[0]['cookies'],
  request: Request,
  db: SupabaseClient
): Promise<{ gate: AdminGate; canManage: boolean; ownStaffId: string | null } | Response> {
  const gate = await gateMutation(cookies, request, '/admin/schedule');
  if (gate instanceof Response) return gate;

  const canManage = hasScheduleManage(gate.access);
  return { gate, canManage, ownStaffId: canManage ? null : await selfStaffId(db, gate) };
}

const OWN_ONLY_ERROR = 'You can only manage your own time off';

export const POST: APIRoute = async ({ cookies, request }) => {
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const auth = await gateSchedule(cookies, request, db);
  if (auth instanceof Response) return auth;

  const body = await readJsonBody(request);
  if (body instanceof Response) return body;

  const columns = parseTimeOffEntry(body);
  if (typeof columns === 'string') return json({ error: columns }, 400);

  if (!auth.canManage && columns.staff_id !== auth.ownStaffId) {
    return json({ error: OWN_ONLY_ERROR }, 403);
  }

  const { data, error } = await db
    .from('time_off')
    .insert({ ...columns, created_by: auth.canManage ? 'admin' : 'staff' })
    .select('*')
    .single();
  if (error) return dbError(error);

  const entry = data as TimeOffRow;
  await logScheduleChange(db, {
    actor: actorFromGate(auth.gate),
    entityType: 'time_off',
    entityId: entry.id,
    action: 'create',
    summary: `Added time off — ${describeTimeOff(await staffNameOf(db, entry.staff_id), entry)}`,
    details: { after: entry },
  });

  return json({ entry }, 201);
};

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const auth = await gateSchedule(cookies, request, db);
  if (auth instanceof Response) return auth;

  const body = await readJsonBody(request);
  if (body instanceof Response) return body;

  const id = body.id;
  if (typeof id !== 'string' || !id) return json({ error: 'id is required' }, 400);

  const columns = parseTimeOffEntry(body);
  if (typeof columns === 'string') return json({ error: columns }, 400);

  const { data: existing, error: fetchError } = await db
    .from('time_off')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (fetchError) return dbError(fetchError);

  if (!auth.canManage) {
    // Both the existing entry and its new shape must stay their own.
    if (columns.staff_id !== auth.ownStaffId) return json({ error: OWN_ONLY_ERROR }, 403);
    if (existing && existing.staff_id !== auth.ownStaffId) {
      return json({ error: OWN_ONLY_ERROR }, 403);
    }
  }

  const { data, error } = await db
    .from('time_off')
    .update(columns)
    .eq('id', id)
    .select('*')
    .maybeSingle();
  if (error) return dbError(error);
  if (!data) return json({ error: 'Entry not found' }, 404);

  const entry = data as TimeOffRow;
  const diff = existing ? changedFields(existing as Record<string, unknown>, columns) : null;
  if (diff) {
    await logScheduleChange(db, {
      actor: actorFromGate(auth.gate),
      entityType: 'time_off',
      entityId: entry.id,
      action: 'update',
      summary: `Updated time off — ${describeTimeOff(await staffNameOf(db, entry.staff_id), entry)}: ${summarizeDiff(diff)}`,
      details: diff,
    });
  }

  return json({ entry });
};

export const DELETE: APIRoute = async ({ cookies, request, url }) => {
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const auth = await gateSchedule(cookies, request, db);
  if (auth instanceof Response) return auth;

  const id = url.searchParams.get('id');
  if (!id) return json({ error: 'id is required' }, 400);

  // Snapshot before the delete: ownership check for non-managers, change-log
  // description for everyone.
  const { data: existing, error: fetchError } = await db
    .from('time_off')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (fetchError) return dbError(fetchError);
  if (!existing) return json({ error: 'Entry not found' }, 404);
  if (!auth.canManage && existing.staff_id !== auth.ownStaffId) {
    return json({ error: OWN_ONLY_ERROR }, 403);
  }

  const { error, count } = await db.from('time_off').delete({ count: 'exact' }).eq('id', id);
  if (error) return dbError(error);
  if (!count) return json({ error: 'Entry not found' }, 404);

  const entry = existing as TimeOffRow;
  await logScheduleChange(db, {
    actor: actorFromGate(auth.gate),
    entityType: 'time_off',
    entityId: entry.id,
    action: 'delete',
    summary: `Deleted time off — ${describeTimeOff(await staffNameOf(db, entry.staff_id), entry)}`,
    details: { before: entry },
  });

  return json({ ok: true });
};
