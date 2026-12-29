// How many people a segment would hold, before it is saved:
// POST { rules, segmentId? } → { subscribers, reachable }. Saves nothing.

import { parseSegmentRules } from '@/lib/email/newsletter/segment-rules';
import { audienceSize } from '@/lib/email/newsletter/segments';
import { type APIRoute, beginMutation, isUuidParam, json, storeError } from '@/lib/http/route';

export const prerender = false;

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, '/admin/subscribers');
  if (ready instanceof Response) return ready;
  const { db, body } = ready;
  const rules = parseSegmentRules(body.rules ?? {});
  if (!rules.ok) return json({ error: rules.error }, 400);
  const segmentId = body.segmentId ?? null;
  if (segmentId !== null && !isUuidParam(segmentId)) return json({ error: 'Unknown segment' }, 400);
  try {
    return json(await audienceSize(db, rules.rules, segmentId));
  } catch (e) {
    return storeError('Segments', e);
  }
};
