// A card's reminder: "remind me in an hour to call Laurent". Pure and
// client-safe — the drawer, the card route and Pyre Agent all read a
// reminder the same way and describe it in the same words.
//
// The reminder lives on the card (board_cards.remind_*). It goes off once, at
// remind_at, to remind_emails, by each of remind_channels: 'notification' is
// the inbox and a push to every device the person turned push on for,
// 'email' is an email. Delivery is lib/boards/reminders.ts (server-only).
//
// The body the card route takes:
//
//   reminder: null                         — no reminder (clears one)
//   reminder: {
//     at: '2026-12-22T09:00'               — a moment on the bathhouse's wall
//         | '2026-12-22T14:00:00Z'           clock, or an instant with a zone
//     in: { amount: 1, unit: 'hour' }      — or this long after the save
//     channels?: ['notification', 'email'] — default ['notification']
//     emails?: ['wes@…']                   — default: whoever is saving it
//   }
//
// `in` is resolved when the save happens, not when it was asked for: a Pyre
// Agent proposal to "remind me in an hour" that is applied ten minutes later
// still reminds an hour after it was applied.

import { easternToUtc, STUDIO_TZ, utcToEastern } from '@pyre/schedule-core';
import type { BoardCardRow, ReminderChannel } from '@/lib/db';
import { isYmd } from '@/lib/goals/validate';
import { BOARD_LIMITS } from './types';

export const REMINDER_CHANNELS: readonly ReminderChannel[] = ['notification', 'email'];
export const DEFAULT_REMINDER_CHANNELS: ReminderChannel[] = ['notification'];

export const REMINDER_UNITS = ['minute', 'hour', 'day', 'week'] as const;
export type ReminderUnit = (typeof REMINDER_UNITS)[number];

const UNIT_MS: Record<ReminderUnit, number> = {
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 7 * 86_400_000,
};

/** The longest a reminder may be set ahead: a year and a bit. */
export const REMINDER_MAX_AHEAD_MS = 400 * 86_400_000;
/**
 * How far in the past a reminder may be set and still be taken (it goes off
 * at once). A slip of a few minutes — a time picked a moment ago — is fine;
 * a time long gone is a mistake worth saying so.
 */
export const REMINDER_PAST_GRACE_MS = 15 * 60_000;

/** The time "tomorrow" means when nobody gave one. */
export const DEFAULT_REMINDER_TIME = '09:00';

/** A reminder as parsed from a request, before the route fills in who set it. */
export interface ReminderSpec {
  /** ISO instant, UTC. */
  remind_at: string;
  remind_channels: ReminderChannel[];
  /** Empty: the route fills in whoever is saving it. */
  remind_emails: string[];
}

export type ReminderParse =
  | { ok: true; value: ReminderSpec | null | undefined }
  | { ok: false; error: string };

export function isReminderChannel(value: unknown): value is ReminderChannel {
  return typeof value === 'string' && (REMINDER_CHANNELS as readonly string[]).includes(value);
}

export function isReminderUnit(value: unknown): value is ReminderUnit {
  return typeof value === 'string' && (REMINDER_UNITS as readonly string[]).includes(value);
}

const WALL_CLOCK_RE = /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?$/;
const ZONED_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * An instant from what a person or the agent wrote: an ISO timestamp with a
 * zone, or a wall-clock 'YYYY-MM-DDTHH:MM' read in the bathhouse's time zone.
 * Null when it is neither.
 */
export function reminderInstant(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  if (ZONED_RE.test(value)) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  const match = WALL_CLOCK_RE.exec(value);
  if (!match || !isYmd(match[1])) return null;
  return easternToUtc(match[1], `${match[2]}:${match[3]}`);
}

/** `amount` units after `now`, or null when the offset is not one we take. */
export function reminderAfter(raw: unknown, now: Date): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const offset = raw as Record<string, unknown>;
  const amount = typeof offset.amount === 'number' ? offset.amount : Number(offset.amount);
  if (!Number.isFinite(amount) || amount <= 0 || !isReminderUnit(offset.unit)) return null;
  return new Date(now.getTime() + amount * UNIT_MS[offset.unit]).toISOString();
}

function emailsOf(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') return null;
    const email = item.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) return null;
    if (!out.includes(email)) out.push(email);
  }
  return out.length > BOARD_LIMITS.assignees ? null : out;
}

/**
 * `body.reminder` → the columns to write. Undefined leaves the card's
 * reminder alone, null clears it.
 */
export function parseReminder(raw: unknown, now: Date = new Date()): ReminderParse {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'reminder must be an object or null' };
  }
  const input = raw as Record<string, unknown>;

  const hasAt = input.at !== undefined && input.at !== null && input.at !== '';
  const hasIn = input.in !== undefined && input.in !== null;
  if (hasAt === hasIn) {
    return {
      ok: false,
      error:
        'reminder needs exactly one of at (a date and time) or in ({ amount, unit: minute, hour, day, or week })',
    };
  }
  const at = hasAt ? reminderInstant(input.at) : reminderAfter(input.in, now);
  if (!at) {
    return {
      ok: false,
      error: hasAt
        ? 'reminder.at must be a date and time: YYYY-MM-DDTHH:MM (Eastern) or an ISO timestamp'
        : 'reminder.in must be { amount: a positive number, unit: minute, hour, day, or week }',
    };
  }
  const ms = Date.parse(at);
  if (ms < now.getTime() - REMINDER_PAST_GRACE_MS) {
    return { ok: false, error: 'That reminder time has already passed; pick a later one' };
  }
  if (ms > now.getTime() + REMINDER_MAX_AHEAD_MS) {
    return { ok: false, error: 'A reminder can be set at most a year ahead' };
  }

  let channels = DEFAULT_REMINDER_CHANNELS;
  if (input.channels !== undefined && input.channels !== null) {
    if (!Array.isArray(input.channels) || !input.channels.every(isReminderChannel)) {
      return { ok: false, error: 'reminder.channels must list notification and/or email' };
    }
    channels = REMINDER_CHANNELS.filter((channel) =>
      (input.channels as ReminderChannel[]).includes(channel)
    );
    if (channels.length === 0) {
      return { ok: false, error: 'A reminder needs at least one way to reach people' };
    }
  }

  const emails = emailsOf(input.emails);
  if (!emails) {
    return {
      ok: false,
      error: `reminder.emails must be up to ${BOARD_LIMITS.assignees} email addresses`,
    };
  }

  return {
    ok: true,
    value: { remind_at: at, remind_channels: channels, remind_emails: emails },
  };
}

