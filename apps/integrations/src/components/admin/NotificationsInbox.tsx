// /admin/notifications: everything live in the viewer's inbox, unread
// first. Rows can be opened (which reads them), marked read all at once,
// swiped read or unread one by one, or dismissed; each change is applied to the list immediately and
// written through, and the header bell hears about the new count via the
// NOTIFICATIONS_EVENT so it updates without a navigation.
//
// The list narrows by read state and by kind from the filter menu (unread
// only, and any number of the kinds present, each with its count); the filter
// lives in the URL so a reload or a shared link lands on the same view. The
// search box beside the menu narrows what is left by the words typed (title,
// detail, type name). "Mark read" follows both. The Preferences panel sets which kinds reach the inbox at all.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { readError } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import { useDismiss } from '@/lib/client/useDismiss';
import type { NotificationKind, StaffNotificationRow } from '@/lib/db';
import {
  emitUnreadCount,
  filterInbox,
  type InboxFilter,
  inboxFilterSearch,
  isUnread,
  KIND_DETAILS,
  kindCounts,
  NOTIFICATION_KINDS,
  parseInboxFilter,
  sortInbox,
} from '@/lib/notifications/types';
import { NOTIFICATION_PREFS_HASH } from './adminTools';
import { SearchField } from './boards/SearchField';
import { CheckAllIcon, FilterIcon, GearIcon } from './ChatIcons';
import { IconTip } from './IconTip';
import { chipClass } from './messagesUi';
import { KIND_STYLE, NotificationList } from './NotificationList';
import { NotificationPreferences } from './NotificationPreferences';
import { iconButtonClass } from './ui';

// The full inbox is the one reader that also asks for the dead-row sweep.
const FEED_URL = '/api/admin/notifications?limit=200&sweep=1';

interface FeedResponse {
  notifications: StaffNotificationRow[];
  unreadCount: number;
}

const DEFAULT_FILTER: InboxFilter = { unreadOnly: false, kinds: [] };

