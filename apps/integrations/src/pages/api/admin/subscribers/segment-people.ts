// The people added to a segment by hand, on top of whoever its rules match.
//
//   GET   ?segment=<uuid>                     → { people }
//   PATCH { segmentId, add?: ids, remove?: ids } → { ok: true }

import {
  addPeople,
  isLiveSegment,
  peopleAddedByHand,
  readSubscriberIds,
  segmentInUse,
} from '@/lib/email/newsletter/segments';
import {
  type APIRoute,
  beginMutation,
  beginRead,
  dbError,
  isUuidParam,
  json,
  storeError,
} from '@/lib/http/route';

export const prerender = false;

const PAGE = '/admin/subscribers';

export const GET: APIRoute = async ({ cookies, url }) => {
  const ready = await beginRead(cookies, PAGE);
  if (ready instanceof Response) return ready;
  const id = url.searchParams.get('segment');
  if (!isUuidParam(id)) return json({ error: 'segment must be a UUID' }, 400);
  try {
    return json({ people: await peopleAddedByHand(ready.db, id) });
  } catch (e) {
    return storeError('Segments', e);
  }
};

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const { db, body, email } = ready;
  if (!isUuidParam(body.segmentId)) return json({ error: 'segmentId must be a UUID' }, 400);
  const add = readSubscriberIds(body.add ?? []);
  const remove = readSubscriberIds(body.remove ?? []);
  if (!add || !remove) return json({ error: 'add and remove must be lists of ids' }, 400);
  try {
    if (!(await isLiveSegment(db, body.segmentId)))
      return json({ error: 'Segment not found' }, 404);
    const inUse = await segmentInUse(db, body.segmentId, 'edit');
    if (inUse) return json({ error: inUse }, 409);
  } catch (e) {
    return storeError('Segments', e);
  }
  const failed = await addPeople(db, body.segmentId, add, email);
  if (failed) return dbError(failed);
  if (remove.length > 0) {
    const { error } = await db
      .from('newsletter_segment_people')
      .delete()
      .eq('segment_id', body.segmentId)
      .in('subscriber_id', remove);
    if (error) return dbError(error);
  }
  return json({ ok: true });
};
