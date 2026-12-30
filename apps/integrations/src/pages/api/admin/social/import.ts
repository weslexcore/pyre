// Brings the designs that were files in apps/social into the dashboard
// (lib/social/starters). Skips any slug already saved, so pressing it twice
// changes nothing. Returns what was added, skipped, and not importable.

import type { APIRoute } from 'astro';
import { beginMutation, json, storeError } from '@/lib/http/route';
import { isStoreError, readDesign, SOCIAL_HREF, saveDesign } from '@/lib/social/server';
import { starters } from '@/lib/social/starters';

export const prerender = false;

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, SOCIAL_HREF);
  if (ready instanceof Response) return ready;
  const added: string[] = [];
  const skipped: string[] = [];
  const notImportable: string[] = [];
  const failed: { slug: string; error: string }[] = [];
  try {
    for (const starter of starters()) {
      if (!starter.input) {
        notImportable.push(starter.title);
        continue;
      }
      const existing = await readDesign(ready.gate.access, starter.slug);
      if (isStoreError(existing)) return json({ error: existing.error }, existing.status);
      if (existing) {
        skipped.push(starter.title);
        continue;
      }
      const result = await saveDesign(ready.gate.access, ready.email, starter.input);
      if (isStoreError(result)) failed.push({ slug: starter.slug, error: result.error });
      else added.push(result.design.title);
    }
    return json({ added, skipped, notImportable, failed });
  } catch (e) {
    return storeError('SocialImport', e);
  }
};
