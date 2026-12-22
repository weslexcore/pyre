// The Subscribers view (/admin/subscribers): GET one page of everyone on the
// mailing list or off it, with the head counts, the sign-up sources a segment
// can go by, and the segments with their sizes.
//
//   ?status=subscribed|unsubscribed|bounced|complained &segment=<id>
//   &q=<words in the name, email, phone number or source>
//   &sort=<column> &desc=1 &page=<from 0>
//
// POST { email, firstName?, lastName?, phone? } adds someone by hand. Like a
// website sign-up it starts any journey waiting on the mailing list, so they
// get the welcome email. Someone who opted out can't be put back.

import { emailOf, KIND_PROBLEMS, phoneOf } from '@/lib/boards/validate';
import { ADDED_BY_STAFF } from '@/lib/email/journeys/schema';
import type { PeopleResponse, PersonStatus } from '@/lib/email/newsletter/api-types';
import {
  isPeopleSort,
  listPeople,
  loadSegments,
  PEOPLE_PER_PAGE,
  peopleSummary,
} from '@/lib/email/newsletter/segments';
import { lookupSuppression } from '@/lib/email/suppression';
import {
  type APIRoute,
  beginMutation,
  beginRead,
  isUuidParam,
  json,
  storeError,
} from '@/lib/http/route';
import { subscribeToMailingList } from '@/lib/mailing-list/subscribe';

export const prerender = false;

const PAGE = '/admin/subscribers';
const STATUSES: readonly PersonStatus[] = ['subscribed', 'unsubscribed', 'bounced', 'complained'];

/** More than a name or an email address ever needs. */
const TEXT_MAX = 100;

export const GET: APIRoute = async ({ cookies, url }) => {
  const ready = await beginRead(cookies, PAGE);
  if (ready instanceof Response) return ready;
  const param = (name: string) => url.searchParams.get(name)?.trim().slice(0, TEXT_MAX) ?? '';

  const status = param('status');
  if (status && !STATUSES.includes(status as PersonStatus)) {
    return json({ error: 'Unknown status' }, 400);
  }
  const segmentId = param('segment');
  if (segmentId && !isUuidParam(segmentId)) return json({ error: 'Unknown segment' }, 400);
  const sort = param('sort') || 'joined';
  if (!isPeopleSort(sort)) return json({ error: 'Unknown sort' }, 400);
  const page = Number(param('page') || 0);
  if (!Number.isInteger(page) || page < 0 || page > 10_000) {
    return json({ error: 'Unknown page' }, 400);
  }

  try {
    const [people, summary, segments] = await Promise.all([
      listPeople(ready.db, {
        status: (status as PersonStatus) || null,
        segmentId: segmentId || null,
        search: param('q'),
        sort,
        descending: param('desc') === '1',
        page,
      }),
      peopleSummary(ready.db),
      loadSegments(ready.db),
    ]);
    const body: PeopleResponse = {
      ...people,
      ...summary,
      segments,
      pageSize: PEOPLE_PER_PAGE,
    };
    return json(body);
  } catch (e) {
    return storeError('Subscribers', e);
  }
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const text = (name: string) => {
    const value = ready.body[name];
    return typeof value === 'string' ? value.trim().slice(0, TEXT_MAX) : '';
  };
  const email = emailOf(ready.body.email);
  if (!email) return json({ error: KIND_PROBLEMS.email }, 400);
  const phone = text('phone');
  if (phone && !phoneOf(phone)) return json({ error: KIND_PROBLEMS.phone }, 400);

  try {
    const [suppressed, { data: existing, error }] = await Promise.all([
      lookupSuppression(email),
      ready.db.from('newsletter_subscribers').select('id').eq('email', email).maybeSingle(),
    ]);
    if (error) throw new Error(error.message);
    if (suppressed === null) throw new Error('Could not read the suppression list');
    if (suppressed) {
      return json(
        { error: `${email} opted out of our email, or it bounced, so they can't be added.` },
        409
      );
    }
    if (existing) return json({ error: `${email} is already on the list.` }, 409);

    const added = await subscribeToMailingList({
      email,
      firstName: text('firstName'),
      lastName: text('lastName'),
      phone,
      list: 'newsletter',
      source: ADDED_BY_STAFF,
    });
    if (added.outcome === 'unavailable') throw new Error(added.reason);
    console.info(`[Subscribers] ${ready.email} added ${email}`);
    return json({ ok: true }, 201);
  } catch (e) {
    return storeError('Subscribers', e);
  }
};