async function patch(body: Record<string, unknown>): Promise<{ unreadCount: number }> {
  const res = await fetch('/api/admin/notifications', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as { unreadCount: number };
}

function emptyText(filter: InboxFilter, total: number): string {
  if (total === 0) return 'No notifications yet.';
  if (filter.kinds.length > 1) {
    return filter.unreadOnly ? 'Nothing unread of these types.' : 'Nothing of these types.';
  }
  const kind = filter.kinds.length === 1 ? KIND_DETAILS[filter.kinds[0]].label.toLowerCase() : null;
  if (filter.unreadOnly) return kind ? `No unread ${kind}.` : 'No unread notifications.';
  return kind ? `No ${kind} in your inbox.` : 'No notifications yet.';
}

/** The rows whose title, detail or type name holds every word typed. */
function searchInbox(rows: StaffNotificationRow[], query: string): StaffNotificationRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return rows;
  return rows.filter((n) => {
    const text = `${n.title} ${n.body} ${KIND_DETAILS[n.kind].label}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** The bar's icon buttons, as tall as the search field beside them. */
const toolButtonClass = `${iconButtonClass} h-10 w-10`;

const menuRowClass =
  'flex cursor-pointer items-center gap-2.5 rounded px-2 py-1.5 hover:bg-white/5 has-[:focus-visible]:bg-white/10';
const menuCheckClass = 'h-3.5 w-3.5 shrink-0 accent-[var(--pyre-gold)]';

export function NotificationsInbox() {
  const feed = useCachedJson<FeedResponse>(FEED_URL);
  const [filter, setFilterState] = useState<InboxFilter>(DEFAULT_FILTER);
  const [showPrefs, setShowPrefs] = useState(false);
  const [showFilter, setShowFilter] = useState(false);
  const [query, setQuery] = useState('');
  const filterRef = useRef<HTMLDivElement>(null);
  const closeFilter = useCallback(() => setShowFilter(false), []);
  useDismiss(filterRef, showFilter, closeFilter);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The URL is read after mount (the server render has no location), so the
  // first paint is the default view and the filter follows a beat later.
  useEffect(() => {
    setFilterState(parseInboxFilter(window.location.search));
  }, []);

  // The bell's gear links here with the Preferences hash: open the panel and
  // bring it into view, on arrival and when the gear is pressed on this page.
  useEffect(() => {
    const openFromHash = () => {
      if (window.location.hash !== NOTIFICATION_PREFS_HASH) return;
      setShowPrefs(true);
      requestAnimationFrame(() =>
        document.getElementById('notification-prefs')?.scrollIntoView({ block: 'nearest' })
      );
    };
    openFromHash();
    window.addEventListener('hashchange', openFromHash);
    return () => window.removeEventListener('hashchange', openFromHash);
  }, []);

  const setFilter = (next: InboxFilter) => {
    setFilterState(next);
    const url = `${window.location.pathname}${inboxFilterSearch(next)}${window.location.hash}`;
    window.history.replaceState(window.history.state, '', url);
  };

  const rows = useMemo(() => sortInbox(feed.data?.notifications ?? []), [feed.data]);
  const unreadCount = rows.filter((n) => isUnread(n)).length;
  const counts = useMemo(() => kindCounts(rows), [rows]);
  const searching = query.trim() !== '';
  const shown = searchInbox(filterInbox(rows, filter), query);
  // What "Mark read" covers: the whole inbox, or the unread rows of the
  // chosen kinds that match the search.
  const unreadInView =
    filter.kinds.length > 0 || searching
      ? searchInbox(filterInbox(rows, { unreadOnly: true, kinds: filter.kinds }), query)
      : null;
  const markableCount = unreadInView ? unreadInView.length : unreadCount;

  const settle = (unread: number) => {
    emitUnreadCount(unread);
    invalidateJson('/api/admin/notifications');
  };

  const markAllRead = async () => {
    setBusy(true);
    setError(null);
    const now = new Date().toISOString();
    const ids = unreadInView ? new Set(unreadInView.map((n) => n.id)) : null;
    feed.setData((prev) =>
      prev
        ? {
            ...prev,
            unreadCount: ids ? Math.max(0, prev.unreadCount - ids.size) : 0,
            notifications: prev.notifications.map((n) =>
              n.read_at || (ids && !ids.has(n.id)) ? n : { ...n, read_at: now }
            ),
          }
        : prev
    );
    try {
      const { unreadCount } = await patch(
        ids ? { ids: [...ids], read: true } : { all: true, read: true }
      );
      settle(unreadCount);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to mark read');
      await feed.reload();
    } finally {
      setBusy(false);
    }
  };

  const open = (n: StaffNotificationRow) => {
    if (!isUnread(n)) return;
    const now = new Date().toISOString();
    feed.setData((prev) =>
      prev
        ? {
            ...prev,
            notifications: prev.notifications.map((r) =>
              r.id === n.id ? { ...r, read_at: now } : r
            ),
          }
        : prev
    );
    void fetch('/api/admin/notifications', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [n.id], read: true }),
      keepalive: true,
    }).finally(() => invalidateJson('/api/admin/notifications'));
    emitUnreadCount(Math.max(0, unreadCount - 1));
  };

  const toggleRead = async (n: StaffNotificationRow, read: boolean) => {
    setError(null);
    const readAt = read ? new Date().toISOString() : null;
    feed.setData((prev) =>
      prev
        ? {
            ...prev,
            notifications: prev.notifications.map((r) =>
              r.id === n.id ? { ...r, read_at: readAt } : r
            ),
          }
        : prev
    );
    try {
      const { unreadCount } = await patch({ ids: [n.id], read });
      settle(unreadCount);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update');
      await feed.reload();
    }
  };

  const dismissRow = async (n: StaffNotificationRow) => {
    setError(null);
    feed.setData((prev) =>
      prev ? { ...prev, notifications: prev.notifications.filter((r) => r.id !== n.id) } : prev
    );
    try {
      const { unreadCount } = await patch({ ids: [n.id], dismissed: true });
      settle(unreadCount);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to dismiss');
      await feed.reload();
    }
  };

  const markLabel = searching
    ? 'Mark results read'
    : filter.kinds.length === 0
      ? 'Mark all read'
      : filter.kinds.length === 1
        ? `Mark ${KIND_DETAILS[filter.kinds[0]].label} read`
        : 'Mark these types read';
  // A chosen kind stays in the menu after its last row goes, so the view
  // doesn't silently jump back to everything.
  const options = NOTIFICATION_KINDS.filter(
    (kind) => filter.kinds.includes(kind) || counts.some((c) => c.kind === kind)
  ).map((kind) => counts.find((c) => c.kind === kind) ?? { kind, total: 0, unread: 0 });
  const activeFilters = filter.kinds.length + (filter.unreadOnly ? 1 : 0);
  const filterLabel =
    activeFilters > 0 ? `Filter notifications, ${activeFilters} on` : 'Filter notifications';
  const toggleKind = (kind: NotificationKind) =>
    setFilter({
      ...filter,
      kinds: NOTIFICATION_KINDS.filter((k) => (k === kind) !== filter.kinds.includes(k)),
    });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div ref={filterRef} className="relative">
          <IconTip label="Filter">
            <button
              type="button"
              aria-label={filterLabel}
              aria-expanded={showFilter}
              aria-controls="notification-filter"
              onClick={() => setShowFilter((open) => !open)}
              className={`relative ${toolButtonClass} ${
                showFilter || activeFilters > 0 ? 'border-white/40 text-white' : ''
              }`}
            >
              <FilterIcon />
              {activeFilters > 0 && (
                <span className="absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--pyre-gold)] px-1 font-mono text-[10px] font-bold text-[var(--pyre-black)]">
                  {activeFilters}
                </span>
              )}
            </button>
          </IconTip>
          {showFilter && (
            <div
              id="notification-filter"
              className="absolute top-full left-0 z-30 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-md border border-white/10 bg-[var(--pyre-black)] p-1.5 shadow-lg"
            >
              <label className={menuRowClass}>
                <input
                  type="checkbox"
                  className={menuCheckClass}
                  checked={filter.unreadOnly}
                  onChange={(e) => setFilter({ ...filter, unreadOnly: e.target.checked })}
                />
                <span className="flex-1 text-sm text-[var(--pyre-creme)]">Unread only</span>
                <span className="font-mono text-[10px] text-white/40">{unreadCount}</span>
              </label>
              {options.length > 0 && (
                <fieldset className="mt-1.5 border-t border-white/10 pt-1.5">
                  <legend className="sr-only">Show notifications of type</legend>
                  <div className="max-h-[50dvh] overflow-y-auto overscroll-contain">
                    {options.map(({ kind, total, unread }) => (
                      <label
                        key={kind}
                        className={menuRowClass}
                        title={`${KIND_DETAILS[kind].label}: ${total} in your inbox, ${unread} unread`}
                      >
                        <input
                          type="checkbox"
                          className={menuCheckClass}
                          checked={filter.kinds.includes(kind)}
                          onChange={() => toggleKind(kind)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className={`${chipClass} ${KIND_STYLE[kind]}`}>
                            {KIND_DETAILS[kind].label}
                          </span>
                        </span>
                        <span className="font-mono text-[10px] text-white/40">
                          {unread > 0 ? `${unread}/${total}` : total}
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              {activeFilters > 0 && (
                <button
                  type="button"
                  onClick={() => setFilter(DEFAULT_FILTER)}
                  className="mt-1.5 w-full border-t border-white/10 px-2 pt-2 pb-1 text-left font-mono text-[10px] uppercase tracking-wide text-white/50 hover:text-white"
                >
                  Clear filters
                </button>
              )}
            </div>
          )}
        </div>
        <SearchField id="notifications-search" value={query} onChange={setQuery} />
        <div className="ml-auto flex items-center gap-2">
          {feed.refreshing && (
            <span className="font-mono text-[10px] text-white/30">refreshing…</span>
          )}
          {/* Nothing unread in view, nothing to mark: the button goes. */}
          {markableCount > 0 && (
            <IconTip label={markLabel}>
              <button
                type="button"
                aria-label={markLabel}
                className={toolButtonClass}
                disabled={busy}
                onClick={() => void markAllRead()}
              >
                <CheckAllIcon />
              </button>
            </IconTip>
          )}
          <IconTip label="Preferences">
            <button
              type="button"
              aria-label="Preferences"
              className={`${toolButtonClass} ${showPrefs ? 'border-white/40 text-white' : ''}`}
              aria-expanded={showPrefs}
              aria-controls="notification-prefs"
              onClick={() => setShowPrefs((open) => !open)}
            >
              <GearIcon />
            </button>
          </IconTip>
        </div>
      </div>

      {showPrefs && (
        <div id="notification-prefs">
          <NotificationPreferences />
        </div>
      )}

      {error && <ErrorBanner>{error}</ErrorBanner>}
      {feed.error && !feed.data && (
        <p role="alert" className="text-sm text-[var(--pyre-red)]">
          Couldn't load notifications: {feed.error}
        </p>
      )}

      {feed.loading ? (
        <p className="py-8 text-center text-sm text-white/40">Loading…</p>
      ) : (
        <NotificationList
          notifications={shown}
          emptyText={
            searching && rows.length > 0
              ? `Nothing matches "${query.trim()}".`
              : emptyText(filter, rows.length)
          }
          onOpen={open}
          onDismiss={(n) => void dismissRow(n)}
          onToggleRead={(n, read) => void toggleRead(n, read)}
        />
      )}
    </div>
  );
}
