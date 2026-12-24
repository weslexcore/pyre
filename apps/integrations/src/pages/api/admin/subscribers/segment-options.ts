// What a segment's rules can choose from: GET → SegmentOptions. The tags are
// our own and Momence's, read each time, so one made a minute ago can be chosen.

import type { SegmentOptions } from '@/lib/email/newsletter/api-types';
import { eventTags, ownTags, peopleSummary } from '@/lib/email/newsletter/segments';
import { type APIRoute, beginRead, json, storeError } from '@/lib/http/route';
import { fetchTagMap } from '@/lib/momence/host-api';

export const prerender = false;

export const GET: APIRoute = async ({ cookies }) => {
  const ready = await beginRead(cookies, '/admin/subscribers');
  if (ready instanceof Response) return ready;
  try {
    const [{ sources }, own, events, momence] = await Promise.all([
      peopleSummary(ready.db),
      ownTags(ready.db),
      eventTags(ready.db),
      fetchTagMap({ fresh: true }).then(
        (map) => Object.keys(map),
        (e) => {
          console.error('[Segments] Could not read the tags in Momence:', e);
          return null;
        }
      ),
    ]);
    const body: SegmentOptions = {
      sources,
      tags: [...new Set([...own, ...(momence ?? [])])].sort(),
      eventTags: events,
      momenceFailed: momence === null,
    };
    return json(body);
  } catch (e) {
    return storeError('Segments', e);
  }
};
