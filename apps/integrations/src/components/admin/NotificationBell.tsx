// The bell in the admin header: a badge with the unread count, and a
// popover of the latest unread rows with a link to the full inbox. The
// count is painted by the server on every page (initialCount), so opening a
// page costs no extra request; from there the person's Realtime channel
// (lib/client/useRealtimeNotifications) refetches the moment a row of
// theirs changes, a slow poll while the tab is visible covers a socket that
// is down, opening the popover fetches the rows, and the
// NOTIFICATIONS_EVENT the inbox and thread islands fire after they mark
// rows read updates it in place. The rows go through the shared JSON cache,
// so the popover reopens on the next page with what it showed on the last
// one while a fresh list arrives. Rows in the popover can be dismissed (the
// button, or a left swipe with a finger or the mouse) or swiped read and
// unread — each shows at once
// and is put back if the server refuses; a row read here stays in the list
// until the next fetch so the swipe can be taken back. Header islands
// remount on every ClientRouter navigation, so the poll timer never
// outlives a page.
// The gear beside "mark all read" opens the inbox with its Preferences panel
// showing. Popover mechanics follow AdminNav; the panel slides out from
// behind the header (styles/admin.css).
import { useCallback, useEffect, useRef, useState } from 'react';
import { readError } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import { optimistic } from '@/lib/client/optimistic';
import { useDismiss } from '@/lib/client/useDismiss';
import { HEADER_PANEL_EXIT_MS, usePresence } from '@/lib/client/usePresence';
import { useRealtimeNotifications } from '@/lib/client/useRealtimeNotifications';
import type { StaffNotificationRow } from '@/lib/db';
import { isUnread, NOTIFICATIONS_EVENT } from '@/lib/notifications/types';
import { NOTIFICATION_PREFS_HREF, NOTIFICATIONS_HREF } from './adminTools';
import { CheckAllIcon, GearIcon } from './ChatIcons';
import { IconTip } from './IconTip';
import { NotificationList } from './NotificationList';

const POLL_MS = 60_000;
const POPOVER_LIMIT = 5;
const FEED_URL = `/api/admin/notifications?limit=${POPOVER_LIMIT}`;

interface FeedResponse {
  notifications: StaffNotificationRow[];
  unreadCount: number;
}