/** The card columns a parsed reminder writes, as set by `actor`. */
export function reminderColumns(
  spec: ReminderSpec | null,
  actor: string
): Pick<
  BoardCardRow,
  'remind_at' | 'remind_channels' | 'remind_emails' | 'remind_set_by' | 'reminded_at'
> {
  if (!spec) {
    return {
      remind_at: null,
      remind_channels: DEFAULT_REMINDER_CHANNELS,
      remind_emails: [],
      remind_set_by: null,
      reminded_at: null,
    };
  }
  const who = actor.trim().toLowerCase();
  return {
    remind_at: spec.remind_at,
    remind_channels: spec.remind_channels,
    remind_emails: spec.remind_emails.length > 0 ? spec.remind_emails : who ? [who] : [],
    remind_set_by: who || null,
    // A new time is a new reminder: it has not gone off yet.
    reminded_at: null,
  };
}

/** Whether the card holds a reminder that has not gone off yet. */
export function hasPendingReminder(
  card: Pick<BoardCardRow, 'remind_at' | 'reminded_at'>
): card is Pick<BoardCardRow, 'reminded_at'> & { remind_at: string } {
  return card.remind_at !== null && card.reminded_at === null;
}

/**
 * Who a reminder is for when `viewer` picks a new time. A card holds one
 * reminder, so a new time replaces the one waiting: the people it was for
 * stay on it, and whoever picked the time is added, unless they set the one
 * waiting themselves and left themselves off it. With none waiting it is for
 * whoever picks.
 */
export function recipientsForNewTime(
  card: Pick<BoardCardRow, 'remind_at' | 'reminded_at' | 'remind_emails' | 'remind_set_by'>,
  viewer: string
): string[] {
  const who = viewer.trim().toLowerCase();
  const waiting = hasPendingReminder(card) ? card.remind_emails : [];
  if (waiting.length > 0 && card.remind_set_by === who) return waiting;
  return who && !waiting.includes(who) ? [...waiting, who] : waiting;
}

const WHEN_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: STUDIO_TZ,
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

const TIME_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: STUDIO_TZ,
  hour: 'numeric',
  minute: '2-digit',
});

/** "Tue, Dec 22, 9:00 AM" on the bathhouse's clock. */
export function formatReminderAt(iso: string): string {
  return WHEN_FORMAT.format(new Date(iso));
}

/** A short chip label: "Today 3:15 PM", "Tomorrow 9:00 AM", or "Tue, Dec 29, 9:00 AM". */
export function shortReminderLabel(iso: string, now: Date = new Date()): string {
  const day = utcToEastern(iso).date;
  const today = utcToEastern(now.toISOString()).date;
  const tomorrow = utcToEastern(new Date(now.getTime() + 86_400_000).toISOString()).date;
  if (day === today) return `Today ${TIME_FORMAT.format(new Date(iso))}`;
  if (day === tomorrow) return `Tomorrow ${TIME_FORMAT.format(new Date(iso))}`;
  return formatReminderAt(iso);
}

/** "the inbox and push", "email", "the inbox, push and email". */
export function describeChannels(channels: readonly ReminderChannel[]): string {
  const push = channels.includes('notification');
  const email = channels.includes('email');
  if (push && email) return 'notification and email';
  return email ? 'email' : 'notification';
}

/** The value a datetime-local input shows for an instant: 'YYYY-MM-DDTHH:MM', Eastern. */
export function wallClockOf(iso: string): string {
  const { date, minutes } = utcToEastern(iso);
  const h = String(Math.floor(minutes / 60)).padStart(2, '0');
  const m = String(minutes % 60).padStart(2, '0');
  return `${date}T${h}:${m}`;
}

/** Quick picks the drawer offers, each a wall-clock time worked out from now. */
export function reminderPresets(now: Date = new Date()): { label: string; at: string }[] {
  const inHour = wallClockOf(new Date(now.getTime() + 3_600_000).toISOString());
  const { date: today } = utcToEastern(now.toISOString());
  const dayAfter = (days: number) =>
    utcToEastern(new Date(Date.parse(`${today}T12:00:00Z`) + days * 86_400_000).toISOString()).date;
  return [
    { label: 'In 1 hour', at: inHour },
    { label: 'Tomorrow, 9 AM', at: `${dayAfter(1)}T${DEFAULT_REMINDER_TIME}` },
    { label: 'In a week, 9 AM', at: `${dayAfter(7)}T${DEFAULT_REMINDER_TIME}` },
  ];
}
