// People management for /admin/users: list, add, edit, and remove `staff`
// rows — one row per person, covering both dashboard access (is_admin, pages)
// and the scheduling roster (name, is_founder, active), plus pay rate. Names
// are written as first_name and last_name; the database composes display_name.
// Changing an email moves the person's records to it (the
// staff_email_carry_records trigger).
// Gated on the People page grant on every method (whoever holds it sets
// everyone's access, admin included), CSRF-guarded on mutations. Scheduling
// preferences (target hours, shifts per week) are set from the Availability
// tab via /api/admin/staff-preferences instead.
//
// Guards: an admin can't demote, unlink, or delete themselves; the last admin
// row can't be demoted or deleted; nobody can take People away from
// themselves, and the last person holding it can't lose it (or the page that
// grants every page would be unreachable); and access can't be granted to a
// row with no email (nobody could log in as them). Rows referenced by assignments or
// time off are deactivated instead of deleted, so schedule history survives.
//
// Logins are Supabase Auth and this table is the allowlist: the sign-in
// route creates a person's auth user the first time they ask for a link, if
// their email is on a row with dashboard access (lib/auth/users). Once one
// exists (staff.user_id), edits here keep it in step — an email or name
// change is written through, dropping the email or deleting the person
// removes the login. Best effort: a failure never blocks the staff row.

import type { APIRoute } from 'astro';
import { ADMIN_TOOLS, CAPABILITIES_BY_PAGE, USERS_HREF } from '@/components/admin/adminTools';
import { getEnvAllowlist, invalidateAccessCache, listStaff } from '@/lib/auth/access';
import { requirePage } from '@/lib/auth/admin';
import { removeAuthUser, syncAuthUser } from '@/lib/auth/users';
import { boardGrantKey, boardSlugFromGrant, isBoardGrantKey } from '@/lib/boards/types';
import { getDb, redactCalendarToken, type StaffRow, type StaffStipendRow } from '@/lib/db';
import { dbError, gateMutation, json, sessionEmail } from '@/lib/http/route';
import { findMemberByEmail } from '@/lib/momence/host-api';
import { joinName, parseName } from '@/lib/staff/name';

export const prerender = false;

// Tool hrefs plus the capabilities under them (adminTools.CAPABILITIES_BY_PAGE).
// Each capability implies view access to the page it belongs to, so a row
// can never hold one without the matching page grant. A key not listed
// there is rejected as an unknown page.
const MANAGE_IMPLIED_PAGE: Record<string, string> = Object.fromEntries(
  Object.entries(CAPABILITIES_BY_PAGE).flatMap(([page, keys]) => keys.map((key) => [key, page]))
);

const GRANTABLE_PAGES = new Set([
  ...ADMIN_TOOLS.map((t) => t.href),
  ...Object.keys(MANAGE_IMPLIED_PAGE),
]);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Dollars/hour: finite, 0–9999.99 (numeric(6,2)), coerced to cents. */
function parsePayRate(value: unknown): number | Response {
  const rate = typeof value === 'number' ? value : Number(String(value));
  if (!Number.isFinite(rate) || rate < 0 || rate > 9999.99) {
    return json({ error: 'Pay rate must be a number between 0 and 9999.99' }, 400);
  }
  return Math.round(rate * 100) / 100;
}

/**
 * The boards a 'board:<slug>' grant may name: the live ones. Checking against
 * the table rather than a constant is the point — boards are created from
 * /admin/boards, so the set of grantable keys grows without a deploy — and it
 * keeps a typo'd slug from being saved as a grant that opens nothing.
 */
async function liveBoardSlugs(db: NonNullable<ReturnType<typeof getDb>>): Promise<Set<string>> {
  const { data, error } = await db.from('boards').select('slug').eq('archived', false);
  if (error) {
    console.error('[users] board slug lookup failed:', error.message);
    return new Set();
  }
  return new Set((data ?? []).map((row) => (row as { slug: string }).slug));
}

