// One person's profile for the Subscribers view: GET ?email=<address>.

import { canViewPage } from '@/components/admin/adminTools';
import { normalizeEmail } from '@/lib/email/address';
import type { PersonProfileResponse } from '@/lib/email/newsletter/api-types';
import { loadPersonProfile } from '@/lib/email/newsletter/person-profile';
import { type APIRoute, beginRead, json, storeError } from '@/lib/http/route';

export const prerender = false;

export const GET: APIRoute = async ({ cookies, url }) => {
  const ready = await beginRead(cookies, '/admin/subscribers');
  if (ready instanceof Response) return ready;
  const email = normalizeEmail(url.searchParams.get('email'));
  if (!email) return json({ error: 'email is required' }, 400);
  try {
    const profile = await loadPersonProfile(ready.db, email);
    if (!profile) return json({ error: 'Nobody has that address.' }, 404);
    const { memberId, ...rest } = profile;
    const body: PersonProfileResponse = {
      ...rest,
      guestHref:
        memberId !== null && canViewPage(ready.gate.access, '/admin/guests')
          ? `/admin/guests/${memberId}`
          : null,
    };
    return json(body);
  } catch (e) {
    return storeError('Subscribers', e);
  }
};
