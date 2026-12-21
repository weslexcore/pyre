// What Pyre Agent reads of the asker's own inbox (/admin/notifications): the
// live notifications addressed to them — newest first with unread ones on
// top, as the inbox shows them — with the unread count and per-kind totals.
// Answers "what do I need to look at?", "anything unread?", "did anyone
// mention me this week?".
//
// Visibility is the inbox API's (pages/api/admin/notifications.ts): every
// dashboard user has an inbox, and every query is scoped to the asker's own
// email — there is no way to read anyone else's, and no admin override.
// Live means not dismissed and not expired (lib/notifications/types). Who
// caused a notification is named by roster display name, never by email.
// This is read-only: nothing is marked read. Pure shaping is split from the
// read so notifications.test.ts pins it down without a database.
// Server-only.

import { addDays, easternToUtc, todayEastern, utcToEastern } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, NOTIFICATIONS_HREF } from '@/components/admin/adminTools';
import type { NotificationKind, StaffNotificationRow } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import {
  inboxFilterSearch,
  isLive,
  isNotificationKind,
  isUnread,
  KIND_DETAILS,
  KIND_LABELS,
  kindCounts,
  NOTIFICATION_KINDS,
  sortInbox,
} from '@/lib/notifications/types';
import type { PeopleNames } from '@/lib/sops/names';
import { getPeopleNames } from '@/lib/sops/people';
import { isDate, weekdayOf } from '../schedule-reads';
import type { AgentRead, AgentReader, ReadError } from './types';

export const DEFAULT_NOTIFICATIONS = 20;
export const MAX_NOTIFICATIONS = 100;
/** Live rows fetched before the in-memory filters; the inbox API's own max. */
export const FETCH_CAP = 200;
const MAX_TITLE = 200;
const MAX_DETAIL = 280;
const MAX_QUERY = 80;
const NOT_ON_ROSTER = 'someone not on the roster';

// --- Input ---

export type InboxState = 'all' | 'unread' | 'read';

/** Plain-word names for the kinds, so "mentions" or "schedule" picks one. */
const KIND_ALIASES: Record<string, NotificationKind> = {
  message: 'admin_message',
  messages: 'admin_message',
  admin: 'admin_message',
  reply: 'message_reply',
  replies: 'message_reply',
  mention: 'mention',
  mentions: 'mention',
  sop: 'sop_updated',
  sops: 'sop_updated',
  schedule: 'schedule_change',
  shift: 'schedule_change',
  shifts: 'schedule_change',
  shift_note: 'shift_note_reply',
  shift_notes: 'shift_note_reply',
  'shift note': 'shift_note_reply',
  'shift notes': 'shift_note_reply',
  sub: 'sub_request',
  subs: 'sub_request',
  goal: 'goal_activity',
  goals: 'goal_activity',
  board: 'goal_activity',
  boards: 'goal_activity',
  suggestion: 'agent_suggestion',
  suggestions: 'agent_suggestion',
  inventory: 'inventory_low',
  low_stock: 'inventory_low',
  'low stock': 'inventory_low',
  routine: 'agent_routine',
  routines: 'agent_routine',
  alert: 'agent_alert',
  alerts: 'agent_alert',
  push: 'agent_alert',
  'agent alert': 'agent_alert',
  'agent alerts': 'agent_alert',
  lost_found: 'lost_found_claim',
  'lost found': 'lost_found_claim',
  claim: 'lost_found_claim',
  claims: 'lost_found_claim',
  reminder: 'task_reminder',
  reminders: 'task_reminder',
  'task reminder': 'task_reminder',
  'task reminders': 'task_reminder',
};

/** One kind name from the model: the stored key, its chip label, or a plain word. */
export function parseKind(value: unknown): NotificationKind | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase().slice(0, 40);
  if (isNotificationKind(raw)) return raw;
  const byLabel = NOTIFICATION_KINDS.find((k) => KIND_LABELS[k].toLowerCase() === raw);
  return byLabel ?? KIND_ALIASES[raw] ?? KIND_ALIASES[raw.replace(/-/g, '_')] ?? null;
}

