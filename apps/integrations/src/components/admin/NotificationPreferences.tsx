// The notification preferences panel on /admin/notifications: per kind of
// notification this person can receive, one switch for whether it reaches
// their inbox and one for whether it is also pushed to their devices, plus
// turning push on for this device. Both are opt-out — every switch starts
// on — and switching a kind off only stops new ones; what is already in the
// inbox stays. Each flip is applied at once and saved through
// /api/admin/notification-prefs; a failed save puts the switch back.
//
// Push needs a device first: "Turn on" asks the browser for permission and
// stores this browser's subscription (lib/client/push). On an iPhone or iPad
// the browser only offers push once the dashboard is on the home screen and
// opened from there, so the panel says so instead of offering the button.

import { useEffect, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { readError } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import {
  currentSubscription,
  needsHomeScreen,
  type PushState,
  pushState,
  removeDeviceEndpoint,
  sendTestPush,
  turnPushOff,
  turnPushOn,
} from '@/lib/client/push';
import type { NotificationKind } from '@/lib/db';
import {
  type NotificationKindOption,
  normalizeMutedKinds,
  normalizePushMutedKinds,
} from '@/lib/notifications/types';
import { Toggle } from './Toggle';

export const PREFS_URL = '/api/admin/notification-prefs';

export interface PushDeviceView {
  endpoint: string;
  label: string;
  addedAt: string;
  lastSuccessAt: string | null;
}

export interface PrefsResponse {
  muted: NotificationKind[];
  pushMuted: NotificationKind[];
  kinds: NotificationKindOption[];
  push: { configured: boolean; publicKey: string | null; devices: PushDeviceView[] };
}

type Lists = Pick<PrefsResponse, 'muted' | 'pushMuted'>;

export function NotificationPreferences() {
  const prefs = useCachedJson<PrefsResponse>(PREFS_URL);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const muted = new Set(prefs.data?.muted ?? []);
  const pushMuted = new Set(prefs.data?.pushMuted ?? []);

  const save = async (next: Partial<Lists>) => {
    const previous: Lists = {
      muted: prefs.data?.muted ?? [],
      pushMuted: prefs.data?.pushMuted ?? [],
    };
    setSaving(true);
    setError(null);
    prefs.setData((prev) => (prev ? { ...prev, ...next } : prev));
    try {
      const res = await fetch(PREFS_URL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      if (!res.ok) throw new Error(await readError(res));
      const saved = (await res.json()) as Lists;
      prefs.setData((prev) =>
        prev ? { ...prev, muted: saved.muted, pushMuted: saved.pushMuted } : prev
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save');
      prefs.setData((prev) => (prev ? { ...prev, ...previous } : prev));
    } finally {
      setSaving(false);
    }
  };

  const flipInbox = (kind: NotificationKind, on: boolean) => {
    const next = new Set(muted);
    if (on) next.delete(kind);
    else next.add(kind);
    void save({ muted: normalizeMutedKinds([...next]) });
  };

  const flipPush = (kind: NotificationKind, on: boolean) => {
    const next = new Set(pushMuted);
    if (on) next.delete(kind);
    else next.add(kind);
    void save({ pushMuted: normalizePushMutedKinds([...next]) });
  };

  const offCount = muted.size;
  const push = prefs.data?.push;
  const setDevices = (devices: PushDeviceView[]) =>
    prefs.setData((prev) => (prev ? { ...prev, push: { ...prev.push, devices } } : prev));

  return (
    <section
      aria-labelledby="notification-prefs-heading"
      className="space-y-4 rounded border border-white/10 p-4"
    >
      <div>
        <h2
          id="notification-prefs-heading"
          className="font-mono text-xs uppercase tracking-wide text-white/70"
        >
          What reaches you
        </h2>
        <p className="mt-1 text-sm text-white/50">
          Choose the kinds that reach your inbox, and the ones that are also sent as push
          notifications to your devices. Only new notifications are affected — anything already here
          stays until you clear it.
          {offCount > 0 && ` ${offCount} switched off.`}
        </p>
      </div>

      {error && <ErrorBanner>{error}</ErrorBanner>}
      {prefs.error && !prefs.data && (
        <p role="alert" className="text-sm text-[var(--pyre-red)]">
          Couldn't load your preferences: {prefs.error}
        </p>
      )}

      {push && (
        <PushDevices
          configured={push.configured}
          publicKey={push.publicKey}
          devices={push.devices}
          onDevices={setDevices}
        />
      )}

      {prefs.loading ? (
        <p className="py-4 text-center text-sm text-white/40">Loading…</p>
      ) : (
        <div>
          <div
            aria-hidden="true"
            className="flex items-center gap-3 border-b border-white/5 pb-1.5 font-mono text-[10px] uppercase tracking-wide text-white/40"
          >
            <span className="flex-1">Kind</span>
            <span className="w-11 text-center">Inbox</span>
            {push?.configured && <span className="w-11 text-center">Push</span>}
          </div>
          <ul className="divide-y divide-white/5">
            {(prefs.data?.kinds ?? []).map((option) => {
              const inboxOn = option.required || !muted.has(option.kind);
              const pushOn = inboxOn && !pushMuted.has(option.kind);
              return (
                <li key={option.kind} className="flex items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-[var(--pyre-creme)]">
                      {option.label}
                      {option.required && (
                        <span className="ml-2 font-mono text-[10px] font-normal uppercase tracking-wide text-white/40">
                          Always in inbox
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-white/50">{option.description}</p>
                  </div>
                  <Toggle
                    checked={inboxOn}
                    disabled={option.required || saving}
                    label={`${option.label} in your inbox`}
                    onChange={(next) => flipInbox(option.kind, next)}
                  />
                  {push?.configured && (
                    <Toggle
                      checked={pushOn}
                      disabled={!inboxOn || saving}
                      label={`${option.label} as push notifications`}
                      onChange={(next) => flipPush(option.kind, next)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}

const buttonClass =
  'rounded border border-white/20 px-3 py-1.5 text-sm text-[var(--pyre-creme)] hover:border-white/40 disabled:opacity-40';

/** Push on this device, and the other devices it is on for. */
function PushDevices({
  configured,
  publicKey,
  devices,
  onDevices,
}: {
  configured: boolean;
  publicKey: string | null;
  devices: PushDeviceView[];
  onDevices: (devices: PushDeviceView[]) => void;
}) {
  const [state, setState] = useState<PushState | null>(null);
  const [here, setHere] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const [s, sub] = await Promise.all([
        pushState().catch(() => 'unsupported' as const),
        currentSubscription().catch(() => null),
      ]);
      if (!live) return;
      setState(s);
      setHere(sub?.endpoint ?? null);
    })();
    return () => {
      live = false;
    };
  }, []);

  if (!configured) {
    return (
      <p className="rounded border border-white/10 p-3 text-sm text-white/50">
        Push notifications aren't set up on this site yet.
      </p>
    );
  }

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    const res = await fetch(PREFS_URL);
    if (res.ok) onDevices(((await res.json()) as PrefsResponse).push.devices);
    const sub = await currentSubscription();
    setHere(sub?.endpoint ?? null);
  };

  const turnOn = () =>
    run(async () => {
      if (!publicKey) throw new Error('Push is not set up on this site');
      const next = await turnPushOn(publicKey);
      setState(next);
      if (next === 'blocked') {
        setError('Notifications are blocked for this site. Allow them in your browser settings.');
      }
      await refresh();
    });

  const turnOff = () =>
    run(async () => {
      setState(await turnPushOff());
      await refresh();
    });

  const test = () =>
    run(async () => {
      const { devices: n, delivered } = await sendTestPush();
      setStatus(
        n === 0
          ? 'No device has push on yet.'
          : `Sent to ${delivered} of ${n} device${n === 1 ? '' : 's'}.`
      );
    });

  const remove = (endpoint: string) =>
    run(async () => {
      if (endpoint === here) {
        setState(await turnPushOff());
      } else {
        await removeDeviceEndpoint(endpoint);
      }
      await refresh();
    });

  const homeScreen = state === 'unsupported' && needsHomeScreen();

  return (
    <div className="space-y-2 rounded border border-white/10 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-[var(--pyre-creme)]">
            Push notifications on this device
          </div>
          <p className="text-xs text-white/50" aria-live="polite">
            {state === null && 'Checking…'}
            {state === 'on' && 'On. The kinds switched on under Push arrive here.'}
            {state === 'off' && 'Off on this device.'}
            {state === 'blocked' &&
              'Blocked. Allow notifications for this site in your browser settings, then come back.'}
            {state === 'unsupported' &&
              (homeScreen
                ? 'To get push on an iPhone or iPad, add this dashboard to your home screen (Share, then Add to Home Screen) and open it from there.'
                : "This browser doesn't support push notifications.")}
          </p>
        </div>
        {state === 'off' && (
          <button type="button" className={buttonClass} disabled={busy} onClick={turnOn}>
            Turn on
          </button>
        )}
        {state === 'on' && (
          <button type="button" className={buttonClass} disabled={busy} onClick={turnOff}>
            Turn off
          </button>
        )}
        {devices.length > 0 && (
          <button type="button" className={buttonClass} disabled={busy} onClick={test}>
            Send a test
          </button>
        )}
      </div>

      {error && <ErrorBanner>{error}</ErrorBanner>}
      {status && (
        <p className="text-xs text-white/60" role="status">
          {status}
        </p>
      )}

      {devices.length > 0 && (
        <div>
          <h3 className="font-mono text-[10px] uppercase tracking-wide text-white/40">
            Your devices with push on
          </h3>
          <ul className="mt-1 divide-y divide-white/5">
            {devices.map((device) => (
              <li key={device.endpoint} className="flex items-center gap-3 py-1.5 text-sm">
                <span className="min-w-0 flex-1 truncate text-white/80">
                  {device.label}
                  {device.endpoint === here && (
                    <span className="ml-2 text-xs text-white/40">this device</span>
                  )}
                </span>
                <button
                  type="button"
                  className="text-xs text-white/50 underline-offset-2 hover:text-white hover:underline disabled:opacity-40"
                  disabled={busy}
                  aria-label={`Turn off push on ${device.label}`}
                  onClick={() => remove(device.endpoint)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
