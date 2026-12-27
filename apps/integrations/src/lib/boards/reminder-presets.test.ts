import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseReminder, REMINDER_UNITS } from './reminder';
import { BUILT_IN_PRESETS, parsePreset, presetAt, presetLabel } from './reminder-presets';

// 10:00 AM Eastern (EST) on Mon Dec 21 2026.
const NOW = new Date('2026-12-21T15:00:00.000Z');

describe('the picks everyone gets', () => {
  it('are named, and work out their time from now', () => {
    expect(BUILT_IN_PRESETS.map((p) => [presetLabel(p), presetAt(p, NOW)])).toEqual([
      ['In 1 hour', '2026-12-21T11:00'],
      ['Tomorrow, 9 AM', '2026-12-22T09:00'],
      ['In a week, 9 AM', '2026-12-28T09:00'],
    ]);
  });
});

describe('presetLabel', () => {
  it.each([
    [{ amount: 45, unit: 'minute', time: null }, 'In 45 minutes'],
    [{ amount: 3, unit: 'day', time: '17:30' }, 'In 3 days, 5:30 PM'],
    [{ amount: 2, unit: 'week', time: '00:00' }, 'In 2 weeks, 12 AM'],
    [{ amount: 1, unit: 'day', time: '12:05' }, 'Tomorrow, 12:05 PM'],
  ] as const)('%o reads "%s"', (preset, label) => {
    expect(presetLabel(preset)).toBe(label);
  });
});

describe('presetAt', () => {
  it('keeps its time of day across a clock change', () => {
    // The evening before clocks go forward (Mar 14 2027).
    const saturday = new Date('2027-03-14T03:30:00.000Z');
    expect(presetAt({ amount: 1, unit: 'day', time: '09:00' }, saturday)).toBe('2027-03-14T09:00');
  });
});

describe('parsePreset', () => {
  it('takes a time of day only where one means something', () => {
    expect(parsePreset({ amount: 2, unit: 'hour', time: '09:00' })).toEqual({
      ok: true,
      value: { amount: 2, unit: 'hour', time: null },
    });
    expect(parsePreset({ amount: 2, unit: 'day' }).ok).toBe(false);
    expect(parsePreset({ amount: 2, unit: 'day', time: '9:00' }).ok).toBe(false);
  });

  it.each([0, 1.5, -1, 1000, '2', Number.NaN])('refuses an amount of %s', (amount) => {
    expect(parsePreset({ amount, unit: 'hour' }).ok).toBe(false);
  });

  it('only takes picks a reminder can then be set to', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 999 }),
        fc.constantFrom(...REMINDER_UNITS),
        fc.integer({ min: 0, max: 23 }),
        fc.date({
          min: new Date('2026-01-01T00:00:00Z'),
          max: new Date('2030-01-01T00:00:00Z'),
          noInvalidDate: true,
        }),
        (amount, unit, hour, now) => {
          const time = `${String(hour).padStart(2, '0')}:00`;
          const parsed = parsePreset({ amount, unit, time });
          fc.pre(parsed.ok);
          if (parsed.ok) {
            expect(parseReminder({ at: presetAt(parsed.value, now) }, now).ok).toBe(true);
          }
        }
      )
    );
  });
});