export interface NotificationsQuery {
  state: InboxState;
  /** Empty = every kind. */
  kinds: NotificationKind[];
  from: string | null;
  to: string | null;
  query: string;
  limit: number;
}

export function parseNotificationsInput(input: Record<string, unknown>): NotificationsQuery {
  const rawState = typeof input.state === 'string' ? input.state.trim().toLowerCase() : '';
  const state: InboxState =
    rawState === 'unread' || rawState === 'new' || input.unread === true
      ? 'unread'
      : rawState === 'read' || rawState === 'seen'
        ? 'read'
        : 'all';
  const rawKinds = Array.isArray(input.kind) ? input.kind.slice(0, 20) : [input.kind];
  const kinds = [
    ...new Set(rawKinds.map(parseKind).filter((k): k is NotificationKind => k !== null)),
  ];
  let from = isDate(input.from) ? input.from : null;
  let to = isDate(input.to) ? input.to : null;
  if (from && to && from > to) [from, to] = [to, from];
  const rawLimit = typeof input.limit === 'string' ? Number.parseInt(input.limit, 10) : input.limit;
  const limit =
    typeof rawLimit === 'number' && Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_NOTIFICATIONS)
      : DEFAULT_NOTIFICATIONS;
  return {
    state,
    kinds,
    from,
    to,
    query: typeof input.query === 'string' ? input.query.trim().slice(0, MAX_QUERY) : '',
    limit,
  };
}

// --- Shaping ---

export type InboxRow = Pick<
  StaffNotificationRow,
  | 'id'
  | 'kind'
  | 'title'
  | 'body'
  | 'href'
  | 'actor_email'
  | 'read_at'
  | 'dismissed_at'
  | 'expires_at'
  | 'created_at'
>;

function cap(text: string | null | undefined, max: number): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** A dashboard-relative link only; anything else is dropped. */
function relativeHref(href: string | null): string | null {
  return href?.startsWith('/') && !href.startsWith('//') ? href : null;
}

function stamp(iso: string): { date: string; weekday: string; time: string } {
  const { date, minutes } = utcToEastern(iso);
  const h = Math.floor(minutes / 60);
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return {
    date,
    weekday: weekdayOf(date),
    time: `${hour12}:${String(minutes % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`,
  };
}

/**
 * The rows a query keeps, in inbox order (unread first, newest first). Rows
 * must already be the asker's; this narrows by live, state, kind, the Eastern
 * date window and the words in the title or detail.
 */
