// Dashboard access lookup: who may see the admin dashboard, and which pages.
// Source of truth is the `staff` table (one row per person — dashboard access
// and the scheduling roster in one place, managed from /admin/users); the
// ADMIN_EMAILS / STAFF_EMAILS env vars survive only as a bootstrap fallback
// while the table holds no admin row (or Supabase is unreachable), so a fresh
// deployment can never lock every admin out.

import { ADMIN_TOOLS, BUSINESS_DATA } from '@/components/admin/adminTools';
import { cachedQuery } from '@/lib/cached-query';
import { canUseDashboard } from '@/lib/sops/levels';
import { getDb, type StaffRow } from '../db';

export interface DashboardAccess {
  isAdmin: boolean;
  /** Admin page hrefs this user may view — for admins too, who hold pages
   * like everyone else (admin unlocks the manage side of those pages). */
  pages: string[];
  /** 'env' = bootstrap allowlist fallback, no staff row matched. */
  source: 'db' | 'env';
}

// Pages the env STAFF_EMAILS fallback maps to — the two tools that were
// staff-accessible under the old allowlist contract.
const ENV_STAFF_PAGES = ['/admin/schedule', '/admin/water'];

// The bootstrap ADMIN_EMAILS fallback opens every page: it exists so the first
// admin can reach /admin/users and set the real grants.
const ENV_ADMIN_PAGES = [...ADMIN_TOOLS.map((tool) => tool.href), BUSINESS_DATA];

// The roster is tiny (a dozen rows), so cache the whole table briefly rather
// than querying per request. Mutations in /api/admin/users invalidate it. A
// stale roster beats falling back to env vars mid-flight.
const staffCache = cachedQuery(async () => {
  const db = getDb();
  if (!db) return null;
  const { data, error } = await db.from('staff').select('*').order('display_name');
  if (error) {
    console.error('[access] staff fetch failed:', error.message);
    return null;
  }
  return data as StaffRow[];
});

export function invalidateAccessCache(): void {
  staffCache.invalidate();
}

/** All staff rows (cached ~30s), or null when Supabase is down. */
export function listStaff(force = false): Promise<StaffRow[] | null> {
  return staffCache.get(force);
}

/** Whether this row grants any dashboard access at all (vs roster-only). */
export function hasDashboardAccess(row: StaffRow): boolean {
  return row.is_admin || row.pages.length > 0;
}

function envList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Access for a signed-in user, and the email the app should know them by.
 * staff.user_id settles whose row it is (as public.current_staff_id() does
 * for RLS), because the email in a session can be behind the staff table:
 * someone who just changed theirs on /admin/account still carries the old one
 * in their other browsers until the token refreshes. When the two disagree
 * the roster is read again, in case it is this instance's copy that is old.
 */
export async function getSessionAccess(user: {
  id: string;
  email: string;
}): Promise<{ access: DashboardAccess | null; email: string }> {
  const ownRow = (rows: StaffRow[] | null) => rows?.find((r) => r.user_id === user.id);
  let own = ownRow(await listStaff());
  if (own?.email !== user.email) own = ownRow(await listStaff(true));
  const email = own?.email ?? user.email;
  return { access: email ? await getAccess(email) : null, email };
}

export interface EnvAllowlistEntry {
  email: string;
  isAdmin: boolean;
  pages: string[];
}

/**
 * Everyone named by the ADMIN_EMAILS / STAFF_EMAILS env vars, with the access
 * the bootstrap fallback would give them. /admin/users lists these alongside
 * the staff rows so legacy allowlist entries stay visible and can be imported.
 */
export function getEnvAllowlist(): EnvAllowlistEntry[] {
  const admins = envList(import.meta.env.ADMIN_EMAILS);
  const adminSet = new Set(admins);
  return [
    ...admins.map((email) => ({ email, isAdmin: true, pages: ENV_ADMIN_PAGES })),
    ...envList(import.meta.env.STAFF_EMAILS)
      .filter((email) => !adminSet.has(email))
      .map((email) => ({ email, isAdmin: false, pages: ENV_STAFF_PAGES })),
  ];
}

/** Resolve what `email` may do on the dashboard; null = no access at all. */
export async function getAccess(email: string): Promise<DashboardAccess | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;

  const rows = await listStaff();
  const row = rows?.find((r) => r.email === normalized);
  // A row without access is a roster-only person (scheduled, but no dashboard)
  // — they fall through to the same env check as anyone unknown. Every page
  // comes from the row's explicit grants; nothing is implied by a role.
  if (row && canUseDashboard(row)) {
    return { isAdmin: row.is_admin, pages: row.pages, source: 'db' };
  }

  // Env fallback applies only while no admin row exists (bootstrap phase, or
  // Supabase unreachable). Once an admin is in the table, it is authoritative
  // — dashboard revocations must actually revoke.
  const hasDbAdmin = rows?.some((r) => r.is_admin) ?? false;
  if (!hasDbAdmin) {
    if (envList(import.meta.env.ADMIN_EMAILS).includes(normalized)) {
      return { isAdmin: true, pages: ENV_ADMIN_PAGES, source: 'env' };
    }
    if (envList(import.meta.env.STAFF_EMAILS).includes(normalized)) {
      return { isAdmin: false, pages: ENV_STAFF_PAGES, source: 'env' };
    }
  }

  return null;
}
