// Sending push notifications to people's devices. Server-only.
//
// A notification reaches a device when the person turned push on there
// (staff_push_subscriptions), the kind reaches their inbox, and they have
// not switched push off for it (staff_notification_prefs.push_muted_kinds;
// the rule is wantsPush in ./types). The inbox row is always written first
// (./notify): push is a second way of hearing about it, never the only one.
//
// Like every writer in ./notify this is best-effort: a push service that is
// down or slow never fails the event, errors are warned and swallowed, and
// each send gives up after SEND_TIMEOUT_MS. A device the push service says is
// gone (404/410: the person cleared site data, revoked permission, or
// reinstalled) is deleted, and one that keeps failing for other reasons is
// dropped after MAX_FAILURES sends in a row.
//
// Keys come from the environment (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and
// optionally VAPID_SUBJECT); without them push is off and nothing here
// touches the database. Generate a pair with `npx web-push generate-vapid-keys`.

import type { SupabaseClient } from '@supabase/supabase-js';
import webpush from 'web-push';
import type { NotificationKind, StaffPushSubscriptionRow } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { appOrigin } from '@/lib/origins';
import type { PushDevice, PushPayload } from './push-shared';
import {
  type NotificationPrefs,
  normalizeMutedKinds,
  normalizePushMutedKinds,
  wantsPush,
} from './types';

const SEND_TIMEOUT_MS = 8000;
/** A day: a notice that could not be delivered by then is stale. */
const TTL_SECONDS = 24 * 60 * 60;
export const MAX_FAILURES = 10;
/** Sanity bound on devices per person. */
export const MAX_DEVICES_PER_PERSON = 10;

export interface PushConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/** The VAPID keys, or null when push is not set up on this deployment. */
export function pushConfig(): PushConfig | null {
  const publicKey = (import.meta.env.VAPID_PUBLIC_KEY ?? process.env.VAPID_PUBLIC_KEY ?? '').trim();
  const privateKey = (
    import.meta.env.VAPID_PRIVATE_KEY ??
    process.env.VAPID_PRIVATE_KEY ??
    ''
  ).trim();
  if (!publicKey || !privateKey) return null;
  const subject = (import.meta.env.VAPID_SUBJECT ?? process.env.VAPID_SUBJECT ?? '').trim();
  return {
    publicKey,
    privateKey,
    subject: /^(mailto:|https:\/\/)/.test(subject) ? subject : appOrigin(),
  };
}

/** What happened to one person's push. */
export interface PersonPush {
  /** Devices they have push on for. */
  devices: number;
  /** Devices the push service accepted the notification for. */
  delivered: number;
  /** Whether they wanted this kind pushed at all. */
  wanted: boolean;
}

export interface PushOutcome {
  configured: boolean;
  people: Map<string, PersonPush>;
}

type DeviceRow = Pick<
  StaffPushSubscriptionRow,
  'id' | 'user_email' | 'endpoint' | 'p256dh' | 'auth' | 'failure_count'
>;

/** Each person's two lists of switched-off kinds; fails open (everyone pushed). */
export async function readPrefs(
  db: SupabaseClient,
  emails: string[]
): Promise<Map<string, NotificationPrefs>> {
  const map = new Map<string, NotificationPrefs>();
  if (emails.length === 0) return map;
  const { data, error } = await db
    .from('staff_notification_prefs')
    .select('user_email, muted_kinds, push_muted_kinds')
    .in('user_email', emails);
  if (error) {
    console.warn('[push] preferences read failed:', error.message);
    return map;
  }
  for (const row of (data ?? []) as {
    user_email: string;
    muted_kinds: unknown;
    push_muted_kinds: unknown;
  }[]) {
    map.set(row.user_email, {
      muted: normalizeMutedKinds(row.muted_kinds),
      pushMuted: normalizePushMutedKinds(row.push_muted_kinds),
    });
  }
  return map;
}

async function readDevices(db: SupabaseClient, emails: string[]): Promise<DeviceRow[]> {
  if (emails.length === 0) return [];
  const { data, error } = await db
    .from('staff_push_subscriptions')
    .select('id, user_email, endpoint, p256dh, auth, failure_count')
    .in('user_email', emails)
    .order('updated_at', { ascending: false })
    .limit(emails.length * MAX_DEVICES_PER_PERSON);
  if (error) {
    console.warn('[push] devices read failed:', error.message);
    return [];
  }
  return (data ?? []) as DeviceRow[];
}

