// Turning push notifications on and off in this browser, for the
// notification preferences panel. Browser-only: every function checks for the
// APIs it needs. iPhone and iPad only offer push to the dashboard once it is
// added to the home screen and opened from there (the manifest makes it an
// app), so "unsupported" there means "add it to your home screen first".

import { readError } from '@/lib/client/api';
import {
  applicationServerKey,
  PUSH_SUBSCRIPTIONS_URL,
  PUSH_WORKER_SCOPE,
  PUSH_WORKER_URL,
} from '@/lib/notifications/push-shared';

export type PushState =
  /** No push in this browser (or an iPhone not opened from the home screen). */
  | 'unsupported'
  /** The person blocked notifications for the site; only the browser can undo it. */
  | 'blocked'
  | 'off'
  | 'on';

export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/** On an iPhone or iPad, outside the home-screen app (where push is not offered). */
export function needsHomeScreen(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return ios && !standalone;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration(PUSH_WORKER_SCOPE);
  if (existing) return existing;
  return navigator.serviceWorker.register(PUSH_WORKER_URL, { scope: PUSH_WORKER_SCOPE });
}

/** This browser's subscription, if push is on here. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration(PUSH_WORKER_SCOPE);
  return reg ? reg.pushManager.getSubscription() : null;
}

export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const sub = await currentSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

async function send(method: 'PUT' | 'DELETE' | 'POST', body: unknown): Promise<unknown> {
  const res = await fetch(PUSH_SUBSCRIPTIONS_URL, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await readError(res));
  return res.json();
}

/**
 * Ask for permission (must run from a click), subscribe this browser with
 * the server's key, and store the subscription. Resolves the new state.
 */
export async function turnPushOn(publicKey: string): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  const permission = await Notification.requestPermission();
  if (permission === 'denied') return 'blocked';
  if (permission !== 'granted') return 'off';
  const reg = await registration();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another key (keys rotated) can't be reused.
  if (sub) {
    const key = sub.options.applicationServerKey;
    const wanted = applicationServerKey(publicKey);
    const same =
      key &&
      key.byteLength === wanted.byteLength &&
      new Uint8Array(key).every((b, i) => b === wanted[i]);
    if (!same) {
      await sub.unsubscribe();
      sub = null;
    }
  }
  sub ??= await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: applicationServerKey(publicKey),
  });
  await send('PUT', { subscription: sub.toJSON() });
  return 'on';
}

/** Turn push off in this browser and forget it on the server. */
export async function turnPushOff(): Promise<PushState> {
  const sub = await currentSubscription();
  if (sub) {
    await send('DELETE', { endpoint: sub.endpoint });
    await sub.unsubscribe();
  }
  return pushSupported() ? 'off' : 'unsupported';
}

/** Forget another device of this person's (from the list on the panel). */
export async function removeDeviceEndpoint(endpoint: string): Promise<unknown> {
  return send('DELETE', { endpoint });
}

/** A test notification to every device this person has. */
export async function sendTestPush(): Promise<{ devices: number; delivered: number }> {
  return (await send('POST', { test: true })) as { devices: number; delivered: number };
}
