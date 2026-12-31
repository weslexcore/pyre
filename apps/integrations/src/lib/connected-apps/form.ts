// The OAuth endpoints an app calls from its own server or computer: a form
// body in, JSON out, no cookies read. That is why they need no same-origin
// check: a page on another site gains nothing by calling them.

import { JSON_HEADERS } from '@/lib/http/json';

const MAX_BODY = 16 * 1024;

/** The body's text, or null when it is larger than any real request. */
export async function smallBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) return null;
  const text = await request.text();
  return text.length > MAX_BODY ? null : text;
}

/** An OAuth error answer (RFC 6749, 5.2). */
export function oauthError(error: string, description: string, status = 400): Response {
  return new Response(JSON.stringify({ error, error_description: description }), {
    status,
    headers: JSON_HEADERS,
  });
}
