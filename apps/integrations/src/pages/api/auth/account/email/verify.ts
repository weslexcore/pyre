// Step two of changing your own login email: the code sent to the new address.
// Supabase checks it and moves the login; then the staff row follows, and the
// database moves everything recorded under the old email with it (the
// staff_email_carry_records trigger). If the staff row cannot follow, the
// login goes back, so the two never name different people.

import type { APIRoute } from 'astro';
import { invalidateAccessCache } from '@/lib/auth/access';
import { requireStaff } from '@/lib/auth/admin';
import { EMAIL_RE } from '@/lib/auth/login';
import { syncAuthUser } from '@/lib/auth/users';
import { normalizeEmail } from '@/lib/email/address';
import { beginMutation, isUniqueViolation, json } from '@/lib/http/route';
import { findMemberByEmail } from '@/lib/momence/host-api';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const prerender = false;

/** The Momence member with this email, for the schedule sync. Null on a miss or an outage. */
async function momenceMemberId(email: string): Promise<number | null> {
  try {
    return (await findMemberByEmail(email))?.id ?? null;
  } catch (e) {
    console.warn('[account] Momence lookup failed:', e instanceof Error ? e.message : e);
    return null;
  }
}

export const POST: APIRoute = async ({ request, cookies }) => {
  const ready = await beginMutation(cookies, request, requireStaff);
  if (ready instanceof Response) return ready;
  const { db, gate, email: previous } = ready;

  const next = normalizeEmail(typeof ready.body.email === 'string' ? ready.body.email : '');
  if (!EMAIL_RE.test(next)) return json({ error: 'Enter a valid email address' }, 400);
  const token = String(ready.body.token ?? '').replace(/\D/g, '');
  if (token.length !== 6) return json({ error: 'Enter the 6-digit code from the email' }, 400);

  const supabase = createSupabaseServerClient(cookies);
  if (!supabase) return json({ error: 'Sign-in is not configured' }, 503);

  const { data, error } = await supabase.auth.verifyOtp({
    email: next,
    token,
    type: 'email_change',
  });
  if (error || data.user?.id !== gate.user.id || normalizeEmail(data.user.email) !== next) {
    if (error) console.warn('[Auth] Email change code refused:', error.message);
    return json({ error: 'That code did not work. Check it, or send a new one.' }, 400);
  }

  // Only a match replaces the Momence link: someone whose Momence account is
  // still under the old address keeps the one they have.
  const memberId = await momenceMemberId(next);
  const { data: moved, error: moveError } = await db
    .from('staff')
    .update({
      email: next,
      user_id: gate.user.id,
      ...(memberId !== null ? { momence_member_id: memberId } : {}),
    })
    .eq('email', previous)
    .select('id')
    .maybeSingle();

  if (moveError || !moved) {
    console.error('[account] email change failed:', moveError?.message ?? 'no staff row');
    await syncAuthUser(db, gate.user.id, { email: previous });
    await supabase.auth.refreshSession();
    return moveError && isUniqueViolation(moveError)
      ? json({ error: 'Someone on the team already uses that email' }, 409)
      : json({ error: `Could not change your email. It is still ${previous}.` }, 500);
  }

  invalidateAccessCache();
  return json({ email: next });
};
