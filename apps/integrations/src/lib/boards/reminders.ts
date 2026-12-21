// Sending cards' reminders. Server-only; the pure rules are ./reminder.
//
// A reminder goes off at its card's remind_at, once:
//
//   * scheduleReminder — called by the routes after a save that set one. With
//     QStash it publishes a message that QStash holds until remind_at
//     (notBefore) and then posts to /api/boards/reminders/run, so "in an
//     hour" means an hour, not "at the next hourly tick". Without QStash
//     (local dev) a reminder already due goes out in the background now and a
//     later one is left to the sweep.
//   * deliverDueReminders — the hourly cron job board-reminders: everything
//     due that a message missed (QStash down at save time, a failed publish,
//     a deploy with no QSTASH_TOKEN).
//
// Both end in deliverReminder, which claims the card first — reminded_at is
// set only while it is null and the time has come — so a QStash retry, a
// second message for the same time, and the sweep can all race and the
// reminder still goes out once. A message for a time the card no longer
// holds (the reminder was moved or cleared) claims nothing and does nothing;
// the save that moved it published its own.
//
// What goes out, to each of remind_emails who is still on the roster and can
// still open the card's board (lib/notifications/goals has the same rule):
//
//   * 'notification' — a task_reminder row in their inbox and a push to their
//     devices (createNotifications), linking the card;
//   * 'email'        — the task-reminder email (sendTemplate, send_key per
//     card, time and person, so a resend after a crash is a no-op).
//
// A card that is finished by the time its reminder comes due is settled
// without sending: the work it was about is done.

import type { SupabaseClient } from '@supabase/supabase-js';
import { waitUntil } from '@vercel/functions';
import { listStaff } from '@/lib/auth/access';
import { canViewBoard } from '@/lib/boards/access';
import type { CronJobContext } from '@/lib/cron/jobs';
import type { BoardCardRow, BoardRow } from '@/lib/db';
import { getDb } from '@/lib/db';
import { sendToEach } from '@/lib/email/send-each';
import { createNotifications } from '@/lib/notifications/notify';
import {
  accessOf,
  dashboardRecipients,
  nameFor,
  type RosterRow,
} from '@/lib/notifications/recipients';
import { daysFromNow, excerpt } from '@/lib/notifications/types';
import { appOrigin } from '@/lib/origins';
import { workerQueue } from '@/lib/qstash';
import { cardHref } from '@/lib/suggestions/types';
import { formatReminderAt, hasPendingReminder } from './reminder';
import { formatYmd } from './validate';

export const REMINDER_RETRIES = 3;
/** How many due reminders one sweep sends before leaving the rest to the next. */
const SWEEP_LIMIT = 200;
/** A reminder is about now; it leaves the inbox after two weeks. */
const INBOX_DAYS = 14;
const SOURCE_TYPE = 'board_card';

export function reminderRunUrl(): string {
  return `${appOrigin()}/api/boards/reminders/run`;
}

export interface ReminderJob {
  cardId: string;
  /** The remind_at this message was published for. */
  at: string;
}

export type ScheduleOutcome =
  | { via: 'qstash'; messageId: string }
  | { via: 'inline' }
  | { via: 'sweep' }
  | { via: 'none' };

/**
 * Make sure the card's reminder goes off on time. Never throws: a reminder
 * that could not be queued is still picked up by the hourly sweep.
 */
