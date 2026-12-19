// Read endpoint for the schedule change log (/admin/schedule/changes).
// Gated on schedule:changes (or an admin holding the schedule page) — the log
// names who did what (including staff members' own time-off edits), so it is
// not part of the plain schedule page grant. Newest
// first, keyset-paginated on created_at via `before`.

import type { APIRoute } from 'astro';
import { hasScheduleChanges } from '@/components/admin/adminTools';
import { requireAccess } from '@/lib/auth/admin';
import { getDb } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { dbError, json } from '@/lib/http/route';
import type { ChangeEntityType, ScheduleChangeRow } from '@/lib/schedule/change-log';
import { getPeopleFirstNames } from '@/lib/sops/people';

export const prerender = false;

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

const ENTITY_TYPES: ChangeEntityType[] = [
  'shift',
  'assignment',
  'time_off',
  'proposal',
  'sync',
  'request',
  'sub_request',
  'agent_instructions',
  'staff_prefs',
  'duty_assignment',
  'duty_training',
  'swap_offer',
  'pay_period',
];

export const GET: APIRoute = async ({ cookies, url }) => {
  const gate = await requireAccess(cookies, hasScheduleChanges);
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const rawLimit = Number(url.searchParams.get('limit') ?? DEFAULT_LIMIT);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_LIMIT)
    : DEFAULT_LIMIT;

  let query = db
    .from('schedule_changes')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);

  const entityType = url.searchParams.get('entityType');
  if (entityType) {
    if (!ENTITY_TYPES.includes(entityType as ChangeEntityType)) {
      return json({ error: `entityType must be one of ${ENTITY_TYPES.join(', ')}` }, 400);
    }
    query = query.eq('entity_type', entityType);
  }

  // Cursor for "load more": the created_at of the oldest row already shown.
  const before = url.searchParams.get('before');
  if (before) {
    if (Number.isNaN(Date.parse(before))) {
      return json({ error: 'before must be an ISO timestamp' }, 400);
    }
    query = query.lt('created_at', before);
  }

  const { data, error } = await query;
  if (error) return dbError(error);

  // The stored label is the full name; the schedule shows people by first name.
  const rows = (data ?? []) as ScheduleChangeRow[];
  const names = await getPeopleFirstNames(rows.map((row) => row.actor_email ?? ''));
  const entries = rows.map((row) => ({
    ...row,
    actor_label: names[normalizeEmail(row.actor_email)] ?? row.actor_label,
  }));
  return json({ entries, hasMore: entries.length === limit });
};
