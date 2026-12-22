// One person's profile for the Subscribers view: GET ?email=<address>.
//
// PATCH { email, firstName?, lastName?, phone? } changes the fields it is given;
// admins only. An edited field is kept when Momence sends its own, until it is
// emptied. The address can't change: their history and opt-outs go by it.

import { canViewPage } from '@/components/admin/adminTools';
import { KIND_PROBLEMS, phoneOf } from '@/lib/boards/validate';
import { normalizeEmail } from '@/lib/email/address';
import type { PersonProfileResponse } from '@/lib/email/newsletter/api-types';
import { loadPersonProfile } from '@/lib/email/newsletter/person-profile';
import { type APIRoute, beginMutation, beginRead, json, storeError } from '@/lib/http/route';

export const prerender = false;

const PAGE = '/admin/subscribers';
/** More than a name ever needs. */
const TEXT_MAX = 100;
const NOBODY = { error: 'Nobody on the list has that address.' };

export const GET: APIRoute = async ({ cookies, url }) => {
  const ready = await beginRead(cookies, PAGE);
  if (ready instanceof Response) return ready;
  const email = normalizeEmail(url.searchParams.get('email'));
  if (!email) return json({ error: 'email is required' }, 400);
  try {
    const profile = await loadPersonProfile(ready.db, email, ready.gate.access.isAdmin);
    if (!profile) return json(NOBODY, 404);
    const { memberId, ...rest } = profile;
    const guests = canViewPage(ready.gate.access, '/admin/guests');
    const body: PersonProfileResponse = {
      ...rest,
      guestHref: guests && memberId !== null ? `/admin/guests/${memberId}` : null,
      findGuest: guests && memberId === null,
      canEdit: ready.gate.access.isAdmin && rest.person.subscriberId !== null,
    };
    return json(body);
  } catch (e) {
    return storeError('Subscribers', e);
  }
};

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  if (!ready.gate.access.isAdmin) {
    return json({ error: "Only an admin can edit someone's details." }, 403);
  }
  const { body } = ready;
  const email = normalizeEmail(typeof body.email === 'string' ? body.email : '');
  const changes: Record<string, string> = {};
  for (const [key, column] of [
    ['firstName', 'first_name'],
    ['lastName', 'last_name'],
    ['phone', 'phone'],
  ]) {
    const value = body[key];
    if (value === undefined) continue;
    if (typeof value !== 'string') return json({ error: `${key} must be text` }, 400);
    changes[column] = value.trim().slice(0, TEXT_MAX);
  }
  if (!email || Object.keys(changes).length === 0) {
    return json({ error: 'email and something to change are required' }, 400);
  }
  if (changes.phone) {
    const phone = phoneOf(changes.phone);
    if (!phone) return json({ error: KIND_PROBLEMS.phone }, 400);
    changes.phone = phone;
  }

  try {
    const { data: found, error } = await ready.db.rpc('newsletter_edit_person', {
      p_email: email,
      p_changes: changes,
      p_actor: ready.email,
    });
    if (error) throw new Error(error.message);
    if (!found) return json(NOBODY, 404);
    console.info(
      `[Subscribers] ${ready.email} edited ${email}: ${Object.keys(changes).join(', ')}`
    );
    return json({ ok: true });
  } catch (e) {
    return storeError('Subscribers', e);
  }
};
