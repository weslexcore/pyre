// One person's notification preferences: which kinds of notification reach
// their inbox, and which of those are also pushed to their devices. Scoped
// to the session's own email like the inbox itself — nobody reads or sets
// anyone else's. Any dashboard user has them.
//
//   GET                                   → { muted, pushMuted, kinds, push }
//   PUT { muted?: kind[], pushMuted?: kind[] } → { ok, muted, pushMuted }
//
// Both are opt-out: `muted` lists the kinds switched off for the inbox,
// `pushMuted` the kinds kept in the inbox but not pushed. `kinds` is what the
// panel offers this person (admin-only kinds only for admins), with the
// always-on kinds marked `required` (always on for the inbox; push for them
// can still be switched off). `push` says whether push is set up on this
// deployment, its VAPID public key, and the devices this person has it on
// for. PUT replaces whichever list it is given; it only accepts kinds this
// person is offered (and, for `muted`, may switch off). CSRF-guarded in-route
// like every cookie-authed mutation.

import type { APIRoute } from 'astro';
import { assertSameOrigin, requireStaff } from '@/lib/auth/admin';
import { getDb, type NotificationKind } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { json } from '@/lib/http/route';
import { getNotificationPrefs, setNotificationPrefs } from '@/lib/notifications/notify';
import { listDevices, pushConfig } from '@/lib/notifications/push';
import {
  isNotificationKind,
  normalizeMutedKinds,
  normalizePushMutedKinds,
  preferenceOptions,
} from '@/lib/notifications/types';

export const GET: APIRoute = async ({ cookies }) => {
  const gate = await requireStaff(cookies);
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const email = normalizeEmail(gate.user.email);
  if (!email) return json({ error: 'Session has no email' }, 400);

  const { prefs, error } = await getNotificationPrefs(db, email);
  if (error) return json({ error }, 500);

  // A kind switched off while it was still offered (an admin since made
  // staff) isn't drawn, so it isn't reported either — the next PUT drops it.
  const kinds = preferenceOptions(gate.access.isAdmin);
  const offered = new Set(kinds.map((option) => option.kind));
  const config = pushConfig();
  return json({
    muted: prefs.muted.filter((kind) => offered.has(kind)),
    pushMuted: prefs.pushMuted.filter((kind) => offered.has(kind)),
    kinds,
    push: {
      configured: !!config,
      publicKey: config?.publicKey ?? null,
      devices: config ? await listDevices(db, email) : [],
    },
  });
};

function kindList(
  raw: unknown,
  allowed: Set<NotificationKind>
): NotificationKind[] | null | undefined {
  if (raw === undefined) return undefined;
  if (
    !Array.isArray(raw) ||
    !raw.every((kind): kind is NotificationKind => isNotificationKind(kind) && allowed.has(kind))
  ) {
    return null;
  }
  return raw;
}

export const PUT: APIRoute = async ({ cookies, request }) => {
  const gate = await requireStaff(cookies);
  if (gate instanceof Response) return gate;

  const crossOrigin = assertSameOrigin(request);
  if (crossOrigin) return crossOrigin;
  if (!request.headers.get('content-type')?.includes('application/json')) {
    return json({ error: 'Content-Type must be application/json' }, 415);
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

  const options = preferenceOptions(gate.access.isAdmin);
  const switchable = new Set(options.filter((o) => !o.required).map((o) => o.kind));
  const offered = new Set(options.map((o) => o.kind));

  const muted = kindList(body.muted, switchable);
  if (muted === null) {
    return json({ error: 'muted must list notification kinds you can switch off' }, 400);
  }
  const pushMuted = kindList(body.pushMuted, offered);
  if (pushMuted === null) {
    return json({ error: 'pushMuted must list notification kinds you receive' }, 400);
  }
  if (muted === undefined && pushMuted === undefined) {
    return json({ error: 'Send muted, pushMuted, or both' }, 400);
  }

  const next = {
    ...(muted ? { muted: normalizeMutedKinds(muted) } : {}),
    ...(pushMuted ? { pushMuted: normalizePushMutedKinds(pushMuted) } : {}),
  };
  const error = await setNotificationPrefs(db, email, next);
  if (error) return json({ error }, 500);

  const saved = await getNotificationPrefs(db, email);
  if (saved.error) return json({ error: saved.error }, 500);
  return json({ ok: true, muted: saved.prefs.muted, pushMuted: saved.prefs.pushMuted });
};