type SendResult = 'ok' | 'gone' | 'failed';

async function sendOne(
  config: PushConfig,
  device: DeviceRow,
  payload: PushPayload
): Promise<SendResult> {
  try {
    await webpush.sendNotification(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      JSON.stringify(payload),
      {
        TTL: TTL_SECONDS,
        urgency:
          payload.kind === 'mention' ||
          payload.kind === 'agent_alert' ||
          payload.kind === 'task_reminder'
            ? 'high'
            : 'normal',
        timeout: SEND_TIMEOUT_MS,
        vapidDetails: {
          subject: config.subject,
          publicKey: config.publicKey,
          privateKey: config.privateKey,
        },
      }
    );
    return 'ok';
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410) return 'gone';
    console.warn(
      '[push] send failed:',
      status ?? '',
      error instanceof Error ? error.message : error
    );
    return 'failed';
  }
}

/** Record how each device did: drop the gone ones, count the failures. */
async function recordResults(
  db: SupabaseClient,
  results: { device: DeviceRow; result: SendResult }[]
): Promise<void> {
  const now = new Date().toISOString();
  const ok = results.filter((r) => r.result === 'ok').map((r) => r.device.id);
  const gone = results
    .filter(
      (r) =>
        r.result === 'gone' || (r.result === 'failed' && r.device.failure_count + 1 >= MAX_FAILURES)
    )
    .map((r) => r.device.id);
  const failed = results.filter(
    (r) => r.result === 'failed' && r.device.failure_count + 1 < MAX_FAILURES
  );
  try {
    if (ok.length > 0) {
      const { error } = await db
        .from('staff_push_subscriptions')
        .update({ last_success_at: now, failure_count: 0 })
        .in('id', ok);
      if (error) console.warn('[push] success stamp failed:', error.message);
    }
    if (gone.length > 0) {
      const { error } = await db.from('staff_push_subscriptions').delete().in('id', gone);
      if (error) console.warn('[push] removing gone devices failed:', error.message);
    }
    for (const { device } of failed) {
      const { error } = await db
        .from('staff_push_subscriptions')
        .update({ last_failure_at: now, failure_count: device.failure_count + 1 })
        .eq('id', device.id);
      if (error) console.warn('[push] failure stamp failed:', error.message);
    }
  } catch (error) {
    console.warn('[push] recording results failed:', error);
  }
}

/** Send each person their payload on every device they have push on for. */
async function sendTo(
  db: SupabaseClient,
  config: PushConfig,
  payloads: Map<string, PushPayload>
): Promise<Map<string, { devices: number; delivered: number }>> {
  const out = new Map<string, { devices: number; delivered: number }>();
  for (const email of payloads.keys()) out.set(email, { devices: 0, delivered: 0 });
  const devices = await readDevices(db, [...payloads.keys()]);
  const perPerson = new Map<string, number>();
  const chosen = devices.filter((d) => {
    const n = (perPerson.get(d.user_email) ?? 0) + 1;
    perPerson.set(d.user_email, n);
    return n <= MAX_DEVICES_PER_PERSON && payloads.has(d.user_email);
  });
  const results = await Promise.all(
    chosen.map(async (device) => ({
      device,
      result: await sendOne(config, device, payloads.get(device.user_email) as PushPayload),
    }))
  );
  for (const { device, result } of results) {
    const tally = out.get(device.user_email);
    if (!tally) continue;
    tally.devices += 1;
    if (result === 'ok') tally.delivered += 1;
  }
  await recordResults(db, results);
  return out;
}

/**
 * Push one kind of notification to the people it was just written for, each
 * with their own payload (links differ per person), minus anyone who keeps
 * that kind off push. Never throws.
 */