function parsePages(value: unknown, boardSlugs: Set<string>): string[] | Response {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((p) => typeof p !== 'string')) {
    return json({ error: 'pages must be an array of page hrefs' }, 400);
  }
  const pages = [...new Set(value as string[])];
  const unknown = pages.filter(
    (p) => !GRANTABLE_PAGES.has(p) && !(isBoardGrantKey(p) && boardSlugs.has(boardSlugFromGrant(p)))
  );
  if (unknown.length > 0) {
    return json({ error: `Unknown pages: ${unknown.join(', ')}` }, 400);
  }
  // A manage capability implies its page grant — keep rows consistent.
  for (const [capability, page] of Object.entries(MANAGE_IMPLIED_PAGE)) {
    if (pages.includes(capability) && !pages.includes(page)) pages.push(page);
  }
  return pages;
}

async function gateAdmin(
  cookies: Parameters<APIRoute>[0]['cookies'],
  request: Request
): Promise<{ email: string } | Response> {
  const gate = await gateMutation(cookies, request, USERS_HREF);
  return gate instanceof Response ? gate : { email: sessionEmail(gate) };
}

/** True when `row` is the only admin row in the table. */
function isLastAdmin(rows: StaffRow[], row: StaffRow): boolean {
  return row.is_admin && rows.filter((r) => r.is_admin).length === 1;
}

/** Whether `row` can open People: a login email and the page grant. */
function holdsPeople(row: StaffRow): boolean {
  return !!row.email && row.pages.includes(USERS_HREF);
}

/** True when `row` is the only one left who can open People. */
function isLastPeopleHolder(rows: StaffRow[], row: StaffRow): boolean {
  return holdsPeople(row) && rows.filter(holdsPeople).length === 1;
}

/**
 * Best-effort Momence lookup, for the display name and the member id the
 * schedule sync matches shifts on. A miss doesn't block the write — staff
 * aren't always host members — but the UI surfaces it.
 */
async function lookupMember(
  email: string
): Promise<{ matched: boolean; firstName: string; lastName: string; memberId: number | null }> {
  try {
    const member = await findMemberByEmail(email);
    if (member) {
      return {
        matched: true,
        firstName: member.firstName ?? '',
        lastName: member.lastName ?? '',
        memberId: member.id,
      };
    }
  } catch (e) {
    console.warn('[users] Momence lookup failed:', e instanceof Error ? e.message : e);
  }
  return { matched: false, firstName: '', lastName: '', memberId: null };
}

