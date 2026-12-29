// One email from someone's profile, as it was sent: GET ?id=<email_sends id>.

import { loadSentEmail } from '@/lib/email/newsletter/sent-email';
import { getResend } from '@/lib/email/resend';
import { type APIRoute, beginRead, isUuidParam, json, storeError } from '@/lib/http/route';

export const prerender = false;

export const GET: APIRoute = async ({ cookies, url }) => {
  const ready = await beginRead(cookies, '/admin/subscribers');
  if (ready instanceof Response) return ready;
  const id = url.searchParams.get('id');
  if (!isUuidParam(id)) return json({ error: 'id must be a UUID' }, 400);
  try {
    const found = await loadSentEmail(ready.db, getResend(), id, ready.gate.access.isAdmin);
    return found.ok ? json(found.email) : json({ error: found.error }, found.status);
  } catch (e) {
    return storeError('Subscribers', e);
  }
};
