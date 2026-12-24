import { describe, expect, it } from 'vitest';
import {
  parseReminder,
  REMINDER_PAST_GRACE_MS,
  recipientsForNewTime,
  reminderColumns,
  reminderInstant,
  reminderPresets,
  shortReminderLabel,
  wallClockOf,
} from './reminder';
import { parseCardCreate, parseCardPatch } from './validate';

// 10:00 AM Eastern (EST) on Mon Dec 21 2026.
const NOW = new Date('2026-12-21T15:00:00.000Z');

describe('reminderInstant', () => {
  it('reads a wall-clock time as Eastern', () => {
    expect(reminderInstant('2026-12-22T09:00')).toBe('2026-12-22T14:00:00.000Z');
    // Summer is EDT.
    expect(reminderInstant('2026-07-01T09:00')).toBe('2026-07-01T13:00:00.000Z');
  });

  it('takes an instant with a zone as it is', () => {
    expect(reminderInstant('2026-12-22T14:00:00Z')).toBe('2026-12-22T14:00:00.000Z');
    expect(reminderInstant('2026-12-22T09:00:00-05:00')).toBe('2026-12-22T14:00:00.000Z');
  });

  it('refuses what is not a date and time', () => {
    expect(reminderInstant('2026-12-22')).toBeNull();
    expect(reminderInstant('tomorrow')).toBeNull();
    expect(reminderInstant('2026-02-30T09:00')).toBeNull();
    expect(reminderInstant(42)).toBeNull();
  });
});

describe('parseReminder', () => {
  it('leaves the reminder alone when absent and clears it on null', () => {
    expect(parseReminder(undefined, NOW)).toEqual({ ok: true, value: undefined });
    expect(parseReminder(null, NOW)).toEqual({ ok: true, value: null });
  });

  it('resolves "in an hour" from now, by notification by default', () => {
    expect(parseReminder({ in: { amount: 1, unit: 'hour' } }, NOW)).toEqual({
      ok: true,
      value: {
        remind_at: '2026-12-21T16:00:00.000Z',
        remind_channels: ['notification'],
        remind_emails: [],
      },
    });
  });

  it('resolves "in a week" and keeps channels in a fixed order', () => {
    const parsed = parseReminder(
      { in: { amount: 1, unit: 'week' }, channels: ['email', 'notification'] },
      NOW
    );
    expect(parsed).toMatchObject({
      ok: true,
      value: { remind_at: '2026-12-28T15:00:00.000Z', remind_channels: ['notification', 'email'] },
    });
  });

  it('takes people, lowercased and once each', () => {
    const parsed = parseReminder(
      { at: '2026-12-22T09:00', emails: ['Wes@Pyre.Example', 'wes@pyre.example', 'a@b.co'] },
      NOW
    );
    expect(parsed).toMatchObject({
      ok: true,
      value: { remind_emails: ['wes@pyre.example', 'a@b.co'] },
    });
  });

  it('needs exactly one of at and in', () => {
    expect(parseReminder({}, NOW).ok).toBe(false);
    expect(parseReminder({ at: '2026-12-22T09:00', in: { amount: 1, unit: 'hour' } }, NOW).ok).toBe(
      false
    );
  });

  it('refuses bad offsets, channels and people', () => {
    expect(parseReminder({ in: { amount: 0, unit: 'hour' } }, NOW).ok).toBe(false);
    expect(parseReminder({ in: { amount: 1, unit: 'year' } }, NOW).ok).toBe(false);
    expect(parseReminder({ at: '2026-12-22T09:00', channels: [] }, NOW).ok).toBe(false);
    expect(parseReminder({ at: '2026-12-22T09:00', channels: ['sms'] }, NOW).ok).toBe(false);
    expect(parseReminder({ at: '2026-12-22T09:00', emails: ['nobody'] }, NOW).ok).toBe(false);
  });

  it('allows a moment just past (it goes off at once) but not a time long gone', () => {
    const justPast = new Date(NOW.getTime() - REMINDER_PAST_GRACE_MS + 60_000).toISOString();
    expect(parseReminder({ at: justPast }, NOW).ok).toBe(true);
    expect(parseReminder({ at: '2026-12-20T09:00' }, NOW)).toEqual({
      ok: false,
      error: 'That reminder time has already passed; pick a later one',
    });
  });

  it('refuses more than a year ahead', () => {
    expect(parseReminder({ at: '2028-06-01T09:00' }, NOW).ok).toBe(false);
  });
});

