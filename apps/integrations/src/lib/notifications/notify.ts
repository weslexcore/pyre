// Writing to people's inboxes. Server-only (imports getDb through the client
// type); the pure rules live in ./types and ./recipients.
//
// Every writer here is best-effort by design, the same contract as
// logScheduleChange: a notification that fails to save must never fail the
// event it describes (the assignment was made, the SOP was saved), so errors
// are warned and swallowed and callers never await a result they'd act on.

import type { SupabaseClient } from '@supabase/supabase-js';
import { waitUntil } from '@vercel/functions';
import type { NotificationKind, StaffNotificationRow } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { type PushOutcome, pushNotifications } from './push';
import { type PushPayload, payloadFor } from './push-shared';
import {
  isMutableKind,
  type NotificationPrefs,
  normalizeMutedKinds,
  normalizePushMutedKinds,
} from './types';

/** Sanity bound far above the roster size. */
const MAX_RECIPIENTS = 500;

export interface NotificationInput {
  kind: NotificationKind;
  title: string;
  body?: string;
  /** Per-recipient link, or one link for everyone; null = no link. */
  href?: string | null | ((recipient: string) => string | null);
  /** What produced it — lets a newer event replace the stale unread row. */
  source: { type: string; id: string };
  /** Who caused it; never a recipient of their own event. */
  actorEmail?: string | null;
  expiresAt?: string | null;
  /**
   * Replace these recipients' unread rows for the same kind + source before
   * inserting, so editing one shift three times leaves one notice, not three.
   */
  supersede?: boolean;
  /**
   * Throw when the rows could not be written, instead of reporting none, for
   * a caller that tries again (lib/boards/reminders).
   */
  strict?: boolean;
}

function normalizeRecipients(recipients: Iterable<string>, actor: string | null): string[] {
  const out = new Set<string>();
  for (const raw of recipients) {
    const email = (raw ?? '').trim().toLowerCase();
    if (!email || email === actor) continue;
    out.add(email);
    if (out.size >= MAX_RECIPIENTS) break;
  }
  return [...out];
}

/**
 * Which of `emails` have switched `kind` off in their preferences. Fails
 * open: if the preferences can't be read, everyone hears about the event.
 */
async function mutedRecipients(
  db: SupabaseClient,
  emails: string[],
  kind: NotificationKind
): Promise<Set<string>> {
  if (!isMutableKind(kind)) return new Set();
  try {
    const { data, error } = await db
      .from('staff_notification_prefs')
      .select('user_email')
      .in('user_email', emails)
      .contains('muted_kinds', [kind]);
    if (error) {
      console.warn('[notifications] preferences read failed:', error.message);
      return new Set();
    }
    return new Set((data ?? []).map((row: { user_email: string }) => row.user_email));
  } catch (error) {
    console.warn('[notifications] preferences read failed:', error);
    return new Set();
  }
}

/** The rows written, one per recipient; [] when nothing was (or storage failed). */
type WrittenRow = Pick<
  StaffNotificationRow,
  'recipient_email' | 'kind' | 'title' | 'body' | 'href' | 'source_type' | 'source_id'
>;

/** Each written row's push payload, keyed by its recipient. */
function payloadsOf(rows: WrittenRow[]): Map<string, PushPayload> {
  return new Map(rows.map((row) => [row.recipient_email, payloadFor(row)]));
}

/**
 * One row per recipient, minus anyone who switched this kind off, and a push
 * to the devices of those who want this kind pushed (./push). The push runs
 * after the response, in the background (waitUntil), so a slow push service
 * never holds up the event. Returns how many rows were written (0 when
 * nothing needed writing, or when storage failed).
 */
export async function createNotifications(
  db: SupabaseClient,
  recipients: Iterable<string>,
  input: NotificationInput
): Promise<number> {
  const rows = await writeNotifications(db, recipients, input);
  if (rows.length > 0) {
    waitUntil(
      pushNotifications(db, input.kind, payloadsOf(rows)).catch((error) =>
        console.warn('[notifications] push failed:', error)
      )
    );
  }
  return rows.length;
}

/**
 * createNotifications, but waiting for the push and reporting how it went —
 * for a caller that tells someone the outcome (Pyre Agent's push tool).
 */
export async function createNotificationsAndPush(
  db: SupabaseClient,
  recipients: Iterable<string>,
  input: NotificationInput
): Promise<{ written: string[]; push: PushOutcome }> {
  const rows = await writeNotifications(db, recipients, input);
  const push = await pushNotifications(db, input.kind, payloadsOf(rows));
  return { written: rows.map((row) => row.recipient_email), push };
}