export const GET: APIRoute = async ({ cookies }) => {
  const gate = await requirePage(cookies, USERS_HREF);
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  // Three independent reads, together: the roster, the stipends that ride
  // along so pay rates and stipends are managed from one place (mutations go
  // through /api/admin/stipends), and the boards the per-board checkboxes
  // offer, so /admin/users doesn't fetch them from the boards API to render
  // one column of a form.
  const [staff, stipendsRes, boardsRes] = await Promise.all([
    listStaff(true),
    db.from('staff_stipends').select('*').order('created_at'),
    db
      .from('boards')
      .select('slug, name, archived')
      .eq('archived', false)
      .order('sort_order', { ascending: true }),
  ]);
  if (staff === null) return json({ error: 'Storage unavailable' }, 503);
  if (stipendsRes.error) return json({ error: stipendsRes.error.message }, 500);
  if (boardsRes.error) return json({ error: boardsRes.error.message }, 500);

  // Env-allowlisted emails without a staff row, so the legacy ADMIN_EMAILS /
  // STAFF_EMAILS entries stay visible and importable. Whether they actually
  // grant access depends on the bootstrap rule (only while the table has no
  // admin row) — envActive tells the UI which wording to use.
  const envUsers = getEnvAllowlist().filter((e) => !staff.some((s) => s.email === e.email));

  return json({
    // Someone's calendar feed token is a credential, not roster data — an
    // admin managing people has no reason to hold it.
    staff: staff.map(redactCalendarToken),
    boards: ((boardsRes.data ?? []) as { slug: string; name: string }[]).map((board) => ({
      slug: board.slug,
      name: board.name,
      grantKey: boardGrantKey(board.slug),
    })),
    stipends: (stipendsRes.data ?? []) as StaffStipendRow[],
    envUsers,
    envActive: !staff.some((s) => s.is_admin),
    self: (gate.user.email ?? '').toLowerCase(),
    // 'env' means the caller is still on the bootstrap allowlist — the UI
    // shows a nag to add themselves as the first admin row.
    source: gate.access.source,
  });
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const gate = await gateAdmin(cookies, request);
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const rawEmail = String(body.email ?? '')
    .trim()
    .toLowerCase();
  if (rawEmail && !EMAIL_RE.test(rawEmail)) return json({ error: 'Invalid email' }, 400);
  const email = rawEmail || null;

  const isAdmin = body.isAdmin === true;
  const pages = parsePages(body.pages, await liveBoardSlugs(db));
  if (pages instanceof Response) return pages;
  if (!email && (isAdmin || pages.length > 0)) {
    return json({ error: 'Dashboard access needs a login email' }, 400);
  }

  const member = email
    ? await lookupMember(email)
    : { matched: false, firstName: '', lastName: '', memberId: null };

  // Fall back to the Momence member name, then the email's local part, so
  // every row has something to show on the schedule board.
  const typed = joinName(String(body.firstName ?? ''), String(body.lastName ?? ''));
  if (!typed && !email) return json({ error: 'Name or email is required' }, 400);
  let name = typed
    ? parseName(body.firstName, body.lastName)
    : parseName(member.firstName, member.lastName);
  if (!name.ok && !typed && email) name = parseName(email.split('@')[0].slice(0, 60), '');
  if (!name.ok) return json({ error: name.error }, 400);

  // Founders draw no wage, so they default to 0 (the DB default of 20 only
  // fits everyone else) — an explicit payRate from the form wins either way.
  let payRate = body.isFounder === true ? 0 : 20;
  if (body.payRate !== undefined) {
    const parsed = parsePayRate(body.payRate);
    if (parsed instanceof Response) return parsed;
    payRate = parsed;
  }

  const { data, error } = await db
    .from('staff')
    .insert({
      pay_rate: payRate,
      first_name: name.first,
      last_name: name.last,
      display_name: joinName(name.first, name.last),
      email,
      is_admin: isAdmin,
      pages,
      is_founder: body.isFounder === true,
      is_shift_lead: body.isShiftLead === true,
      on_call_eligible: body.onCallEligible === true,
      // Default off: someone added for dashboard access alone shouldn't
      // silently show up as assignable on the schedule board.
      active: body.active === true,
      momence_member_id: member.memberId,
      added_by: gate.email,
    })
    .select('*')
    .single();

  if (error) return dbError(error, `${email} is already on this list`);

  invalidateAccessCache();
  return json({ person: redactCalendarToken(data as StaffRow), momenceMatch: member.matched }, 201);
};

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const gate = await gateAdmin(cookies, request);
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const id = String(body.id ?? '');
  if (!id) return json({ error: 'Missing id' }, 400);

  const rows = (await listStaff(true)) ?? [];
  const row = rows.find((r) => r.id === id);
  if (!row) return json({ error: 'No such person' }, 404);

  const isSelf = !!row.email && row.email === gate.email;
  const fields: Partial<
    Pick<
      StaffRow,
      | 'is_admin'
      | 'pages'
      | 'first_name'
      | 'last_name'
      | 'email'
      | 'is_founder'
      | 'is_shift_lead'
      | 'on_call_eligible'
      | 'active'
      | 'momence_member_id'
      | 'pay_rate'
      | 'user_id'
    >
  > = {};
  let momenceMatch: boolean | undefined;

  if (body.isAdmin !== undefined) {
    const isAdmin = body.isAdmin === true;
    if (!isAdmin && isSelf) {
      return json({ error: 'You cannot remove your own admin access' }, 400);
    }
    if (!isAdmin && isLastAdmin(rows, row)) {
      return json({ error: 'Cannot demote the last admin' }, 400);
    }
    fields.is_admin = isAdmin;
  }

  if (body.pages !== undefined) {
    const pages = parsePages(body.pages, await liveBoardSlugs(db));
    if (pages instanceof Response) return pages;
    if (row.pages.includes(USERS_HREF) && !pages.includes(USERS_HREF)) {
      if (isSelf) return json({ error: 'You cannot remove your own access to People' }, 400);
      if (isLastPeopleHolder(rows, row)) {
        return json({ error: 'Someone else needs People access first' }, 400);
      }
    }
    fields.pages = pages;
  }

  let displayName: string | undefined;
  if (body.firstName !== undefined || body.lastName !== undefined) {
    const name = parseName(body.firstName ?? row.first_name, body.lastName ?? row.last_name);
    if (!name.ok) return json({ error: name.error }, 400);
    fields.first_name = name.first;
    fields.last_name = name.last;
    displayName = joinName(name.first, name.last);
  }

  if (body.email !== undefined) {
    const email = body.email === null ? null : String(body.email).trim().toLowerCase() || null;
    if (email && !EMAIL_RE.test(email)) return json({ error: 'Invalid email' }, 400);
    if (email !== row.email) {
      if (isSelf) return json({ error: 'You cannot change your own login email' }, 400);
      if (!email && isLastPeopleHolder(rows, row)) {
        return json({ error: 'Someone else needs People access first' }, 400);
      }
      fields.email = email;
      if (email) {
        const member = await lookupMember(email);
        momenceMatch = member.matched;
        fields.momence_member_id = member.memberId;
      } else {
        fields.momence_member_id = null;
      }
    }
  }

  if (body.isFounder !== undefined) fields.is_founder = body.isFounder === true;
  if (body.isShiftLead !== undefined) fields.is_shift_lead = body.isShiftLead === true;
  if (body.onCallEligible !== undefined) fields.on_call_eligible = body.onCallEligible === true;
  if (body.active !== undefined) fields.active = body.active === true;

  // Deliberately not auto-zeroed when isFounder toggles on an existing row —
  // admins set rates individually.
  if (body.payRate !== undefined) {
    const payRate = parsePayRate(body.payRate);
    if (payRate instanceof Response) return payRate;
    fields.pay_rate = payRate;
  }

  if (Object.keys(fields).length === 0) return json({ error: 'Nothing to update' }, 400);

  // An access grant with no email is unreachable — nobody can log in as them.
  const willBeAdmin = fields.is_admin ?? row.is_admin;
  const willHavePages = fields.pages ?? row.pages;
  const willHaveEmail = fields.email !== undefined ? fields.email : row.email;
  if (!willHaveEmail && (willBeAdmin || willHavePages.length > 0)) {
    return json({ error: 'Dashboard access needs a login email' }, 400);
  }

  // Keep an existing login in step with the row: an email or name change is
  // written through to the auth user, and dropping the email removes it. A
  // row without a login gets one from the sign-in route on first use. Best
  // effort — the row is saved either way.
  if (row.user_id && fields.email === null) {
    const removed = await removeAuthUser(db, row.user_id);
    if (removed.ok) fields.user_id = null;
  } else if (row.user_id && (fields.email !== undefined || displayName !== undefined)) {
    await syncAuthUser(db, row.user_id, {
      email: fields.email ?? undefined,
      displayName,
    });
  }

  const { data, error } = await db.from('staff').update(fields).eq('id', id).select('*').single();

  if (error) return dbError(error, 'That email is already in use');

  invalidateAccessCache();
  return json({ person: redactCalendarToken(data as StaffRow), momenceMatch });
};

