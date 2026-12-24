import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@vercel/functions', () => ({ waitUntil: vi.fn() }));
vi.mock('@/lib/auth/access', () => ({ listStaff: vi.fn() }));
vi.mock('@/lib/notifications/notify', () => ({ createNotifications: vi.fn() }));
vi.mock('@/lib/email/send-each', () => ({ sendToEach: vi.fn() }));

import type { SupabaseClient } from '@supabase/supabase-js';
import { listStaff } from '@/lib/auth/access';
import type { BoardCardRow } from '@/lib/db';
import { sendToEach } from '@/lib/email/send-each';
import { createNotifications } from '@/lib/notifications/notify';
import type { RosterRow } from '@/lib/notifications/recipients';
import {
  deliverReminder,
  EARLY_MESSAGE_MS,
  GIVE_UP_AFTER_MS,
  reminderAccessProblem,
  reminderRecipients,
} from './reminders';

function person(email: string, extra: Partial<RosterRow> = {}): RosterRow {
  return {
    id: email,
    email,
    display_name: email.split('@')[0],
    active: true,
    is_admin: false,
    is_shift_lead: false,
    pages: ['board:founders'],
    ...extra,
  };
}

const ROSTER = [
  person('wes@pyre.example'),
  person('jo@pyre.example', { pages: ['board:rentals'] }),
  person('gone@pyre.example', { active: false }),
];

const staff = vi.mocked(listStaff);
const notify = vi.mocked(createNotifications);
const email = vi.mocked(sendToEach);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  staff.mockReset().mockResolvedValue(ROSTER as Awaited<ReturnType<typeof listStaff>>);
  notify.mockReset().mockResolvedValue(1);
  email.mockReset().mockResolvedValue([{ to: 'wes@pyre.example', status: 'sent' }]);
});

describe('reminderRecipients', () => {
  it('keeps people who can still open the board, once each', () => {
    expect(
      reminderRecipients(
        ROSTER,
        { remind_emails: ['Wes@pyre.example', 'wes@pyre.example', 'jo@pyre.example'] },
        'founders'
      )
    ).toEqual(['wes@pyre.example']);
  });

  it('drops people no longer on the roster or no longer active', () => {
    expect(
      reminderRecipients(
        ROSTER,
        { remind_emails: ['gone@pyre.example', 'stranger@x.example'] },
        'founders'
      )
    ).toEqual([]);
  });
});

