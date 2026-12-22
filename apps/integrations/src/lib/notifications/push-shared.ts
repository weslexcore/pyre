// Push notifications: the pure parts shared by the browser (the preferences
// panel turning a device on) and the server (storing a device, sending to
// it). Client-bundle-safe: no db, env or web-push imports. The sender is
// ./push; the service worker that shows what arrives is public/sw.js.

import type { NotificationKind } from '@/lib/db';

/** The service worker that shows pushed notifications (public/sw.js). */
export const PUSH_WORKER_URL = '/sw.js';
/** Only the dashboard is under the worker: the public pages never see it. */
export const PUSH_WORKER_SCOPE = '/admin/';
export const PUSH_SUBSCRIPTIONS_URL = '/api/admin/push-subscriptions';

export const MAX_ENDPOINT = 1000;
const TITLE_MAX = 120;
const BODY_MAX = 300;

/** A device as the browser describes it (PushSubscription.toJSON()), checked. */
export interface PushDevice {
  endpoint: string;
  p256dh: string;
  auth: string;
}

const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;

/**
 * A subscription from a request body, or null when it is not one a push
 * service could have issued: an https endpoint and the two base64url keys.
 */
export function parsePushDevice(value: unknown): PushDevice | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = typeof v.endpoint === 'string' ? v.endpoint.trim() : '';
  const p256dh = typeof v.keys?.p256dh === 'string' ? v.keys.p256dh.trim() : '';
  const auth = typeof v.keys?.auth === 'string' ? v.keys.auth.trim() : '';
  if (!endpoint || endpoint.length > MAX_ENDPOINT || !endpoint.startsWith('https://')) return null;
  if (/\s/.test(endpoint)) return null;
  if (!p256dh || p256dh.length > 200 || !BASE64URL.test(p256dh)) return null;
  if (!auth || auth.length > 100 || !BASE64URL.test(auth)) return null;
  return { endpoint, p256dh, auth };
}

/**
 * A short name for a device from its user agent, for the list of devices on
 * the preferences panel ("iPhone", "Chrome on Mac").
 */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? '';
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'Mac'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Linux|CrOS/.test(ua)
              ? 'Linux'
              : '';
  if (os === 'iPhone' || os === 'iPad') return os;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : '';
  if (browser && os) return `${browser} on ${os}`;
  return browser || os || 'A browser';
}

/** What the service worker receives and shows. */
export interface PushPayload {
  title: string;
  body: string;
  /** A dashboard path to open on click. */
  url: string;
  /**
   * Same tag, same notification on the device: a newer notice about the same
   * thing replaces the older one instead of stacking.
   */
  tag: string;
  kind: NotificationKind | 'test';
}

function cap(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** A dashboard path to open, falling back to the inbox for anything else. */
export function pushUrl(href: string | null | undefined): string {
  return href?.startsWith('/admin') && !href.startsWith('//') ? href : '/admin/notifications';
}

/** The payload for one inbox row. */
export function payloadFor(row: {
  kind: NotificationKind;
  title: string;
  body?: string | null;
  href?: string | null;
  source_type: string;
  source_id: string;
}): PushPayload {
  return {
    title: cap(row.title, TITLE_MAX) || 'Pyre',
    body: cap(row.body ?? '', BODY_MAX),
    url: pushUrl(row.href),
    tag: `${row.kind}:${row.source_type}:${row.source_id}`.slice(0, 120),
    kind: row.kind,
  };
}

/** The base64url VAPID public key as the bytes PushManager.subscribe wants. */
export function applicationServerKey(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