export async function scheduleReminder(
  card: Pick<BoardCardRow, 'id' | 'remind_at' | 'reminded_at'>,
  now: Date = new Date()
): Promise<ScheduleOutcome> {
  if (!hasPendingReminder(card)) return { via: 'none' };
  const at = card.remind_at;
  const atMs = Date.parse(at);
  try {
    const queue = await workerQueue();
    if (queue) {
      const job: ReminderJob = { cardId: card.id, at };
      const { messageId } = await queue.client.publishJSON({
        url: reminderRunUrl(),
        body: job,
        retries: REMINDER_RETRIES,
        // QStash holds it until then; a time already passed goes now.
        ...(atMs > now.getTime() ? { notBefore: Math.ceil(atMs / 1000) } : {}),
        // Saving the same time twice publishes one message.
        deduplicationId: `card-reminder-${card.id}-${atMs}`,
        headers: queue.headers,
      });
      return { via: 'qstash', messageId };
    }
  } catch (error) {
    console.error('[reminders] QStash publish failed; the sweep will send it:', error);
    return { via: 'sweep' };
  }

  // No QStash (local dev): send one that is already due now, in the
  // background; anything later waits for the sweep.
  if (atMs > now.getTime()) return { via: 'sweep' };
  const db = getDb();
  if (!db) return { via: 'none' };
  waitUntil(
    deliverReminder(db, card.id, { now }).catch((error) =>
      console.error('[reminders] inline delivery failed:', error)
    )
  );
  return { via: 'inline' };
}

export type DeliverOutcome =
  | { state: 'sent'; notified: number; emailed: number }
  | { state: 'settled'; reason: 'finished' | 'no-board' | 'nobody' }
  | { state: 'skipped'; reason: 'not-due' | 'not-found' | 'claimed' };

/**
 * Claim the card's reminder and send it, when it is due. `expectedAt`, from a
 * QStash message, must still be the card's remind_at: a message for a time
 * the reminder was moved away from does nothing.
 */
export async function deliverReminder(
  db: SupabaseClient,
  cardId: string,
  opts: { now?: Date; expectedAt?: string; dryRun?: boolean; roster?: RosterRow[] } = {}
): Promise<DeliverOutcome> {
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();

  if (opts.dryRun) {
    const { data } = await db
      .from('board_cards')
      .select('id, remind_at, reminded_at')
      .eq('id', cardId)
      .maybeSingle();
    const row = data as Pick<BoardCardRow, 'id' | 'remind_at' | 'reminded_at'> | null;
    if (!row) return { state: 'skipped', reason: 'not-found' };
    if (!hasPendingReminder(row)) return { state: 'skipped', reason: 'claimed' };
    if (Date.parse(row.remind_at) > now.getTime()) return { state: 'skipped', reason: 'not-due' };
    return { state: 'sent', notified: 0, emailed: 0 };
  }

  // The claim: only a reminder still waiting, whose time has come (and, for
  // a message, whose time is still the one it was published for).
  let claim = db
    .from('board_cards')
    .update({ reminded_at: nowIso })
    .eq('id', cardId)
    .is('reminded_at', null)
    .not('remind_at', 'is', null)
    .lte('remind_at', nowIso);
  if (opts.expectedAt) claim = claim.eq('remind_at', opts.expectedAt);
  const { data, error } = await claim.select('*').maybeSingle();
  if (error) throw new Error(`Reminder claim failed: ${error.message}`);
  const card = data as BoardCardRow | null;
  if (!card) {
    const { data: exists } = await db
      .from('board_cards')
      .select('id, remind_at, reminded_at')
      .eq('id', cardId)
      .maybeSingle();
    const row = exists as Pick<BoardCardRow, 'remind_at' | 'reminded_at'> | null;
    if (!row) return { state: 'skipped', reason: 'not-found' };
    if (hasPendingReminder(row) && Date.parse(row.remind_at) > now.getTime()) {
      return { state: 'skipped', reason: 'not-due' };
    }
    return { state: 'skipped', reason: 'claimed' };
  }

  if (card.completed_at !== null) return { state: 'settled', reason: 'finished' };

  const { data: boardRow } = await db
    .from('boards')
    .select('*')
    .eq('id', card.board_id)
    .maybeSingle();
  const board = boardRow as BoardRow | null;
  if (!board) return { state: 'settled', reason: 'no-board' };

  const roster = opts.roster ?? (await listStaff()) ?? [];
  const recipients = reminderRecipients(roster, card, board.slug);
  if (recipients.length === 0) {
    console.warn(`[reminders] card ${card.id}: nobody left to remind`);
    return { state: 'settled', reason: 'nobody' };
  }

  const href = cardHref(board.slug, card.id);
  const setBy = card.remind_set_by;
  const notes = excerpt(card.notes_md, 160);
  const due = card.due_date ? `Due ${formatYmd(card.due_date)}` : '';

  let notified = 0;
  if (card.remind_channels.includes('notification')) {
    notified = await createNotifications(db, recipients, {
      kind: 'task_reminder',
      title: `Reminder: ${card.title}`,
      body: [board.name, due, notes].filter(Boolean).join(' · '),
      href,
      source: { type: SOURCE_TYPE, id: card.id },
      // The one who set it is usually the one reminded: no actor, or they
      // would be left out of their own reminder.
      actorEmail: null,
      expiresAt: daysFromNow(INBOX_DAYS, now.getTime()),
      supersede: true,
    });
  }

  let emailed = 0;
  if (card.remind_channels.includes('email')) {
    const origin = appOrigin();
    const whenLabel = formatReminderAt(card.remind_at ?? nowIso);
    const results = await sendToEach(
      recipients,
      (to) => ({
        template: 'task-reminder',
        props: {
          title: card.title,
          boardName: board.name,
          whenLabel,
          ...(setBy && setBy !== to ? { setByName: nameFor(roster, setBy) } : {}),
          ...(card.due_date ? { dueLabel: formatYmd(card.due_date) } : {}),
          ...(notes ? { notesExcerpt: notes } : {}),
          cardUrl: `${origin}${href}`,
        },
        kind: 'transactional',
        sendKey: `task-reminder:${card.id}:${Date.parse(card.remind_at ?? nowIso)}:${to}`,
      }),
      'reminders'
    );
    emailed = results.filter((result) => result.status === 'sent').length;
  }

  return { state: 'sent', notified, emailed };
}

