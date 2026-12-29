// What a change on /admin/users may not do, whoever makes it: lock the person
// making it out, or leave the dashboard with nobody to run it (no admin, or
// nobody who can open People to fix it). Pure, for the route
// (api/admin/users.ts) and its property tests.

import { USERS_HREF } from '@/components/admin/adminTools';
import type { StaffRow } from '@/lib/db';

type Access = Pick<StaffRow, 'id' | 'email' | 'is_admin' | 'pages'>;

export interface AccessChange {
  isAdmin?: boolean;
  pages?: string[];
  email?: string | null;
}

/** Whether `row` can open People: a login email and the page grant. */
export function holdsPeople(row: Access): boolean {
  return !!row.email && row.pages.includes(USERS_HREF);
}

function isLastAdmin(rows: Access[], row: Access): boolean {
  return row.is_admin && rows.filter((r) => r.is_admin).length === 1;
}

function isLastPeopleHolder(rows: Access[], row: Access): boolean {
  return holdsPeople(row) && rows.filter(holdsPeople).length === 1;
}

const NEEDS_PEOPLE_HOLDER = 'Someone else needs People access first';

/** Why `row` (one of `rows`) may not be changed like this, or null when it may. */
export function accessChangeProblem(
  rows: Access[],
  row: Access,
  isSelf: boolean,
  change: AccessChange
): string | null {
  if (change.isAdmin === false) {
    if (isSelf) return 'You cannot remove your own admin access';
    if (isLastAdmin(rows, row)) return 'Cannot demote the last admin';
  }
  if (change.pages && row.pages.includes(USERS_HREF) && !change.pages.includes(USERS_HREF)) {
    if (isSelf) return 'You cannot remove your own access to People';
    if (isLastPeopleHolder(rows, row)) return NEEDS_PEOPLE_HOLDER;
  }
  if (change.email !== undefined && change.email !== row.email) {
    if (isSelf) return 'You cannot change your own login email';
    if (!change.email && isLastPeopleHolder(rows, row)) return NEEDS_PEOPLE_HOLDER;
  }
  return null;
}

/** Why `row` may not be removed, or null when they may. */
export function removalProblem(rows: Access[], row: Access, isSelf: boolean): string | null {
  if (isSelf) return 'You cannot remove your own access';
  if (isLastAdmin(rows, row)) return 'Cannot remove the last admin';
  if (isLastPeopleHolder(rows, row)) return NEEDS_PEOPLE_HOLDER;
  return null;
}
