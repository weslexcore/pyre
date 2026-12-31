// An AI app introducing itself before a person connects it (RFC 7591, dynamic
// client registration). Open to anyone, as MCP needs: it gives nothing until
// somebody with Pyre Agent approves the app on /admin/ask/connect.

import type { APIRoute } from 'astro';
import { oauthError, smallBody } from '@/lib/connected-apps/form';
import { parseRegistration, SCOPE } from '@/lib/connected-apps/oauth';
import { registerClient } from '@/lib/connected-apps/store';
import { getDb } from '@/lib/db';
import { json } from '@/lib/http/json';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const text = await smallBody(request);
  let body: unknown = null;
  try {
    body = JSON.parse(text ?? '');
  } catch {
    // Answered below, with everything else that is not an object.
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return oauthError('invalid_client_metadata', 'Send the client metadata as a JSON object');
  }
  const parsed = parseRegistration(body as Record<string, unknown>);
  if (!parsed.ok) return oauthError(parsed.error, parsed.description);

  const db = getDb();
  if (!db) return oauthError('server_error', 'Storage unavailable', 503);
  const client = await registerClient(db, parsed.registration);
  if (!client) {
    return oauthError('temporarily_unavailable', 'Too many apps registered; try again later', 429);
  }
  return json(
    {
      client_id: client.id,
      client_name: client.name,
      redirect_uris: client.redirect_uris,
      // Whatever was asked for: there are no client secrets here.
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: SCOPE,
    },
    201
  );
};
