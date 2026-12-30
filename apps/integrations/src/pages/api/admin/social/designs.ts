// Social designs (lib/social/designs): GET lists them without their code
// (?q=, ?kind=, ?archived=1); POST creates one. Gated on the Social & Print
// page; the store checks the same grant again.

import type { APIRoute } from 'astro';
import { beginMutation, beginRead, json, storeError } from '@/lib/http/route';
import { isStoreError, listDesigns, SOCIAL_HREF, saveDesign } from '@/lib/social/server';
import { isDesignKind } from '@/lib/social/sizes';

export const prerender = false;

export const GET: APIRoute = async ({ cookies, url }) => {
  const ready = await beginRead(cookies, SOCIAL_HREF);
  if (ready instanceof Response) return ready;
  const kind = url.searchParams.get('kind');
  try {
    const result = await listDesigns(ready.gate.access, {
      query: url.searchParams.get('q') ?? undefined,
      kind: isDesignKind(kind) ? kind : undefined,
      includeArchived: url.searchParams.get('archived') === '1',
      withFiles: url.searchParams.get('files') === '1',
    });
    if (isStoreError(result)) return json({ error: result.error }, result.status);
    return json({ designs: result });
  } catch (e) {
    return storeError('SocialDesigns', e);
  }
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, SOCIAL_HREF);
  if (ready instanceof Response) return ready;
  const { slug: _ignored, baseRevision: _base, ...input } = ready.body;
  try {
    const result = await saveDesign(ready.gate.access, ready.email, input);
    if (isStoreError(result)) {
      return json({ error: result.error, issues: result.issues }, result.status);
    }
    return json(result, 201);
  } catch (e) {
    return storeError('SocialDesigns', e);
  }
};
