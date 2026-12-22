// The artifacts a person pins to the dashboard home page, in their order
// (lib/pyre-agent/artifact-pins). Only their own pins, and only with the
// Pyre Agent page; every pinned artifact must be one they may open, kept.
//
//   GET              → { ids }: their pins, leftmost first
//   PUT { ids }      → { ids }: the whole list, so a pin, an unpin and a
//                      reorder are each one write of the list as it now is

import type { APIRoute } from 'astro';
import { requirePage } from '@/lib/auth/admin';
import { getDb } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { beginMutation, json } from '@/lib/http/route';
import { cleanPinIds, MAX_ARTIFACT_PINS } from '@/lib/pyre-agent/artifact-pin-list';
import { loadPinIds, savePinIds } from '@/lib/pyre-agent/artifact-pins';
import { PYRE_AGENT_HREF } from '@/lib/pyre-agent/types';

export const prerender = false;

export const GET: APIRoute = async ({ cookies }) => {
  const gate = await requirePage(cookies, PYRE_AGENT_HREF);
  if (gate instanceof Response) return gate;
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);
  return json({ ids: await loadPinIds(db, normalizeEmail(gate.user.email)) });
};

export const PUT: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PYRE_AGENT_HREF);
  if (ready instanceof Response) return ready;
  const { db, email, body } = ready;
  const ids = cleanPinIds(body.ids);
  if (!ids) {
    return json({ error: `ids must be a list of at most ${MAX_ARTIFACT_PINS} artifact ids` }, 400);
  }
  const saved = await savePinIds(db, email, ids);
  if (!saved.ok) return json({ error: saved.error }, saved.status);
  return json({ ids: saved.ids });
};
