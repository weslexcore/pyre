// The inbox's pure rules, shared by the bell, the /admin/notifications
// island, and the routes (client-bundle-safe: no db/env imports).
//
// A row is live until it is dismissed or expires; live and unopened is
// unread, which is what the bell counts. Dismissing is the reader's choice;
// expiry is the event's — a shift change stops mattering the day after the
// shift, an SOP edit a couple of weeks on.

import { addDays, weekStartOf } from '@pyre/schedule-core';
import type { NotificationKind, StaffNotificationRow } from '@/lib/db';

export const NOTIFICATION_KINDS: readonly NotificationKind[] = [
  'admin_message',
  'message_reply',
  'mention',
  'sop_updated',
  'schedule_change',
  'shift_note_reply',
  'sub_request',
  'goal_activity',
  'agent_suggestion',
  'inventory_low',
  'lost_found_claim',
  'agent_routine',
  'agent_alert',
  'task_reminder',
];

export function isNotificationKind(value: unknown): value is NotificationKind {
  return typeof value === 'string' && (NOTIFICATION_KINDS as readonly string[]).includes(value);
}

/** Chip text per kind. */
export const KIND_LABELS: Record<NotificationKind, string> = {
  admin_message: 'Message',
  message_reply: 'Reply',
  mention: 'Mention',
  sop_updated: 'SOP',
  schedule_change: 'Schedule',
  shift_note_reply: 'Shift note',
  sub_request: 'Sub',
  goal_activity: 'Goals',
  agent_suggestion: 'Suggestion',
  inventory_low: 'Low stock',
  agent_routine: 'Pyre Agent',
  lost_found_claim: 'Lost & found',
  agent_alert: 'Alert',
  task_reminder: 'Reminder',
};

/**
 * What each kind covers, in the words the preferences panel uses. `required`
 * kinds can't be switched off (admin messages are how the admins reach the
 * team, and a mention is how a teammate reaches you in particular);
 * `adminOnly` kinds only ever reach admins, so nobody else is offered a
 * switch for them.
 */
export const KIND_DETAILS: Record<
  NotificationKind,
  { label: string; description: string; required?: boolean; adminOnly?: boolean }
> = {
  admin_message: {
    label: 'Admin messages',
    description: 'New messages from the admins addressed to you.',
    required: true,
  },
  message_reply: {
    label: 'Message replies',
    description: 'Replies in message threads you can see.',
  },
  mention: {
    label: 'Mentions',
    description:
      'Someone named you with @ in a message, a reply, a comment, a shift note, or an incident note.',
    required: true,
  },
  sop_updated: {
    label: 'SOP updates',
    description: 'Edits to SOPs you can read.',
  },
  schedule_change: {
    label: 'Schedule changes',
    description: 'Changes to your shifts this week, and hours-change requests and decisions.',
  },
  shift_note_reply: {
    label: 'Shift notes',
    description: 'Replies on shift notes and status changes to notes you wrote.',
  },
  sub_request: {
    label: 'Sub requests',
    description: 'Requests to cover a shift, and what happened to yours.',
  },
  goal_activity: {
    label: 'Goals & boards',
    description: 'Cards assigned to you, comments on them, and goal updates.',
  },
  agent_suggestion: {
    label: 'Agent suggestions',
    description: 'New suggestions from the agent waiting for an admin to decide.',
    adminOnly: true,
  },
  inventory_low: {
    label: 'Low stock',
    description: 'Inventory items that have dropped to their re-order level.',
    adminOnly: true,
  },
  lost_found_claim: {
    label: 'Lost & found claims',
    description: 'A guest claimed a lost-and-found item. Sent to the people chosen in Settings.',
  },
  agent_routine: {
    label: 'Pyre Agent routines',
    description: 'A routine you saved for Pyre Agent has run and its answer is ready.',
  },
  agent_alert: {
    label: 'Pyre Agent alerts',
    description:
      'A heads-up Pyre Agent sends you when you ask it to, from a chat, a routine or a task.',
  },
  task_reminder: {
    label: 'Task reminders',
    description:
      'A reminder set on a task came due — one you set yourself, or someone (or Pyre Agent) set for you.',
    // Asked for, at a time somebody chose: muting it would silently break the
    // promise. It can still be kept off push below.
    required: true,
  },
};