describe('reminderColumns', () => {
  const spec = {
    remind_at: '2026-12-22T14:00:00.000Z',
    remind_channels: ['notification' as const],
    remind_emails: [],
  };

  it('reminds whoever set it when nobody was named, and starts it fresh', () => {
    expect(reminderColumns(spec, 'Wes@Pyre.Example')).toEqual({
      remind_at: '2026-12-22T14:00:00.000Z',
      remind_channels: ['notification'],
      remind_emails: ['wes@pyre.example'],
      remind_set_by: 'wes@pyre.example',
      reminded_at: null,
    });
  });

  it('keeps the people named', () => {
    expect(
      reminderColumns({ ...spec, remind_emails: ['jo@pyre.example'] }, 'wes@pyre.example')
        .remind_emails
    ).toEqual(['jo@pyre.example']);
  });

  it('clears everything on null', () => {
    expect(reminderColumns(null, 'wes@pyre.example')).toMatchObject({
      remind_at: null,
      remind_emails: [],
      remind_set_by: null,
      reminded_at: null,
    });
  });
});

describe('the card body', () => {
  it('parseCardCreate carries a reminder, and none when absent', () => {
    const withOne = parseCardCreate({
      title: 'Call Laurent',
      reminder: { in: { amount: 1, unit: 'hour' } },
    });
    expect(withOne.ok && withOne.value.reminder?.remind_channels).toEqual(['notification']);
    const without = parseCardCreate({ title: 'Call Laurent' });
    expect(without.ok && 'reminder' in without.value).toBe(false);
  });

  it('parseCardPatch takes a reminder alone, and null to clear', () => {
    expect(parseCardPatch({ reminder: null })).toEqual({ ok: true, value: { reminder: null } });
    expect(parseCardPatch({ reminder: { in: { amount: 2, unit: 'day' } } }).ok).toBe(true);
    expect(parseCardPatch({ reminder: 'soon' }).ok).toBe(false);
  });
});

describe('labels and presets', () => {
  it('shows a wall-clock value for the time input', () => {
    expect(wallClockOf('2026-12-22T14:00:00.000Z')).toBe('2026-12-22T09:00');
  });

  it('names today and tomorrow', () => {
    expect(shortReminderLabel('2026-12-21T20:15:00.000Z', NOW)).toBe('Today 3:15 PM');
    expect(shortReminderLabel('2026-12-22T14:00:00.000Z', NOW)).toBe('Tomorrow 9:00 AM');
    expect(shortReminderLabel('2026-12-29T14:00:00.000Z', NOW)).toBe('Tue, Dec 29, 9:00 AM');
  });

  it('offers an hour, tomorrow morning and a week on', () => {
    expect(reminderPresets(NOW)).toEqual([
      { label: 'In 1 hour', at: '2026-12-21T11:00' },
      { label: 'Tomorrow, 9 AM', at: '2026-12-22T09:00' },
      { label: 'In a week, 9 AM', at: '2026-12-28T09:00' },
    ]);
  });
});

describe('recipientsForNewTime', () => {
  const waiting = {
    remind_at: '2026-12-25T14:00:00.000Z',
    reminded_at: null,
    remind_emails: ['jo@pyre.example'],
    remind_set_by: 'jo@pyre.example',
  };

  it('adds whoever picks the time to the people it was already for', () => {
    expect(recipientsForNewTime(waiting, 'Wes@pyre.example')).toEqual([
      'jo@pyre.example',
      'wes@pyre.example',
    ]);
    expect(recipientsForNewTime(waiting, 'jo@pyre.example')).toEqual(['jo@pyre.example']);
  });

  it('leaves out someone who set it for others only', () => {
    const forJo = { ...waiting, remind_set_by: 'wes@pyre.example' };
    expect(recipientsForNewTime(forJo, 'wes@pyre.example')).toEqual(['jo@pyre.example']);
  });

  it('is only for whoever picks it when none is waiting', () => {
    const gone = { ...waiting, reminded_at: '2026-12-25T14:00:01.000Z' };
    expect(recipientsForNewTime(gone, 'wes@pyre.example')).toEqual(['wes@pyre.example']);
  });
});
