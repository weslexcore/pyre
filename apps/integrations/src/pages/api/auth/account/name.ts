// Change your own name. Writes first_name and last_name on the session's own
// staff row (the database composes display_name) and keeps the auth user's
// display name, which the session carries, in step.

import type { APIRoute } from 'astro';
import { invalidateAccessCache } from '@/lib/auth/access';
import { requireStaff } from '@/lib/auth/admin';
import { syncAuthUser } from '@/lib/auth/users';
import { beginMutation, json } from '@/lib/http/route';
import { joinName, parseName } from '@/lib/staff/name';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const prerender = false;

export const POST: APIRoute = async ({ request, cookies }) => {
  const ready = await beginMutation(cookies, request, requireStaff);
  if (ready instanceof Response) return ready;

  const name = parseName(ready.body.firstName, ready.body.lastName);
  if (!name.ok) return json({ error: name.error }, 400);

  const { data, error } = await ready.db
    .from('staff')
    .update({ first_name: name.first, last_name: name.last })
    .eq('email', ready.email)
    .select('id')
    .maybeSingle();
  if (error) {
    console.error('[account] name update failed:', error.message);
    return json({ error: 'Could not save your name. Try again.' }, 500);
  }
  // An env-allowlisted admin has no row to hold a name.
  if (!data) return json({ error: 'You are not on the staff roster yet' }, 404);
  invalidateAccessCache();

  // Best effort: the roster is what the dashboard shows. The refresh puts the
  // new name in this browser's session straight away.
  const displayName = joinName(name.first, name.last);
  await syncAuthUser(ready.db, ready.gate.user.id, { displayName });
  await createSupabaseServerClient(cookies)?.auth.refreshSession();

  return json({ firstName: name.first, lastName: name.last, displayName });
};
