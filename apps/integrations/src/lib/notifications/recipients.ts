// Who an automatic notification reaches, decided over the staff roster —
// pure functions over StaffRow[] so the rules are testable, with the roster
// fetched by the callers (the cached listStaff in lib/auth/access).
//
// Everyone who can use the dashboard (canUseDashboard: an admin, or anyone
// granted a page) can open the inbox — being on the schedule is not
// required, so an admin who never works a shift or a marketer granted
// Campaigns still hears about things. Whether they can open the page an event lives on is a separate
// question, answered per event: an SOP notice only goes to people who can
// read that SOP, and a schedule notice reaches the person scheduled either
// way but links to the board only when they hold the schedule page.

import { canViewPage, LOST_FOUND_MANAGE } from '@/components/admin/adminTools';
import { canViewBoard } from '@/lib/boards/access';
import { BOARDS_HREF } from '@/lib/boards/types';
import type { StaffRow } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { isAgentActor, PYRE_AGENT_NAME } from '@/lib/pyre-agent/mention';
import {
  canUseDashboard,
  canViewSop,
  roleForStaffRow,
  type SopAccessFields,
} from '@/lib/sops/levels';

export type RosterRow = Pick<
  StaffRow,
  'id' | 'email' | 'display_name' | 'active' | 'is_admin' | 'is_shift_lead' | 'pages'
>;

function emailOf(row: RosterRow): string {
  return normalizeEmail(row.email);
}

/** Roster rows that can receive anything at all. */
export function dashboardRecipients(rows: RosterRow[]): RosterRow[] {
  return rows.filter((row) => canUseDashboard(row) && emailOf(row));
}

export function adminEmails(rows: RosterRow[]): string[] {
  return adminsPlus(rows);
}

/**
 * Everyone who could open the SOP: holds the SOP page and may read this
 * document under its grants. The editor is dropped by the notifier.
 */
export function sopUpdateRecipients(rows: RosterRow[], sop: SopAccessFields): string[] {
  return dashboardRecipients(rows)
    .filter(
      (row) =>
        canViewPage(accessOf(row), '/admin/sops') &&
        canViewSop({ role: roleForStaffRow(row), email: emailOf(row) }, sop)
    )
    .map(emailOf);
}

/**
 * Everyone who could open one board: the whole /admin/boards page, or a
 * `board:<slug>` grant for this board in particular. This is who a lead
 * arriving from the web wakes up — the community manager working the rental
 * pipeline, not the whole roster.
 */
export function boardRecipients(rows: RosterRow[], slug: string): string[] {
  return dashboardRecipients(rows)
    .filter((row) => canViewBoard(accessOf(row), slug))
    .map(emailOf);
}

/** Whether this person can open the boards tool at all (for a notice's link). */
export function canOpenBoards(row: RosterRow): boolean {
  return canViewPage(accessOf(row), BOARDS_HREF);
}

/** Whether this person can open the schedule board (for the notice's link). */
export function canOpenSchedule(row: RosterRow): boolean {
  return canViewPage(accessOf(row), '/admin/schedule');
}

/** Roster row by staff id, for turning an assignment's staff_id into a person. */
export function rosterById(rows: RosterRow[]): Map<string, RosterRow> {
  return new Map(rows.map((row) => [row.id, row]));
}

/** Roster row by lowercased email. */
export function rosterByEmail(rows: RosterRow[]): Map<string, RosterRow> {
  const map = new Map<string, RosterRow>();
  for (const row of rows) {
    const email = emailOf(row);
    if (email) map.set(email, row);
  }
  return map;
}

/** Display name for an email, falling back to the local part. */
export function nameFor(rows: RosterRow[], email: string | null | undefined): string {
  const normalized = (email ?? '').trim().toLowerCase();
  if (!normalized) return 'Someone';
  if (isAgentActor(normalized)) return PYRE_AGENT_NAME;
  const row = rosterByEmail(rows).get(normalized);
  const name = (row?.display_name ?? '').trim();
  if (name) return name;
  return normalized.includes('@') ? normalized.slice(0, normalized.indexOf('@')) : normalized;
}

/** The page-access shape canViewPage and friends take, from a roster row. */
export function accessOf(row: Pick<RosterRow, 'is_admin' | 'pages'>): {
  isAdmin: boolean;
  pages: string[];
} {
  return { isAdmin: row.is_admin, pages: row.pages ?? [] };
}

/**
 * Admins, plus anyone granted `grant` (a manage permission like
 * incidents:manage) — who a management-level alert reaches.
 */
export function adminsPlus(rows: RosterRow[], grant?: string): string[] {
  return dashboardRecipients(rows)
    .filter((row) => row.is_admin || (!!grant && (row.pages ?? []).includes(grant)))
    .map(emailOf);
}

/**
 * Who may be chosen for a page's alerts in Settings: dashboard users who are
 * admins or can open the page. The alert links there, and the in-app half
 * needs a dashboard account to land in.
 */
export function pageAlertCandidates(rows: RosterRow[], page: string): RosterRow[] {
  return dashboardRecipients(rows).filter(
    (row) => row.is_admin || canViewPage(accessOf(row), page)
  );
}

/**
 * Who hears that a guest claimed a lost-and-found item: the people chosen in
 * Settings who are still eligible. With nobody chosen, or nobody chosen still
 * eligible, admins plus everyone with lost-found:manage, so a claim is never
 * silently unannounced.
 */
export function claimAlertRecipients(rows: RosterRow[], configured: readonly string[]): string[] {
  const wanted = new Set(configured.map((email) => normalizeEmail(email)).filter(Boolean));
  const chosen = pageAlertCandidates(rows, '/admin/lost-found')
    .map(emailOf)
    .filter((email) => wanted.has(email));
  return chosen.length > 0 ? chosen : adminsPlus(rows, LOST_FOUND_MANAGE);
}
