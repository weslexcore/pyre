// Step one of changing your own login email: send a 6-digit code to the new
// address. Nothing changes until that code comes back (./verify), so a typo
// cannot lock anyone out and nobody can take an address they do not hold.

import type { APIRoute } from 'astro';
import { listStaff } from '@/lib/auth/access';
import { requireStaff } from '@/lib/auth/admin';
import { EMAIL_RE } from '@/lib/auth/login';
import { normalizeEmail } from '@/lib/email/address';
import { beginMutation, json } from '@/lib/http/route';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const prerender = false;

export const POST: APIRoute = async ({ request, cookies }) => {
  const ready = await beginMutation(cookies, request, requireStaff);
  if (ready instanceof Response) return ready;

  const next = normalizeEmail(typeof ready.body.email === 'string' ? ready.body.email : '');
  if (!EMAIL_RE.test(next) || next.length > 320) {
    return json({ error: 'Enter a valid email address' }, 400);
  }
  if (next === ready.email) return json({ error: 'That is already your email' }, 400);

  const rows = await listStaff(true);
  if (!rows) return json({ error: 'Storage unavailable' }, 503);
  const self = rows.find((row) => row.email === ready.email);
  if (!self) return json({ error: 'You are not on the staff roster yet' }, 404);
  // Staging can run ahead of the shared database. Without the migration that
  // moves a person's records to their new email (it ships with first_name),
  // changing it would cut them off from their own notes and tasks.
  if (self.first_name === undefined) {
    return json({ error: 'Changing your email is not available yet' }, 503);
  }
  if (rows.some((row) => row.email === next)) {
    return json({ error: 'Someone on the team already uses that email' }, 409);
  }

  const supabase = createSupabaseServerClient(cookies);
  if (!supabase) return json({ error: 'Sign-in is not configured' }, 503);

  const { error } = await supabase.auth.updateUser({ email: next });
  if (error) {
    if (error.status === 429) {
      return json({ error: 'Too many attempts. Wait a minute and try again.' }, 429);
    }
    if (error.code === 'email_exists') {
      return json({ error: 'That email already has a login here' }, 409);
    }
    if (error.code === 'email_address_invalid') {
      return json({ error: 'Enter a valid email address' }, 400);
    }
    console.error('[Auth] updateUser(email) failed:', error.message);
    return json({ error: 'Could not send the code. Try again in a moment.' }, 502);
  }
  return json({ ok: true });
};
