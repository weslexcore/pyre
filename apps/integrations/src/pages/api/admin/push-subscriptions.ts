// The devices one person has push notifications on for. Scoped to the
// session's own email like the inbox: nobody adds, lists or removes anyone
// else's. Any dashboard user may turn push on.
//
//   PUT    { subscription: PushSubscription.toJSON() } → { ok, devices }
//          (turn push on for this browser, or refresh its keys)
//   DELETE { endpoint }                               → { ok, devices }
//          (turn it off for one device: this one, or one in the list)
//   POST   { test: true }                             → { devices, delivered }
//          (a test notification to every device they have)
//
// The device's name comes from the request's user agent (the panel's list
// shows "iPhone", "Chrome on Mac"). 503 when push is not set up on this
// deployment (no VAPID keys). CSRF-guarded in-route like every cookie-authed
// mutation.

import type { APIRoute } from 'astro';
import { assertSameOrigin, requireStaff } from '@/lib/auth/admin';
import { getDb } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { json } from '@/lib/http/route';
import {
  listDevices,
  pushConfig,
  pushTest,
  removeDevice,
  saveDevice,
} from '@/lib/notifications/push';
import { deviceLabel, MAX_ENDPOINT, parsePushDevice } from '@/lib/notifications/push-shared';

export const prerender = false;

type Ready = {
  db: NonNullable<ReturnType<typeof getDb>>;
  email: string;
  body: Record<string, unknown>;
};

async function ready(
  cookies: Parameters<APIRoute>[0]['cookies'],
  request: Request
): Promise<Ready | Response> {
  const gate = await requireStaff(cookies);
  if (gate instanceof Response) return gate;
  const crossOrigin = assertSameOrigin(request);
  if (crossOrigin) return crossOrigin;
  if (!request.headers.get('content-type')?.includes('application/json')) {
    return json({ error: 'Content-Type must be application/json' }, 415);
  }
  if (!pushConfig()) {
    return json({ error: 'Push notifications are not set up on this site yet' }, 503);
  }
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);
  const email = normalizeEmail(gate.user.email);
  if (!email) return json({ error: 'Session has no email' }, 400);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  return { db, email, body: body && typeof body === 'object' ? body : {} };
}

export const PUT: APIRoute = async ({ cookies, request }) => {
  const r = await ready(cookies, request);
  if (r instanceof Response) return r;
  const device = parsePushDevice(r.body.subscription);
  if (!device)
    return json({ error: 'subscription must be a push subscription from this browser' }, 400);
  const error = await saveDevice(
    r.db,
    r.email,
    device,
    deviceLabel(request.headers.get('user-agent'))
  );
  if (error) return json({ error }, 500);
  return json({ ok: true, devices: await listDevices(r.db, r.email) });
};

export const DELETE: APIRoute = async ({ cookies, request }) => {
  const r = await ready(cookies, request);
  if (r instanceof Response) return r;
  const endpoint = typeof r.body.endpoint === 'string' ? r.body.endpoint.trim() : '';
  if (!endpoint || endpoint.length > MAX_ENDPOINT) {
    return json({ error: 'endpoint is required' }, 400);
  }
  const error = await removeDevice(r.db, r.email, endpoint);
  if (error) return json({ error }, 500);
  return json({ ok: true, devices: await listDevices(r.db, r.email) });
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const r = await ready(cookies, request);
  if (r instanceof Response) return r;
  if (r.body.test !== true) return json({ error: 'Send { test: true } to send a test' }, 400);
  const result = await pushTest(r.db, r.email);
  return json({ devices: result.devices, delivered: result.delivered });
};
