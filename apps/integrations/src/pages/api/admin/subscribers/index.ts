// The Subscribers view (/admin/subscribers): GET one page of everyone on the
// mailing list or off it, with the head counts, the sign-up sources to filter
// by, and the segments with their sizes.
//
//   ?status=subscribed|unsubscribed|bounced|complained &segment=<id>
//   &firstName= &lastName= &email= &phone=     part of each
//   &source=<source> &from=<YYYY-MM-DD> &to=<YYYY-MM-DD>
//   &sort=<column> &desc=1 &page=<from 0>

import type { PeopleResponse, PersonStatus } from '@/lib/email/newsletter/api-types';
import {
  isPeopleSort,
  listPeople,
  loadSegments,
  PEOPLE_PER_PAGE,
  peopleSummary,
} from '@/lib/email/newsletter/segments';
import { type APIRoute, beginRead, isUuidParam, json, storeError } from '@/lib/http/route';
import { cachedPhones } from '@/lib/momence/phones';

export const prerender = false;

const PAGE = '/admin/subscribers';
const STATUSES: readonly PersonStatus[] = ['subscribed', 'unsubscribed', 'bounced', 'complained'];

const isDay = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));

export const GET: APIRoute = async ({ cookies, url }) => {
  const ready = await beginRead(cookies, PAGE);
  if (ready instanceof Response) return ready;
  const param = (name: string) => url.searchParams.get(name)?.trim().slice(0, 100) ?? '';

  const status = param('status');
  if (status && !STATUSES.includes(status as PersonStatus)) {
    return json({ error: 'Unknown status' }, 400);
  }
  const segmentId = param('segment');
  if (segmentId && !isUuidParam(segmentId)) return json({ error: 'Unknown segment' }, 400);
  const joinedFrom = param('from');
  const joinedTo = param('to');
  if ((joinedFrom && !isDay(joinedFrom)) || (joinedTo && !isDay(joinedTo))) {
    return json({ error: 'from and to must be YYYY-MM-DD' }, 400);
  }
  const sort = param('sort') || 'joined';
  if (!isPeopleSort(sort)) return json({ error: 'Unknown sort' }, 400);
  const page = Number(param('page') || 0);
  if (!Number.isInteger(page) || page < 0 || page > 10_000) {
    return json({ error: 'Unknown page' }, 400);
  }

  try {
    const phones = await cachedPhones();
    const [people, summary, segments] = await Promise.all([
      listPeople(
        ready.db,
        {
          status: (status as PersonStatus) || null,
          segmentId: segmentId || null,
          firstName: param('firstName'),
          lastName: param('lastName'),
          email: param('email'),
          phone: param('phone'),
          source: param('source') || null,
          joinedFrom: joinedFrom || null,
          joinedTo: joinedTo || null,
          sort,
          descending: param('desc') === '1',
          page,
        },
        phones ?? {}
      ),
      peopleSummary(ready.db),
      loadSegments(ready.db),
    ]);
    const body: PeopleResponse = {
      ...people,
      ...summary,
      segments,
      phonesReady: phones !== null,
      pageSize: PEOPLE_PER_PAGE,
    };
    return json(body);
  } catch (e) {
    return storeError('Subscribers', e);
  }
};
