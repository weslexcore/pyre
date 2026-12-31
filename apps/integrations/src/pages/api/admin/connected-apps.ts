// A person's own AI apps, connected to Pyre's tools (/mcp, lib/connected-apps):
// approving one on /admin/ask/connect, and the list, disconnecting and the log
// on /admin/ask/apps.
//
//   GET ?who=me|everyone&before=…  → { apps, waiting, calls, more, people }
//                                    (everyone: admins only)
//   POST { decision: 'approve' | 'deny', request: the connect page's query }
//                                  → { redirect } back to the app
//   DELETE ?id=…                   → { ok } (your own; an admin, anyone's)

import type { APIRoute } from 'astro';
import { loadActivity } from '@/lib/connected-apps/activity';
import { parseConnectRequest, redirectWith } from '@/lib/connected-apps/oauth';
import { clientForRequest, disconnect, issueCode } from '@/lib/connected-apps/store';
import {
  beginDelete,
  beginMutation,
  beginRead,
  isUuid,
  json,
  sessionEmail,
  storeError,
} from '@/lib/http/route';
import { PYRE_AGENT_HREF } from '@/lib/pyre-agent/types';
import { getPeopleNames } from '@/lib/sops/people';

export const prerender = false;

export const GET: APIRoute = async ({ cookies, url }) => {
  const ready = await beginRead(cookies, PYRE_AGENT_HREF);
  if (ready instanceof Response) return ready;
  const { db, gate } = ready;
  const everyone = url.searchParams.get('who') === 'everyone';
  if (everyone && !gate.access.isAdmin) return json({ error: 'Forbidden' }, 403);
  const before = url.searchParams.get('before');
  if (before && Number.isNaN(Date.parse(before))) return json({ error: 'Invalid before' }, 400);
  const email = sessionEmail(gate);
  try {
    const activity = await loadActivity(db, everyone ? null : email, email, before);
    const people = await getPeopleNames(
      [...activity.apps, ...activity.calls].map((row) => row.ownerEmail)
    );
    return json({ ...activity, people });
  } catch (error) {
    return storeError('connected-apps', error);
  }
};

export const POST: APIRoute = async ({ cookies, request, url }) => {
  const ready = await beginMutation(cookies, request, PYRE_AGENT_HREF);
  if (ready instanceof Response) return ready;
  const { db, email, body } = ready;
  if (body.decision !== 'approve' && body.decision !== 'deny') {
    return json({ error: "decision must be 'approve' or 'deny'" }, 400);
  }
  // Checked again here: the page's own check is only what it showed.
  const parsed = parseConnectRequest((body.request ?? {}) as Record<string, unknown>, url.origin);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  try {
    const client = await clientForRequest(db, parsed.request);
    if (!client) return json({ error: 'That app is not registered here' }, 400);
    const answer: Record<string, string> =
      body.decision === 'approve'
        ? { code: await issueCode(db, parsed.request, email) }
        : { error: 'access_denied' };
    return json({
      redirect: redirectWith(parsed.request.redirectUri, {
        ...answer,
        state: parsed.request.state,
        iss: url.origin,
      }),
    });
  } catch (error) {
    console.error('[connected-apps] connecting failed:', error);
    return json({ error: 'Could not connect the app' }, 500);
  }
};

export const DELETE: APIRoute = async ({ cookies, request, url }) => {
  const ready = await beginDelete(cookies, request, PYRE_AGENT_HREF);
  if (ready instanceof Response) return ready;
  const { db, email, gate } = ready;
  const id = url.searchParams.get('id');
  if (!isUuid(id)) return json({ error: 'id is required' }, 400);
  try {
    const ended = await disconnect(db, id, email, gate.access.isAdmin ? undefined : email);
    return ended ? json({ ok: true }) : json({ error: 'That app is not connected' }, 404);
  } catch (error) {
    console.error('[connected-apps] disconnecting failed:', error);
    return json({ error: 'Could not disconnect the app' }, 500);
  }
};