export const DELETE: APIRoute = async ({ cookies, request, url }) => {
  const gate = await gateAdmin(cookies, request);
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const id = url.searchParams.get('id');
  if (!id) return json({ error: 'Missing id' }, 400);

  const rows = (await listStaff(true)) ?? [];
  const row = rows.find((r) => r.id === id);
  if (!row) return json({ error: 'No such person' }, 404);

  if (row.email && row.email === gate.email) {
    return json({ error: 'You cannot remove your own access' }, 400);
  }
  if (isLastAdmin(rows, row)) return json({ error: 'Cannot remove the last admin' }, 400);
  if (isLastPeopleHolder(rows, row)) {
    return json({ error: 'Someone else needs People access first' }, 400);
  }

  // Their login goes with them, whether the row is deleted or only stripped
  // of access below (the FK nulls staff.user_id either way).
  if (row.user_id) await removeAuthUser(db, row.user_id);

  const { error } = await db.from('staff').delete().eq('id', id);

  // 23503 = still referenced by shift_assignments or time_off. Their schedule
  // history has to stay, so strip access and take them off the roster instead
  // of deleting the person.
  if (error?.code === '23503') {
    const { error: deactivateError } = await db
      .from('staff')
      .update({ active: false, is_admin: false, pages: [] })
      .eq('id', id);
    if (deactivateError) return dbError(deactivateError);
    invalidateAccessCache();
    return json({ ok: true, deactivated: true });
  }
  if (error) return dbError(error);

  invalidateAccessCache();
  return json({ ok: true, deactivated: false });
};
