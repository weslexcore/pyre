// The MCP endpoint: Pyre's tools for a person's own AI app (Claude, ChatGPT,
// Cursor, …), as that person. Add it to an app by this address; the app is
// sent through /admin/ask/connect to be approved. lib/connected-apps has the
// rest: ./oauth the sign-in rules, ./tools what is offered, ./mcp the server.
//
// Cookies mean nothing here: only a connected app's own token does. The
// person's access is looked up on every request, so a page they lose is gone
// from their apps too, and losing Pyre Agent ends the lot.

import type { APIRoute } from 'astro';
import { canViewPage } from '@/components/admin/adminTools';
import { getAccess } from '@/lib/auth/access';
import { serveMcp } from '@/lib/connected-apps/mcp';
import { resourceMetadataUrl, SCOPE } from '@/lib/connected-apps/oauth';
import { connectionFor } from '@/lib/connected-apps/store';
import { getDb } from '@/lib/db';
import { json } from '@/lib/http/json';
import { PYRE_AGENT_HREF } from '@/lib/pyre-agent/types';
import { personName } from '@/lib/sops/names';
import { getPeopleNames } from '@/lib/sops/people';

export const prerender = false;

/** Tells the app to sign in, and where to learn how. */
function signIn(origin: string, hadToken: boolean): Response {
  const response = json({ error: hadToken ? 'invalid_token' : 'unauthorized' }, 401);
  response.headers.set(
    'WWW-Authenticate',
    `Bearer ${hadToken ? 'error="invalid_token", ' : ''}resource_metadata="${resourceMetadataUrl(origin)}", scope="${SCOPE}"`
  );
  return response;
}

export const ALL: APIRoute = async ({ request, url }) => {
  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token) return signIn(url.origin, false);
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const app = await connectionFor(db, token);
  if (!app) return signIn(url.origin, true);
  const access = await getAccess(app.owner_email);
  if (!access || !canViewPage(access, PYRE_AGENT_HREF)) {
    return json({ error: 'This person no longer has access to Pyre Agent' }, 403);
  }
  const people = await getPeopleNames([app.owner_email]);
  return serveMcp(request, {
    db,
    app,
    access,
    origin: url.origin,
    personName: personName(app.owner_email, people),
  });
};