export async function pushNotifications(
  db: SupabaseClient,
  kind: NotificationKind,
  payloads: Map<string, PushPayload>
): Promise<PushOutcome> {
  const config = pushConfig();
  const people = new Map<string, PersonPush>();
  if (!config || payloads.size === 0) return { configured: !!config, people };
  try {
    const prefs = await readPrefs(db, [...payloads.keys()]);
    const wanted = new Map<string, PushPayload>();
    for (const [email, payload] of payloads) {
      if (wantsPush(prefs.get(email), kind)) wanted.set(email, payload);
      else people.set(email, { devices: 0, delivered: 0, wanted: false });
    }
    const sent = await sendTo(db, config, wanted);
    for (const [email, tally] of sent) people.set(email, { ...tally, wanted: true });
  } catch (error) {
    console.warn('[push] push failed:', error);
  }
  return { configured: true, people };
}

/** A device as the preferences panel lists it. */
export interface DeviceView {
  endpoint: string;
  label: string;
  addedAt: string;
  lastSuccessAt: string | null;
}

/** The devices `email` has push on for, newest first; [] on any failure. */
export async function listDevices(db: SupabaseClient, email: string): Promise<DeviceView[]> {
  const { data, error } = await db
    .from('staff_push_subscriptions')
    .select('endpoint, device_label, created_at, last_success_at')
    .eq('user_email', email)
    .order('created_at', { ascending: false })
    .limit(MAX_DEVICES_PER_PERSON);
  if (error) {
    console.warn('[push] devices read failed:', error.message);
    return [];
  }
  return (
    (data ?? []) as Pick<
      StaffPushSubscriptionRow,
      'endpoint' | 'device_label' | 'created_at' | 'last_success_at'
    >[]
  ).map((row) => ({
    endpoint: row.endpoint,
    label: row.device_label || 'A browser',
    addedAt: row.created_at,
    lastSuccessAt: row.last_success_at,
  }));
}

/**
 * Store a device for `email`. The endpoint is the key: a browser that was
 * someone else's (a shared tablet) moves to whoever turned push on last.
 */
export async function saveDevice(
  db: SupabaseClient,
  email: string,
  device: PushDevice,
  label: string
): Promise<string | null> {
  const { error } = await db.from('staff_push_subscriptions').upsert(
    {
      user_email: email,
      endpoint: device.endpoint,
      p256dh: device.p256dh,
      auth: device.auth,
      device_label: label.slice(0, 120),
      failure_count: 0,
      last_failure_at: null,
    },
    { onConflict: 'endpoint' }
  );
  if (error) return error.message;
  // Keep the newest few per person; the rest are long-forgotten browsers.
  const { data } = await db
    .from('staff_push_subscriptions')
    .select('id')
    .eq('user_email', email)
    .order('updated_at', { ascending: false })
    .range(MAX_DEVICES_PER_PERSON, MAX_DEVICES_PER_PERSON + 50);
  const stale = ((data ?? []) as { id: string }[]).map((row) => row.id);
  if (stale.length > 0) {
    const { error: pruneError } = await db
      .from('staff_push_subscriptions')
      .delete()
      .in('id', stale);
    if (pruneError) console.warn('[push] pruning old devices failed:', pruneError.message);
  }
  return null;
}

/** Turn push off for one of `email`'s devices (only their own). */
export async function removeDevice(
  db: SupabaseClient,
  email: string,
  endpoint: string
): Promise<string | null> {
  const { error } = await db
    .from('staff_push_subscriptions')
    .delete()
    .eq('user_email', email)
    .eq('endpoint', endpoint);
  return error ? error.message : null;
}

/**
 * A test notification to every device of one person, whatever their
 * switches say: the "Send a test" button on the preferences panel.
 */
export async function pushTest(
  db: SupabaseClient,
  email: string
): Promise<{ configured: boolean; devices: number; delivered: number }> {
  const config = pushConfig();
  const who = normalizeEmail(email);
  if (!config || !who) return { configured: !!config, devices: 0, delivered: 0 };
  const payload: PushPayload = {
    title: 'Push notifications are on',
    body: 'This is how notifications from the Pyre dashboard will arrive on this device.',
    url: '/admin/notifications',
    tag: 'test',
    kind: 'test',
  };
  try {
    const sent = await sendTo(db, config, new Map([[who, payload]]));
    const tally = sent.get(who) ?? { devices: 0, delivered: 0 };
    return { configured: true, ...tally };
  } catch (error) {
    console.warn('[push] test failed:', error);
    return { configured: true, devices: 0, delivered: 0 };
  }
}