async function patch(body: Record<string, unknown>): Promise<{ unreadCount: number }> {
  const res = await fetch('/api/admin/notifications', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as { unreadCount: number };
}

function BellIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M9 2a4.5 4.5 0 0 0-4.5 4.5V10L3 12.5h12L13.5 10V6.5A4.5 4.5 0 0 0 9 2Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path
        d="M7.25 15a1.75 1.75 0 0 0 3.5 0"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function NotificationBell({ initialCount }: { initialCount: number }) {
  const [count, setCount] = useState(initialCount);
  const [open, setOpen] = useState(false);
  const { mounted, closing } = usePresence(open, HEADER_PANEL_EXIT_MS);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // The feed is only wanted once the popover opens or the poll first ticks:
  // until then the server-painted count is all the page needs, and no
  // request goes out for it.
  const [wanted, setWanted] = useState(false);
  const {
    data: feed,
    error: feedError,
    loading,
    reload: refetch,
    setData: setFeed,
  } = useCachedJson<FeedResponse>(wanted ? FEED_URL : null);

  // Whatever the feed says is the count now — the server prop was right at
  // render time, and any island that changes it fires the event below.
  const reload = useCallback(async () => {
    setWanted(true);
    await refetch();
  }, [refetch]);
  const lastSeen = useRef<FeedResponse | null>(null);
  useEffect(() => {
    if (!feed || feed === lastSeen.current) return;
    lastSeen.current = feed;
    setCount(feed.unreadCount);
  }, [feed]);
  // The first read happens once the popover asks for it (the hook stands
  // down while `wanted` is false, and only its own fetch can set this).
  useEffect(() => {
    if (feedError) setError(feedError);
  }, [feedError]);

  // The popover lists what was unread when it was last fetched; a row read
  // from it afterwards keeps its place until the next fetch, so the swipe
  // can be taken back. Those rows are remembered here and forgotten when a
  // fetch lands (reload resolves once it has).
  const touched = useRef(new Set<string>());
  const rows = (feed?.notifications ?? []).filter((n) => isUnread(n) || touched.current.has(n.id));

  useEffect(() => {
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<number>).detail;
      if (typeof detail === 'number') setCount(detail);
      invalidateJson('/api/admin/notifications');
    };
    document.addEventListener(NOTIFICATIONS_EVENT, onEvent);
    return () => document.removeEventListener(NOTIFICATIONS_EVENT, onEvent);
  }, []);

  // Live updates: the person's own Realtime channel says when a row of
  // theirs changed, and the feed is refetched at once. While that channel is
  // up the poll below stands down; it is the fallback for a socket that
  // never connected (a strict network, an old browser) or dropped.
  const live = useRealtimeNotifications(
    useCallback(() => {
      invalidateJson('/api/admin/notifications');
      void reload();
    }, [reload])
  );
  const liveRef = useRef(live);
  liveRef.current = live;

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !liveRef.current) void reload();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reload]);

  const closePanel = useCallback(() => setOpen(false), []);
  useDismiss(rootRef, open, closePanel);

  const toggle = useCallback(() => {
    setOpen((v) => {
      if (!v) {
        touched.current.clear();
        void reload().then(() => touched.current.clear());
      }
      return !v;
    });
  }, [reload]);

  const markAllRead = async () => {
    setError(null);
    const before = count;
    setCount(0);
    await optimistic(
      setFeed,
      (prev) => (prev ? { ...prev, unreadCount: 0, notifications: [] } : prev),
      async () => {
        const data = await patch({ all: true, read: true });
        setCount(data.unreadCount);
        return data;
      },
      {
        reconcile: (prev, data) => (prev ? { ...prev, unreadCount: data.unreadCount } : prev),
        onError: (message) => {
          setCount(before);
          setError(message || 'Failed to mark read');
        },
      }
    );
    invalidateJson('/api/admin/notifications');
  };

  const markOneRead = (n: StaffNotificationRow) => {
    if (!isUnread(n)) return;
    setCount((c) => Math.max(0, c - 1));
    void fetch('/api/admin/notifications', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [n.id], read: true }),
      keepalive: true,
    }).finally(() => invalidateJson('/api/admin/notifications'));
  };

  const setRow = (id: string, update: Partial<StaffNotificationRow> | null) =>
    setFeed((prev) =>
      prev
        ? {
            ...prev,
            notifications: update
              ? prev.notifications.map((r) => (r.id === id ? { ...r, ...update } : r))
              : prev.notifications.filter((r) => r.id !== id),
          }
        : prev
    );

  const settle = async (body: Record<string, unknown>, failure: string) => {
    setError(null);
    try {
      const data = await patch(body);
      setCount(data.unreadCount);
    } catch (e) {
      setError(e instanceof Error ? e.message : failure);
      await reload();
    } finally {
      invalidateJson('/api/admin/notifications');
    }
  };

  const toggleRead = (n: StaffNotificationRow, read: boolean) => {
    if (read === !isUnread(n)) return;
    touched.current.add(n.id);
    setRow(n.id, { read_at: read ? new Date().toISOString() : null });
    setCount((c) => Math.max(0, c + (read ? -1 : 1)));
    void settle({ ids: [n.id], read }, 'Failed to update');
  };

  const dismissRow = (n: StaffNotificationRow) => {
    setRow(n.id, null);
    if (isUnread(n)) setCount((c) => Math.max(0, c - 1));
    void settle({ ids: [n.id], dismissed: true }, 'Failed to dismiss');
  };
  const label = count > 0 ? `Notifications, ${count} unread` : 'Notifications';

  return (
    // Static on mobile so the panel below anchors to the header's relative
    // container (the row AdminLayout marks) and spans its full width; relative
    // from md+ so it hangs under the bell instead. Anchoring it to this
    // wrapper at every breakpoint would pin the mobile panel to the 40px
    // button, which is far too narrow to read.
    <div ref={rootRef} className="md:relative">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls="notification-panel"
        onClick={toggle}
        className="relative flex h-10 w-10 items-center justify-center rounded-md border border-white/20 text-[var(--pyre-creme)] transition-colors hover:border-white/40 hover:bg-white/10"
      >
        <BellIcon />
        {count > 0 && (
          <span
            data-testid="unread-badge"
            className="absolute -top-1.5 -right-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--pyre-red)] px-1 font-mono text-[10px] font-bold text-white"
          >
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>

      {mounted && (
        <div
          id="notification-panel"
          inert={closing}
          data-closing={closing || undefined}
          className={`header-panel absolute inset-x-0 top-full flex max-h-[calc(100dvh-4.25rem)] flex-col border-t border-white/10 bg-[var(--pyre-black)] shadow-lg md:inset-x-auto md:right-0 md:mt-2 md:max-h-[calc(100dvh-5rem)] md:w-80 md:rounded-md md:border md:border-white/10`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
            <span className="font-mono text-[10px] font-bold uppercase tracking-wide text-white/40">
              {count > 0 ? `${count} unread` : 'All caught up'}
            </span>
            <div className="-my-1 -mr-1.5 flex items-center gap-0.5">
              {count > 0 && (
                <IconTip label="Mark all read">
                  <button
                    type="button"
                    aria-label="Mark all read"
                    onClick={() => void markAllRead()}
                    className="flex h-7 w-7 items-center justify-center rounded text-white/50 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    <CheckAllIcon />
                  </button>
                </IconTip>
              )}
              <IconTip label="Notification preferences">
                <a
                  href={NOTIFICATION_PREFS_HREF}
                  data-astro-prefetch="tap"
                  aria-label="Notification preferences"
                  onClick={closePanel}
                  className="flex h-7 w-7 items-center justify-center rounded text-white/50 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <GearIcon />
                </a>
              </IconTip>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {error && <p className="px-3 py-2 text-xs text-[var(--pyre-red)]">{error}</p>}
            {loading && !feed ? (
              <p className="px-3 py-4 text-center text-xs text-white/40">Loading…</p>
            ) : (
              <NotificationList
                notifications={rows}
                compact
                emptyText="No unread notifications."
                onOpen={markOneRead}
                onDismiss={dismissRow}
                onToggleRead={toggleRead}
              />
            )}
          </div>
          <a
            href={NOTIFICATIONS_HREF}
            data-astro-prefetch="tap"
            className="border-t border-white/10 px-3 py-2.5 text-center font-mono text-xs font-bold uppercase tracking-wide text-[var(--pyre-creme)] hover:bg-white/10 hover:text-white"
          >
            All notifications
          </a>
        </div>
      )}
    </div>
  );
}
