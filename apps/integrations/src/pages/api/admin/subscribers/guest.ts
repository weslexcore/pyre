// Someone on the mailing list, as a guest: GET ?email=<address> answers with
// their page in Guests, or null when Momence has nobody with that address. For
// people whose member id we don't hold: it only comes with emails about bookings
// and with journeys.

import { canViewPage } from '@/components/admin/adminTools';
import { normalizeEmail } from '@/lib/email/address';
import type { PersonGuestResponse } from '@/lib/email/newsletter/api-types';
import { type APIRoute, beginRead, json } from '@/lib/http/route';
import { findMemberByEmail } from '@/lib/momence/host-api';

export const prerender = false;

export const GET: APIRoute = async ({ cookies, url }) => {
  const ready = await beginRead(cookies, '/admin/subscribers');
  if (ready instanceof Response) return ready;
  if (!canViewPage(ready.gate.access, '/admin/guests')) {
    return json({ error: "You can't open guest profiles." }, 403);
  }
  const email = normalizeEmail(url.searchParams.get('email'));
  if (!email) return json({ error: 'email is required' }, 400);
  try {
    const member = await findMemberByEmail(email);
    const body: PersonGuestResponse = { href: member && `/admin/guests/${member.id}` };
    return json(body);
  } catch (e) {
    console.error('[Subscribers] guest lookup failed:', e);
    return json({ error: "Couldn't look them up in Momence." }, 502);
  }
};