async function writeNotifications(
  db: SupabaseClient,
  recipients: Iterable<string>,
  input: NotificationInput
): Promise<WrittenRow[]> {
  const actor = normalizeEmail(input.actorEmail) || null;
  const wanted = normalizeRecipients(recipients, actor);
  if (wanted.length === 0) return [];

  try {
    const muted = await mutedRecipients(db, wanted, input.kind);
    const emails = wanted.filter((email) => !muted.has(email));
    if (emails.length === 0) return [];

    if (input.supersede) {
      const { error } = await db
        .from('staff_notifications')
        .delete()
        .in('recipient_email', emails)
        .eq('kind', input.kind)
        .eq('source_type', input.source.type)
        .eq('source_id', input.source.id)
        .is('read_at', null)
        .is('dismissed_at', null);
      if (error) console.warn('[notifications] supersede failed:', error.message);
    }

    const rows = emails.map((recipient_email) => ({
      recipient_email,
      kind: input.kind,
      title: input.title.slice(0, 200),
      body: (input.body ?? '').slice(0, 1000),
      href: typeof input.href === 'function' ? input.href(recipient_email) : (input.href ?? null),
      source_type: input.source.type,
      source_id: input.source.id,
      actor_email: actor,
      expires_at: input.expiresAt ?? null,
    }));
    const { error } = await db.from('staff_notifications').insert(rows);
    if (error) {
      if (input.strict) throw new Error(`Notification insert failed: ${error.message}`);
      console.warn('[notifications] insert failed:', error.message);
      return [];
    }
    return rows;
  } catch (error) {
    if (input.strict) throw error;
    console.warn('[notifications] write failed:', error);
    return [];
  }
}

/** How many unread rows `email` has right now; 0 on any failure. */
export async function countUnread(db: SupabaseClient, email: string): Promise<number> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return 0;
  try {
    const { count, error } = await db
      .from('staff_notifications')
      .select('id', { count: 'exact', head: true })
      .eq('recipient_email', normalized)
      .is('read_at', null)
      .is('dismissed_at', null)
      .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
    if (error) {
      console.warn('[notifications] unread count failed:', error.message);
      return 0;
    }
    return count ?? 0;
  } catch (error) {
    console.warn('[notifications] unread count failed:', error);
    return 0;
  }
}

/** The live rows in `email`'s inbox, newest first. */
export async function listInbox(
  db: SupabaseClient,
  email: string,
  limit: number
): Promise<{ rows: StaffNotificationRow[]; error: string | null }> {
  const { data, error } = await db
    .from('staff_notifications')
    .select('*')
    .eq('recipient_email', email)
    .is('dismissed_at', null)
    .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) return { rows: [], error: error.message };
  return { rows: (data ?? []) as StaffNotificationRow[], error: null };
}

/** Mark rows read for `email` — the given ids, or every live row. */
export async function markRead(
  db: SupabaseClient,
  email: string,
  ids: string[] | 'all'
): Promise<string | null> {
  const now = new Date().toISOString();
  let query = db
    .from('staff_notifications')
    .update({ read_at: now })
    .eq('recipient_email', email)
    .is('read_at', null)
    .is('dismissed_at', null);
  if (ids !== 'all') query = query.in('id', ids);
  const { error } = await query;
  return error ? error.message : null;
}

/** Put read rows back in `email`'s unread count (live rows only). */
export async function markUnread(
  db: SupabaseClient,
  email: string,
  ids: string[]
): Promise<string | null> {
  const { error } = await db
    .from('staff_notifications')
    .update({ read_at: null })
    .eq('recipient_email', email)
    .in('id', ids)
    .is('dismissed_at', null);
  return error ? error.message : null;
}

/** Clear rows from `email`'s inbox; dismissing implies reading. */
export async function dismiss(
  db: SupabaseClient,
  email: string,
  ids: string[]
): Promise<string | null> {
  const now = new Date().toISOString();
  const { error: readError } = await db
    .from('staff_notifications')
    .update({ read_at: now })
    .eq('recipient_email', email)
    .in('id', ids)
    .is('read_at', null);
  if (readError) return readError.message;
  const { error } = await db
    .from('staff_notifications')
    .update({ dismissed_at: now })
    .eq('recipient_email', email)
    .in('id', ids)
    .is('dismissed_at', null);
  return error ? error.message : null;
}

/**
 * Opening the thing a notification points at reads it: every unread row of
 * `email`'s about this source. Best-effort.
 */
