// The Subscribers view (/admin/subscribers): GET one page of everyone on the
// mailing list or off it, with the head counts, the sign-up sources to filter
// by, and the segments with their sizes.
//
//   ?status=subscribed|unsubscribed|bounced|complained
//   &list=volunteer &source=<source> &segment=<id> &q=<name or email> &page=<from 0>

import type { PeopleResponse, PersonStatus } from '@/lib/email/newsletter/api-types';
import {
  listPeople,
  loadSegments,
  PEOPLE_PER_PAGE,
  peopleSummary,
} from '@/lib/email/newsletter/segments';
import { type APIRoute, beginRead, isUuidParam, json, storeError } from '@/lib/http/route';

export const prerender = false;

const PAGE = '/admin/subscribers';
const STATUSES: readonly PersonStatus[] = ['subscribed', 'unsubscribed', 'bounced', 'complained'];

export const GET: APIRoute = async ({ cookies, url }) => {
  const ready = await beginRead(cookies, PAGE);
  if (ready instanceof Response) return ready;
  const param = (name: string) => url.searchParams.get(name)?.trim() ?? '';

  const status = param('status');
  if (status && !STATUSES.includes(status as PersonStatus)) {
    return json({ error: 'Unknown status' }, 400);
  }
  const segmentId = param('segment');
  if (segmentId && !isUuidParam(segmentId)) return json({ error: 'Unknown segment' }, 400);
  const page = Number(param('page') || 0);
  if (!Number.isInteger(page) || page < 0 || page > 10_000) {
    return json({ error: 'Unknown page' }, 400);
  }

  try {
    const [people, summary, segments] = await Promise.all([
      listPeople(ready.db, {
        status: (status as PersonStatus) || null,
        list: param('list') === 'volunteer' ? 'volunteer' : null,
        source: param('source') || null,
        segmentId: segmentId || null,
        search: param('q').slice(0, 100),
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