/**
 * Who a card's reminder reaches: each of remind_emails still active on the
 * roster with dashboard access and the card's board. Pure.
 */
export function reminderRecipients(
  roster: RosterRow[],
  card: Pick<BoardCardRow, 'remind_emails'>,
  boardSlug: string
): string[] {
  const reachable = new Map(
    dashboardRecipients(roster)
      .filter((row) => row.active && canViewBoard(accessOf(row), boardSlug))
      .map((row) => [(row.email ?? '').trim().toLowerCase(), row])
  );
  return card.remind_emails
    .map((email) => email.trim().toLowerCase())
    .filter((email, index, all) => reachable.has(email) && all.indexOf(email) === index);
}

/** The cron backstop: every reminder that is due and has not gone off. */
export async function deliverDueReminders(ctx: CronJobContext): Promise<Record<string, unknown>> {
  const db = getDb();
  if (!db) return { skipped: 'no-db' };
  const now = new Date();
  const { data, error } = await db
    .from('board_cards')
    .select('id')
    .not('remind_at', 'is', null)
    .is('reminded_at', null)
    .lte('remind_at', now.toISOString())
    .order('remind_at', { ascending: true })
    .limit(SWEEP_LIMIT);
  if (error) throw new Error(`Reminder sweep failed: ${error.message}`);
  const ids = ((data ?? []) as { id: string }[]).map((row) => row.id);
  if (ids.length === 0) return { due: 0 };

  const roster = (await listStaff()) ?? [];
  const tally: Record<string, number> = {};
  let failed = 0;
  for (const id of ids) {
    if (ctx.timeRemainingMs() < 5_000) break;
    try {
      const outcome = await deliverReminder(db, id, { now, dryRun: ctx.dryRun, roster });
      const key = outcome.state === 'sent' ? 'sent' : `${outcome.state}:${outcome.reason}`;
      tally[key] = (tally[key] ?? 0) + 1;
    } catch (error) {
      failed++;
      console.error(`[reminders] card ${id} failed:`, error);
    }
  }
  return { due: ids.length, ...tally, failed, dryRun: ctx.dryRun };
}
