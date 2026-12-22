// Tags of our own on people on the mailing list. They stay on the list: Momence
// never hears of them.
//
//   GET                              → OwnTagsResponse
//   PATCH { ids, add?, remove? }     → { ok: true }   ids are subscriber ids

import type { OwnTagsResponse } from '@/lib/email/newsletter/api-types';
import { ownTags, readSubscriberIds } from '@/lib/email/newsletter/segments';
import { type APIRoute, beginMutation, beginRead, json, storeError } from '@/lib/http/route';

export const prerender = false;

const PAGE = '/admin/subscribers';
const TAG_MAX = 60;
const AT_ONCE = 20;

/** Tag names in lower case, or null for anything else. */
function readTags(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > AT_ONCE) return null;
  const names = value.map((tag) => (typeof tag === 'string' ? tag.trim().toLowerCase() : ''));
  return names.every((name) => name && name.length <= TAG_MAX) ? names : null;
}

export const GET: APIRoute = async ({ cookies }) => {
  const ready = await beginRead(cookies, PAGE);
  if (ready instanceof Response) return ready;
  try {
    const body: OwnTagsResponse = { tags: await ownTags(ready.db) };
    return json(body);
  } catch (e) {
    return storeError('Subscribers', e);
  }
};

export const PATCH: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const ids = readSubscriberIds(ready.body.ids);
  if (!ids || ids.length === 0) return json({ error: 'ids must be a list of people' }, 400);
  const add = readTags(ready.body.add ?? []);
  const remove = readTags(ready.body.remove ?? []);
  if (!add || !remove) {
    return json({ error: `A tag needs a name of at most ${TAG_MAX} characters.` }, 400);
  }
  if (add.length + remove.length === 0) return json({ error: 'add or remove is required' }, 400);
  try {
    const { data: found, error } = await ready.db.rpc('newsletter_tag_people', {
      p_ids: ids,
      p_add: add,
      p_remove: remove,
      p_actor: ready.email,
    });
    if (error) throw new Error(error.message);
    if (!found) return json({ error: 'They are no longer on the list.' }, 404);
    return json({ ok: true });
  } catch (e) {
    return storeError('Subscribers', e);
  }
};
