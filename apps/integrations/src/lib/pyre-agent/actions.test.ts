import { describe, expect, it, vi } from 'vitest';

vi.mock('@pyre/schedule-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pyre/schedule-core')>()),
  todayEastern: () => '2026-10-16',
}));
vi.mock('@/lib/db', () => ({ getDb: () => null }));

const { firstDueDate, reminderInput, repeatInput, replacedReminder } = await import('./actions');

describe('repeatInput', () => {
  it('takes a rule, null to stop repeating, or nothing', () => {
    expect(repeatInput({ every: 2, unit: 'week' }, 'repeat')).toEqual({
      ok: true,
      value: { every: 2, unit: 'week' },
    });
    expect(repeatInput({ unit: 'month' }, 'repeat')).toEqual({
      ok: true,
      value: { every: 1, unit: 'month' },
    });
    expect(repeatInput(null, 'repeat')).toEqual({ ok: true, value: null });
    expect(repeatInput(undefined, 'repeat')).toEqual({ ok: true, value: undefined });
  });

  it('refuses a unit the board does not know or an interval out of range', () => {
    expect(repeatInput({ every: 1, unit: 'hour' }, 'repeat').ok).toBe(false);
    expect(repeatInput({ every: 0, unit: 'day' }, 'repeat').ok).toBe(false);
    expect(repeatInput({ every: 1.5, unit: 'day' }, 'cards[0].repeat')).toMatchObject({
      ok: false,
      error: expect.stringContaining('cards[0].repeat'),
    });
  });
});

describe('firstDueDate', () => {
  it('starts an undated recurring card today, and leaves everything else alone', () => {
    expect(firstDueDate(undefined, { every: 1, unit: 'week' })).toBe('2026-10-16');
    expect(firstDueDate('2026-10-24', { every: 1, unit: 'week' })).toBe('2026-10-24');
    expect(firstDueDate(undefined, undefined)).toBeNull();
    expect(firstDueDate(null, null)).toBeNull();
  });
});

describe('reminderInput', () => {
  // 10:00 AM Eastern on Mon Dec 21 2026.
  const AT = { now: new Date('2026-12-21T15:00:00.000Z'), boardSlug: 'founders' };

  it('keeps "in an hour" relative in the stored body, so it counts from Apply', async () => {
    const result = await reminderInput({ in: { amount: 1, unit: 'hour' } }, AT);
    expect(result).toEqual({
      ok: true,
      value: {
        body: { in: { amount: 1, unit: 'hour' } },
        line: 'Reminder in 1 hour (from when it is applied; about Mon, Dec 21, 11:00 AM), by notification, to you',
      },
    });
  });

  it('reads "tomorrow at 9" on the Eastern clock and takes email', async () => {
    const result = await reminderInput(
      { at: '2026-12-22T09:00', channels: ['notification', 'email'] },
      AT
    );
    expect(result.ok && result.value?.line).toBe(
      'Reminder Tue, Dec 22, 9:00 AM, by notification and email, to you'
    );
  });

  it('treats "me" as the default and refuses a time long gone', async () => {
    const me = await reminderInput({ in: { amount: 1, unit: 'week' }, to: ['me'] }, AT);
    expect(me.ok && me.value?.body).toEqual({ in: { amount: 1, unit: 'week' } });
    expect((await reminderInput({ at: '2026-12-01T09:00' }, AT)).ok).toBe(false);
  });

  it('clears on null', async () => {
    expect(await reminderInput(null, AT)).toEqual({
      ok: true,
      value: { body: null, line: 'Clear the reminder' },
    });
  });
});

describe('replacedReminder', () => {
  const waiting = {
    remind_at: '2026-12-25T14:00:00.000Z',
    reminded_at: null,
    remind_emails: ['jo@pyre.example', 'sam@pyre.example'],
  };

  it('says when the one waiting was for, and whom', () => {
    expect(replacedReminder(waiting, { 'jo@pyre.example': 'Jo Bell' })).toBe(
      'was Fri, Dec 25, 9:00 AM, to Jo Bell, sam'
    );
  });

  it('is nothing when none is waiting', () => {
    expect(replacedReminder({ ...waiting, reminded_at: waiting.remind_at }, {})).toBeNull();
    expect(replacedReminder({ ...waiting, remind_at: null }, {})).toBeNull();
  });
});
