// Where a connected app swaps its one-time code for tokens, and a refresh
// token for new ones (lib/connected-apps/store). Form-encoded, as OAuth is.

import type { APIRoute } from 'astro';
import { oauthError, smallBody } from '@/lib/connected-apps/form';
import { isOurResource } from '@/lib/connected-apps/oauth';
import { redeemCode, refreshTokens } from '@/lib/connected-apps/store';
import { getDb } from '@/lib/db';
import { json } from '@/lib/http/json';

export const prerender = false;

export const POST: APIRoute = async ({ request, url }) => {
  const text = await smallBody(request);
  if (text === null) return oauthError('invalid_request', 'The request is too large');
  const form = new URLSearchParams(text);
  const field = (name: string): string => form.get(name) ?? '';

  const clientId = field('client_id');
  if (!clientId) return oauthError('invalid_request', 'client_id is required');
  const resource = field('resource');
  if (resource && !isOurResource(resource, url.origin)) {
    return oauthError('invalid_target', 'These tokens are for this MCP endpoint only');
  }
  const db = getDb();
  if (!db) return oauthError('server_error', 'Storage unavailable', 503);

  switch (field('grant_type')) {
    case 'authorization_code': {
      const tokens = await redeemCode(db, {
        code: field('code'),
        clientId,
        redirectUri: field('redirect_uri'),
        verifier: field('code_verifier'),
      });
      return tokens
        ? json(tokens)
        : oauthError('invalid_grant', 'The code is wrong, used or out of date');
    }
    case 'refresh_token': {
      const tokens = await refreshTokens(db, { refreshToken: field('refresh_token'), clientId });
      return tokens
        ? json(tokens)
        : oauthError('invalid_grant', 'The connection has ended; the person can connect again');
    }
    default:
      return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
  }
};
