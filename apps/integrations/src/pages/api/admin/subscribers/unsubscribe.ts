// Unsubscribes someone who asked us to in person or by email: POST { email }.
// It goes on the suppression list like any other opt-out, so no newsletter or
// journey reaches them. There is no way back from here: only they can say they
// want our email again.

import { normalizeEmail } from '@/lib/email/address';
import { suppressEmail } from '@/lib/email/suppression';
import { type APIRoute, beginMutation, json, storeError } from '@/lib/http/route';

export const prerender = false;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, '/admin/subscribers');
  if (ready instanceof Response) return ready;
  const email = normalizeEmail(typeof ready.body.email === 'string' ? ready.body.email : '');
  if (!EMAIL_RE.test(email)) return json({ error: 'email must be an email address' }, 400);
  try {
    await suppressEmail({ email, reason: 'manual', source: `staff:${ready.email}` });
    return json({ ok: true });
  } catch (e) {
    return storeError('Subscribers', e);
  }
};