describe('reminderAccessProblem', () => {
  it('names who a reminder on the board would not reach', async () => {
    const problem = await reminderAccessProblem(
      ['wes@pyre.example', 'jo@pyre.example'],
      'founders'
    );
    expect(problem?.status).toBe(400);
    expect(problem?.error).toMatch(/^jo can't open this board/);
  });

  it('has nothing to say when everyone can open it', async () => {
    expect(await reminderAccessProblem(['wes@pyre.example'], 'founders')).toBeNull();
  });

  it('does not guess when the roster cannot be read', async () => {
    staff.mockResolvedValue(null);
    expect((await reminderAccessProblem(['wes@pyre.example'], 'founders'))?.status).toBe(503);
  });
});

const DUE = '2026-12-22T14:00:00.000Z';
const at = (offsetMs: number) => new Date(Date.parse(DUE) + offsetMs);

/** One card and its board, behind as much of the query builder as delivery uses. */
function store(extra: Partial<BoardCardRow> = {}, { boardError = false } = {}) {
  const card = {
    id: 'card',
    board_id: 'board',
    title: 'Call Laurent',
    notes_md: '',
    due_date: null,
    completed_at: null,
    remind_at: DUE,
    remind_channels: ['notification'],
    remind_emails: ['wes@pyre.example'],
    remind_set_by: 'wes@pyre.example',
    reminded_at: null,
    ...extra,
  } as BoardCardRow;

  const query = (table: string) => {
    let patch: Partial<BoardCardRow> | null = null;
    const filters: [string, unknown][] = [];
    const run = () => {
      if (table === 'boards') {
        return boardError
          ? { data: null, error: { message: 'down' } }
          : { data: { id: 'board', slug: 'founders', name: 'Founders' }, error: null };
      }
      const row = card as unknown as Record<string, unknown>;
      if (!filters.every(([key, value]) => row[key] === value)) return { data: null, error: null };
      if (patch) Object.assign(card, patch);
      return { data: { ...card }, error: null };
    };
    const builder = {
      select: () => builder,
      update: (next: Partial<BoardCardRow>) => {
        patch = next;
        return builder;
      },
      eq: (key: string, value: unknown) => {
        filters.push([key, value]);
        return builder;
      },
      is: (key: string, value: unknown) => builder.eq(key, value),
      maybeSingle: async () => run(),
      // biome-ignore lint/suspicious/noThenProperty: the query builder is awaited as it is
      then: (resolve: (value: unknown) => void) => resolve(run()),
    };
    return builder;
  };
  return { card, db: { from: query } as unknown as SupabaseClient };
}

describe('deliverReminder', () => {
  it('sends once, however often it is asked', async () => {
    const { card, db } = store();
    const now = at(0);
    expect(await deliverReminder(db, 'card', { now, expectedAt: DUE })).toEqual({
      state: 'sent',
      notified: 1,
      emailed: 0,
    });
    expect(card.reminded_at).toBe(now.toISOString());
    expect(await deliverReminder(db, 'card', { now, expectedAt: DUE })).toEqual({
      state: 'skipped',
      reason: 'claimed',
    });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('takes a message that comes a moment early, but not the sweep', async () => {
    const { db } = store();
    expect(await deliverReminder(db, 'card', { now: at(-200) })).toMatchObject({
      reason: 'not-due',
    });
    const tooEarly = at(-EARLY_MESSAGE_MS - 1);
    expect(await deliverReminder(db, 'card', { now: tooEarly, expectedAt: DUE })).toMatchObject({
      reason: 'not-due',
    });
    expect(await deliverReminder(db, 'card', { now: at(-200), expectedAt: DUE })).toMatchObject({
      state: 'sent',
    });
  });

  it('ignores a message for a time the reminder was moved from', async () => {
    const { card, db } = store();
    const expectedAt = '2026-12-22T13:00:00.000Z';
    expect(await deliverReminder(db, 'card', { now: at(0), expectedAt })).toEqual({
      state: 'skipped',
      reason: 'moved',
    });
    expect(card.reminded_at).toBeNull();
  });

  it('settles a finished card without sending', async () => {
    const { card, db } = store({ completed_at: DUE });
    expect(await deliverReminder(db, 'card', { now: at(0) })).toMatchObject({ reason: 'finished' });
    expect(card.reminded_at).not.toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });

  it('keeps waiting when the board or the roster cannot be read', async () => {
    const noBoard = store({}, { boardError: true });
    await expect(deliverReminder(noBoard.db, 'card', { now: at(0) })).rejects.toThrow('board');
    expect(noBoard.card.reminded_at).toBeNull();

    staff.mockResolvedValue(null);
    const noRoster = store();
    await expect(deliverReminder(noRoster.db, 'card', { now: at(0) })).rejects.toThrow('roster');
    expect(noRoster.card.reminded_at).toBeNull();
  });

  it('goes back to waiting when nothing could be delivered, then gives up after a day', async () => {
    notify.mockRejectedValue(new Error('down'));
    const { card, db } = store();
    await expect(deliverReminder(db, 'card', { now: at(0) })).rejects.toThrow('delivered');
    expect(card.reminded_at).toBeNull();

    expect(await deliverReminder(db, 'card', { now: at(GIVE_UP_AFTER_MS + 1) })).toEqual({
      state: 'settled',
      reason: 'undeliverable',
    });
    expect(card.reminded_at).not.toBeNull();
  });

  it('tries a failed email again, but never repeats a notification for it', async () => {
    email.mockResolvedValue([{ to: 'wes@pyre.example', status: 'failed', reason: 'down' }]);

    const emailOnly = store({ remind_channels: ['email'] });
    await expect(deliverReminder(emailOnly.db, 'card', { now: at(0) })).rejects.toThrow();
    expect(emailOnly.card.reminded_at).toBeNull();

    const both = store({ remind_channels: ['notification', 'email'] });
    expect(await deliverReminder(both.db, 'card', { now: at(0) })).toEqual({
      state: 'sent',
      notified: 1,
      emailed: 0,
    });
    expect(both.card.reminded_at).not.toBeNull();
  });
});
