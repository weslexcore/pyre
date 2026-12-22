// What a segment's rules can choose from: GET → SegmentOptions. The tags are
// read from Momence each time, so one made a minute ago can be chosen.

import type { SegmentOptions } from '@/lib/email/newsletter/api-types';
import { peopleSummary } from '@/lib/email/newsletter/segments';
import { type APIRoute, beginRead, json, storeError } from '@/lib/http/route';
import { fetchTagMap } from '@/lib/momence/host-api';

export const prerender = false;

export const GET: APIRoute = async ({ cookies }) => {
  const ready = await beginRead(cookies, '/admin/subscribers');
  if (ready instanceof Response) return ready;
  try {
    const [{ sources }, tags] = await Promise.all([
      peopleSummary(ready.db),
      fetchTagMap({ fresh: true }).then(
        (map) => Object.keys(map).sort(),
        (e) => {
          console.error('[Segments] Could not read the tags in Momence:', e);
          return null;
        }
      ),
    ]);
    const body: SegmentOptions = { sources, tags };
    return json(body);
  } catch (e) {
    return storeError('Segments', e);
  }
};