/** Whether a person may switch this kind off. */
export function isMutableKind(kind: NotificationKind): boolean {
  return !KIND_DETAILS[kind].required;
}

/** The kinds a person's preferences panel offers, in inbox order. */
export function preferenceKinds(isAdmin: boolean): NotificationKind[] {
  return NOTIFICATION_KINDS.filter((kind) => isAdmin || !KIND_DETAILS[kind].adminOnly);
}

/** One switch on the preferences panel. */
export interface NotificationKindOption {
  kind: NotificationKind;
  label: string;
  description: string;
  /** Always delivered; drawn as a locked switch. */
  required: boolean;
}

export function preferenceOptions(isAdmin: boolean): NotificationKindOption[] {
  return preferenceKinds(isAdmin).map((kind) => ({
    kind,
    label: KIND_DETAILS[kind].label,
    description: KIND_DETAILS[kind].description,
    required: !isMutableKind(kind),
  }));
}

/**
 * A stored or submitted muted list, cleaned: known, switchable kinds only,
 * each once, in inbox order. Unknown values (a kind since retired) drop out.
 */
export function normalizeMutedKinds(value: unknown): NotificationKind[] {
  if (!Array.isArray(value)) return [];
  const wanted = new Set(value.filter(isNotificationKind));
  return NOTIFICATION_KINDS.filter((kind) => wanted.has(kind) && isMutableKind(kind));
}

/**
 * A stored or submitted list of kinds not to push, cleaned: known kinds,
 * each once, in inbox order. Every kind may be kept off push, the always-on
 * ones included: those still land in the inbox.
 */
export function normalizePushMutedKinds(value: unknown): NotificationKind[] {
  if (!Array.isArray(value)) return [];
  const wanted = new Set(value.filter(isNotificationKind));
  return NOTIFICATION_KINDS.filter((kind) => wanted.has(kind));
}

/** One person's two switches per kind, as stored. */
export interface NotificationPrefs {
  /** Kinds kept out of the inbox altogether. */
  muted: readonly NotificationKind[];
  /** Kinds kept in the inbox but not pushed. */
  pushMuted: readonly NotificationKind[];
}

/**
 * Whether a notification of `kind` is pushed to a person's devices: it must
 * reach their inbox (always, for the required kinds) and not be switched off
 * for push.
 */
export function wantsPush(prefs: NotificationPrefs | undefined, kind: NotificationKind): boolean {
  if (!prefs) return true;
  if (isMutableKind(kind) && prefs.muted.includes(kind)) return false;
  return !prefs.pushMuted.includes(kind);
}

/** The inbox's filter: a read state and any number of kinds (none = every kind). */
export interface InboxFilter {
  unreadOnly: boolean;
  /** In inbox order, no repeats. */
  kinds: NotificationKind[];
}

/**
 * The filter in a page URL's query (`?type=<kind>,<kind>&unread=1`), so it
 * survives a reload. Unknown kinds drop out.
 */
export function parseInboxFilter(search: string): InboxFilter {
  const params = new URLSearchParams(search);
  const wanted = new Set((params.get('type') ?? '').split(','));
  return {
    unreadOnly: params.get('unread') === '1',
    kinds: NOTIFICATION_KINDS.filter((kind) => wanted.has(kind)),
  };
}

