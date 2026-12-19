// One social design: GET returns it with its code and history; PUT saves new
// code, compare-and-swap on `baseRevision`; PATCH archives or restores it
// ({ archived, baseRevision }).

import type { APIRoute } from 'astro';
import { beginMutation, beginRead, json, storeError } from '@/lib/http/route';
import {
  archiveDesign,
  isStoreError,
  listDesignRevisions,
  readDesign,
  SOCIAL_HREF,
  saveDesign,
} from '@/lib/social/server';

export const prerender = false;

export const GET: APIRoute = async ({ cookies, params }) => {
  const ready = await beginRead(cookies, SOCIAL_HREF);
  if (ready instanceof Response) return ready;
  try {
    const design = await readDesign(ready.gate.access, params.slug ?? '');
    if (isStoreError(design)) return json({ error: design.error }, design.status);
    if (!design) return json({ error: 'No such design' }, 404);
    const revisions = await listDesignRevisions(ready.gate.access, design.id);
    return json({ design, revisions: isStoreError(revisions) ? [] : revisions });
  } catch (e) {
    return storeError('SocialDesigns', e);
  }
};

export const PUT: APIRoute = async ({ cookies, params, request }) => {
  const ready = await beginMutation(cookies, request, SOCIAL_HREF);
  if (ready instanceof Response) return ready;
  if (typeof ready.body.baseRevision !== 'number') {
    return json({ error: 'baseRevision is required' }, 400);
  }
  try {
    const result = await saveDesign(ready.gate.access, ready.email, {
      ...ready.body,
      slug: params.slug,
    });
    if (isStoreError(result)) {
      return json({ error: result.error, issues: result.issues }, result.status);
    }
    return json(result);
  } catch (e) {
    return storeError('SocialDesigns', e);
  }
};

export const PATCH: APIRoute = async ({ cookies, params, request }) => {
  const ready = await beginMutation(cookies, request, SOCIAL_HREF);
  if (ready instanceof Response) return ready;
  const { archived, baseRevision } = ready.body;
  if (typeof baseRevision !== 'number' || typeof archived !== 'boolean') {
    return json({ error: 'archived and baseRevision are required' }, 400);
  }
  try {
    const result = await archiveDesign(
      ready.gate.access,
      ready.email,
      params.slug ?? '',
      baseRevision,
      archived
    );
    if (isStoreError(result)) return json({ error: result.error }, result.status);
    return json({ design: result });
  } catch (e) {
    return storeError('SocialDesigns', e);
  }
};