export function filterNotifications<T extends InboxRow>(
  rows: T[],
  q: NotificationsQuery,
  nowIso: string
): T[] {
  const kinds = new Set(q.kinds);
  const fromIso = q.from ? new Date(easternToUtc(q.from, '00:00')).toISOString() : null;
  const toIso = q.to ? new Date(easternToUtc(addDays(q.to, 1), '00:00')).toISOString() : null;
  const words = q.query.toLowerCase().split(/\s+/).filter(Boolean);
  const kept = rows.filter((n) => {
    if (!isLive(n, nowIso)) return false;
    const unread = isUnread(n, nowIso);
    if (q.state === 'unread' && !unread) return false;
    if (q.state === 'read' && unread) return false;
    if (kinds.size > 0 && !kinds.has(n.kind)) return false;
    if (fromIso && n.created_at < fromIso) return false;
    if (toIso && n.created_at >= toIso) return false;
    if (words.length > 0) {
      const hay = `${n.title} ${n.body ?? ''} ${KIND_LABELS[n.kind] ?? ''}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  return sortInbox(kept, nowIso);
}

export function notificationView(n: InboxRow, people: PeopleNames, nowIso: string) {
  const at = stamp(n.created_at);
  const actor = n.actor_email ? normalizeEmail(n.actor_email) : '';
  return {
    id: n.id,
    kind: n.kind,
    label: KIND_LABELS[n.kind] ?? n.kind,
    title: cap(n.title, MAX_TITLE),
    ...(n.body?.trim() ? { detail: cap(n.body, MAX_DETAIL) } : {}),
    unread: isUnread(n, nowIso),
    // Who caused it; null for system events (the Momence sync, the agent).
    from: actor ? (people[actor] ?? NOT_ON_ROSTER) : null,
    date: at.date,
    weekday: at.weekday,
    time: at.time,
    url: relativeHref(n.href),
  };
}

/** The whole answer from the asker's live rows, without a database. */
export function shapeInbox(
  rows: InboxRow[],
  q: NotificationsQuery,
  people: PeopleNames,
  opts: { nowIso: string; today: string; fetchCapped: boolean }
) {
  const live = rows.filter((n) => isLive(n, opts.nowIso));
  const kept = filterNotifications(live, q, opts.nowIso);
  const shown = kept.slice(0, q.limit);
  const pageFilter =
    q.kinds.length > 0 || q.state === 'unread'
      ? inboxFilterSearch({
          kinds: NOTIFICATION_KINDS.filter((kind) => q.kinds.includes(kind)),
          unreadOnly: q.state === 'unread',
        })
      : '';
  return {
    today: opts.today,
    url: `${NOTIFICATIONS_HREF}${pageFilter}`,
    unreadCount: live.filter((n) => isUnread(n, opts.nowIso)).length,
    totalLive: live.length,
    byKind: kindCounts(live, opts.nowIso).map((c) => ({
      kind: c.kind,
      label: KIND_DETAILS[c.kind]?.label ?? c.kind,
      total: c.total,
      unread: c.unread,
    })),
    filters: {
      state: q.state,
      ...(q.kinds.length > 0 ? { kinds: q.kinds } : {}),
      ...(q.from ? { from: q.from } : {}),
      ...(q.to ? { to: q.to } : {}),
      ...(q.query ? { query: q.query } : {}),
    },
    count: shown.length,
    matched: kept.length,
    truncated: kept.length > shown.length || opts.fetchCapped,
    notifications: shown.map((n) => notificationView(n, people, opts.nowIso)),
  };
}

// --- Read ---

const INBOX_COLUMNS =
  'id, kind, title, body, href, actor_email, read_at, dismissed_at, expires_at, created_at';

export async function readMyNotifications(
  db: SupabaseClient,
  reader: AgentReader,
  input: Record<string, unknown>,
  now: Date = new Date()
): Promise<Record<string, unknown> | ReadError> {
  const email = normalizeEmail(reader.email);
  if (!email)
    return { error: 'Your session has no email, so there is no inbox to read.', status: 400 };
  const q = parseNotificationsInput(input ?? {});
  const nowIso = now.toISOString();

  // The asker's live rows only — the same scope as the inbox API's listInbox.
  const { data, error } = await db
    .from('staff_notifications')
    .select(INBOX_COLUMNS)
    .eq('recipient_email', email)
    .is('dismissed_at', null)
    .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
    .order('created_at', { ascending: false })
    .limit(FETCH_CAP);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as InboxRow[];

  const people = await getPeopleNames(rows.map((n) => n.actor_email ?? ''));
  return shapeInbox(rows, q, people, {
    nowIso,
    today: todayEastern(),
    fetchCapped: rows.length >= FETCH_CAP,
  });
}

export const myNotificationsRead: AgentRead = {
  // Every dashboard user has an inbox (a staff page, like the bell).
  canRead: (access) => canViewPage(access, NOTIFICATIONS_HREF),
  noAccess: 'You do not have a dashboard inbox.',
  read: (db, reader, input) => readMyNotifications(db, reader, input),
};