/** The query string for a filter ('' when it is the default view). */
export function inboxFilterSearch(filter: InboxFilter): string {
  // Kind keys are plain words, so the commas between them can stay readable.
  const parts: string[] = [];
  if (filter.kinds.length > 0) parts.push(`type=${filter.kinds.join(',')}`);
  if (filter.unreadOnly) parts.push('unread=1');
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

/** The rows a filter keeps, in the order given. */
export function filterInbox<T extends NotificationState & Pick<StaffNotificationRow, 'kind'>>(
  rows: T[],
  filter: InboxFilter,
  nowIso?: string
): T[] {
  const now = nowIso ?? new Date().toISOString();
  return rows.filter(
    (n) =>
      (filter.kinds.length === 0 || filter.kinds.includes(n.kind)) &&
      (!filter.unreadOnly || isUnread(n, now))
  );
}

/**
 * Per-kind totals for the filter menu — every kind present in `rows`, in
 * inbox order, with how many rows and how many unread.
 */
export function kindCounts<T extends NotificationState & Pick<StaffNotificationRow, 'kind'>>(
  rows: T[],
  nowIso?: string
): { kind: NotificationKind; total: number; unread: number }[] {
  const now = nowIso ?? new Date().toISOString();
  const counts = new Map<NotificationKind, { total: number; unread: number }>();
  for (const n of rows) {
    const c = counts.get(n.kind) ?? { total: 0, unread: 0 };
    c.total += 1;
    if (isUnread(n, now)) c.unread += 1;
    counts.set(n.kind, c);
  }
  return NOTIFICATION_KINDS.filter((kind) => counts.has(kind)).map((kind) => ({
    kind,
    ...(counts.get(kind) as { total: number; unread: number }),
  }));
}

/** The subset of a row the rules below read. */
export type NotificationState = Pick<
  StaffNotificationRow,
  'read_at' | 'dismissed_at' | 'expires_at' | 'created_at'
>;

/** Still belongs in the inbox: not dismissed, not past its expiry. */
export function isLive(n: NotificationState, nowIso: string = new Date().toISOString()): boolean {
  if (n.dismissed_at) return false;
  return !n.expires_at || n.expires_at > nowIso;
}

/** Live and never opened — what the badge counts. */
export function isUnread(n: NotificationState, nowIso: string = new Date().toISOString()): boolean {
  return isLive(n, nowIso) && !n.read_at;
}

/** Unread rows first, newest first within each group. */
export function sortInbox<T extends NotificationState>(rows: T[], nowIso?: string): T[] {
  const now = nowIso ?? new Date().toISOString();
  return [...rows].sort((a, b) => {
    const ua = isUnread(a, now) ? 0 : 1;
    const ub = isUnread(b, now) ? 0 : 1;
    if (ua !== ub) return ua - ub;
    return b.created_at.localeCompare(a.created_at);
  });
}

/** What swiping an inbox row does: left clears it, right flips its read state. */
export type InboxSwipe = 'dismiss' | 'read' | 'unread';

/**
 * The action a release at this finger delta would commit on a row, or null
 * when that direction isn't offered where the row is drawn.
 */
export function inboxSwipeAction(
  unread: boolean,
  dx: number,
  offered: { dismiss: boolean; toggleRead: boolean }
): InboxSwipe | null {
  if (dx < 0) return offered.dismiss ? 'dismiss' : null;
  if (dx > 0) return offered.toggleRead ? (unread ? 'read' : 'unread') : null;
  return null;
}

/**
 * The first line or so of a markdown body as plain text, for the row under
 * a message notification: headings, emphasis, links, and code marks are
 * stripped rather than rendered, and the result is cut at `max` characters
 * on a word boundary.
 */
export function excerpt(markdown: string, max = 160): string {
  const text = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*[-*+]\s+(\[[ xX!]\]\s+)?/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/** ISO instant `days` days after now. */
export function daysFromNow(days: number, nowMs: number = Date.now()): string {
  return new Date(nowMs + days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * When a notice about a shift stops mattering: two days after the shift's
 * wall-clock date, which lands after the shift has ended in any US zone.
 */
export function shiftNotificationExpiry(shiftDate: string): string {
  return new Date(
    new Date(`${shiftDate}T00:00:00Z`).getTime() + 2 * 24 * 60 * 60 * 1000
  ).toISOString();
}

/**
 * Whether a shift falls in the current Monday–Sunday week (`today` is the ET
 * wall-clock date). Only those shifts' changes reach people's inboxes — later
 * weeks are covered by the Monday "your shifts this week" email, so changes
 * made while they're still being planned stay quiet.
 */
export function inCurrentWeek(shiftDate: string, today: string): boolean {
  const weekStart = weekStartOf(today);
  return shiftDate >= weekStart && shiftDate <= addDays(weekStart, 6);
}

/** The board deep link the rest of the schedule tools use. */
export function scheduleHref(shift: { id: string; shift_date: string }): string {
  return `/admin/schedule?view=week&date=${shift.shift_date}&shift=${shift.id}`;
}

/**
 * Fired on `document` by any island that changes the unread count (the inbox
 * marking rows read, a thread opening), so the header bell updates in the
 * same document without a navigation — the tool-pins convention.
 */
export const NOTIFICATIONS_EVENT = 'pyre:notifications';

export function emitUnreadCount(count: number): void {
  if (typeof document === 'undefined') return;
  document.dispatchEvent(new CustomEvent<number>(NOTIFICATIONS_EVENT, { detail: count }));
}