export async function markSourceRead(
  db: SupabaseClient,
  email: string,
  sourceType: string,
  sourceId: string
): Promise<void> {
  try {
    const { error } = await db
      .from('staff_notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('recipient_email', email)
      .eq('source_type', sourceType)
      .eq('source_id', sourceId)
      .is('read_at', null);
    if (error) console.warn('[notifications] source read failed:', error.message);
  } catch (error) {
    console.warn('[notifications] source read failed:', error);
  }
}

/** Every row about a source, for when the source itself is deleted. */
export async function deleteBySource(
  db: SupabaseClient,
  sourceType: string,
  sourceId: string
): Promise<void> {
  try {
    const { error } = await db
      .from('staff_notifications')
      .delete()
      .eq('source_type', sourceType)
      .eq('source_id', sourceId);
    if (error) console.warn('[notifications] source delete failed:', error.message);
  } catch (error) {
    console.warn('[notifications] source delete failed:', error);
  }
}

/** Every row about any of several sources — a board's cards when it goes. */
export async function deleteBySourceIds(
  db: SupabaseClient,
  sourceType: string,
  sourceIds: string[]
): Promise<void> {
  for (let i = 0; i < sourceIds.length; i += 500) {
    const chunk = sourceIds.slice(i, i + 500);
    try {
      const { error } = await db
        .from('staff_notifications')
        .delete()
        .eq('source_type', sourceType)
        .in('source_id', chunk);
      if (error) console.warn('[notifications] source delete failed:', error.message);
    } catch (error) {
      console.warn('[notifications] source delete failed:', error);
    }
  }
}

const DISMISSED_TTL_MS = 60 * 24 * 60 * 60 * 1000;
const EXPIRED_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Best-effort cleanup of `email`'s dead rows — dismissed two months ago,
 * expired a month ago — so the table stays the size of what people can
 * still see. Runs on every inbox load; errors are logged and swallowed.
 */
export async function sweepInbox(db: SupabaseClient, email: string): Promise<void> {
  try {
    const now = Date.now();
    const dismissedBefore = new Date(now - DISMISSED_TTL_MS).toISOString();
    const expiredBefore = new Date(now - EXPIRED_TTL_MS).toISOString();
    const { error: a } = await db
      .from('staff_notifications')
      .delete()
      .eq('recipient_email', email)
      .lt('dismissed_at', dismissedBefore);
    if (a) console.warn('[notifications] sweep (dismissed) failed:', a.message);
    const { error: b } = await db
      .from('staff_notifications')
      .delete()
      .eq('recipient_email', email)
      .lt('expires_at', expiredBefore);
    if (b) console.warn('[notifications] sweep (expired) failed:', b.message);
  } catch (error) {
    console.warn('[notifications] sweep failed:', error);
  }
}

/**
 * Mark every recipient's unread rows about a source read — for when the thing
 * they announce has been dealt with by somebody (a suggestion an admin
 * decided), so the rest of the team's bells stop pointing at it. Best-effort.
 */
export async function resolveSourceForAll(
  db: SupabaseClient,
  sourceType: string,
  sourceId: string
): Promise<void> {
  try {
    const { error } = await db
      .from('staff_notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('source_type', sourceType)
      .eq('source_id', sourceId)
      .is('read_at', null);
    if (error) console.warn('[notifications] source resolve failed:', error.message);
  } catch (error) {
    console.warn('[notifications] source resolve failed:', error);
  }
}

/** The kinds `email` has switched off, for the inbox and for push. */
export async function getNotificationPrefs(
  db: SupabaseClient,
  email: string
): Promise<{
  prefs: { muted: NotificationKind[]; pushMuted: NotificationKind[] };
  error: string | null;
}> {
  const { data, error } = await db
    .from('staff_notification_prefs')
    .select('muted_kinds, push_muted_kinds')
    .eq('user_email', email)
    .maybeSingle();
  if (error) return { prefs: { muted: [], pushMuted: [] }, error: error.message };
  return {
    prefs: {
      muted: normalizeMutedKinds(data?.muted_kinds),
      pushMuted: normalizePushMutedKinds(data?.push_muted_kinds),
    },
    error: null,
  };
}

/**
 * Replace either or both of `email`'s lists (already validated); a list left
 * out keeps what is stored.
 */
export async function setNotificationPrefs(
  db: SupabaseClient,
  email: string,
  next: Partial<NotificationPrefs>
): Promise<string | null> {
  const row: Record<string, unknown> = { user_email: email };
  if (next.muted) row.muted_kinds = [...next.muted];
  if (next.pushMuted) row.push_muted_kinds = [...next.pushMuted];
  const { error } = await db
    .from('staff_notification_prefs')
    .upsert(row, { onConflict: 'user_email' });
  return error ? error.message : null;
}
