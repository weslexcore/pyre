// Segments of the mailing list, for anyone who holds the Subscribers view.
//
//   GET                                     → { segments }, with their sizes
//   POST   { name, rules, subscriberIds? }  → { id } 201
//   PATCH  { id, name?, rules? }            → { ok: true }
//   DELETE ?id=<uuid>                       → { ok: true }
//
// Refused while an issue is scheduled or sending to it (segmentInUse). A
// removed segment is archived, so the issues it went to can still name it.

import { parseSegmentRules, SEGMENT_LIMITS } from '@/lib/email/newsletter/segment-rules';
import {
  addPeople,
  loadSegments,
  readSubscriberIds,
  segmentInUse,
} from '@/lib/email/newsletter/segments';
import type { Db } from '@/lib/http/route';
import {
  type APIRoute,
  beginDelete,
  beginMutation,
  beginRead,
  dbError,
  isUuidParam,
  json,
  storeError,
} from '@/lib/http/route';

export const prerender = false;

const PAGE = '/admin/subscribers';
const TAKEN = 'There is already a segment with that name';

function readName(value: unknown): string | null {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && name.length <= SEGMENT_LIMITS.name ? name : null;
}
const BAD_NAME = `Give the segment a name of up to ${SEGMENT_LIMITS.name} characters`;

export const GET: APIRoute = async ({ cookies }) => {
  const ready = await beginRead(cookies, PAGE);
  if (ready instanceof Response) return ready;
  try {
    return json({ segments: await loadSegments(ready.db) });
  } catch (e) {
    return storeError('Segments', e);
  }
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const { db, body, email } = ready;
  const name = readName(body.name);
  if (!name) return json({ error: BAD_NAME }, 400);
  const rules = parseSegmentRules(body.rules ?? {});
  if (!rules.ok) return json({ error: rules.error }, 400);
  const people = readSubscriberIds(body.subscriberIds ?? []);
  if (!people) return json({ error: 'subscriberIds must be a list of ids' }, 400);

  const { count, error: countError } = await db
    .from('newsletter_segments')
    .select('id', { count: 'exact', head: true })
    .is('archived_at', null);
  if (countError) return dbError(countError);
  if ((count ?? 0) >= SEGMENT_LIMITS.segments)
    return json({ error: 'That is enough segments' }, 400);

  const { data, error } = await db
    .from('newsletter_segments')
    .insert({ name, rules: rules.rules, created_by: email })
    .select('id')
    .single();
  if (error) return dbError(error, TAKEN);
  const failed = await addPeople(db, data.id, people, email);
  if (failed) {
    // Not half a segment: the next try would find the name taken.
    await db.from('newsletter_segments').delete().eq('id', data.id);
    return dbError(failed);
  }
  return json({ id: data.id }, 201);
};

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const { db, body } = ready;
  if (!isUuidParam(body.id)) return json({ error: 'id must be a UUID' }, 400);
  const change: { name?: string; rules?: object } = {};
  if (body.name !== undefined) {
    const name = readName(body.name);
    if (!name) return json({ error: BAD_NAME }, 400);
    change.name = name;
  }
  if (body.rules !== undefined) {
    const rules = parseSegmentRules(body.rules);
    if (!rules.ok) return json({ error: rules.error }, 400);
    change.rules = rules.rules;
  }
  if (Object.keys(change).length === 0) return json({ error: 'Nothing to change' }, 400);
  return save(db, body.id, change, change.rules ? 'edit' : null);
};

export const DELETE: APIRoute = async ({ cookies, request, url }) => {
  const ready = await beginDelete(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const id = url.searchParams.get('id');
  if (!isUuidParam(id)) return json({ error: 'id must be a UUID' }, 400);
  return save(ready.db, id, { archived_at: new Date().toISOString() }, 'remove');
};

async function save(
  db: Db,
  id: string,
  change: { name?: string; rules?: object; archived_at?: string },
  /** What it does to who is in the segment; null for a new name, which is always fine. */
  kind: 'edit' | 'remove' | null
): Promise<Response> {
  try {
    const inUse = kind && (await segmentInUse(db, id, kind));
    if (inUse) return json({ error: inUse }, 409);
  } catch (e) {
    return storeError('Segments', e);
  }
  const { data, error } = await db
    .from('newsletter_segments')
    .update(change)
    .eq('id', id)
    .is('archived_at', null)
    .select('id')
    .maybeSingle();
  if (error) return dbError(error, TAKEN);
  if (!data) return json({ error: 'Segment not found' }, 404);
  return json({ ok: true });
}
