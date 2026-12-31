// A connected app signing itself out (RFC 7009). Giving back either token
// ends the connection. The answer is the same whether the token meant
// anything, so it cannot be used to test one.

import type { APIRoute } from 'astro';
import { oauthError, smallBody } from '@/lib/connected-apps/form';
import { disconnectByToken } from '@/lib/connected-apps/store';
import { getDb } from '@/lib/db';
import { json } from '@/lib/http/json';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const token = new URLSearchParams((await smallBody(request)) ?? '').get('token');
  if (!token) return oauthError('invalid_request', 'token is required');
  const db = getDb();
  if (!db) return oauthError('server_error', 'Storage unavailable', 503);
  await disconnectByToken(db, token);
  return json({});
};
