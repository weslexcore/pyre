import { addDays, easternDate } from '@pyre/schedule-core';
import { describe, expect, it } from 'vitest';
import { type Cadence, describeCadence, nextRunAt, parseRoutineInput } from './cadence';

/** The Eastern dates of the next `count` runs after `from`. */
function runDates(cadence: Cadence, from: string, count: number): string[] {
  const dates: string[] = [];
  let after = new Date(from);
  while (dates.length < count) {
    const next = nextRunAt(cadence, after);
    if (!next) break;
    after = new Date(next);
    dates.push(easternDate(after));
  }
  return dates;
}

const weekly = (weekdays: number[], hour: number): Cadence => ({
  frequency: 'weekly',
  weekdays,
  monthDay: null,
  hour,
});

describe('nextRunAt', () => {
  it('finds next Monday 8am Eastern from a Thursday (EDT)', () => {
    // Thu Oct 16 2026, noon EDT.
    expect(nextRunAt(weekly([1], 8), new Date('2026-10-16T16:00:00Z'))).toBe(
      '2026-10-19T12:00:00.000Z'
    );
  });

  it('runs later today when the hour has not come yet, and not when it has', () => {
    const cadence: Cadence = { frequency: 'daily', weekdays: [], monthDay: null, hour: 18 };
    expect(nextRunAt(cadence, new Date('2026-10-16T16:00:00Z'))).toBe('2026-10-16T22:00:00.000Z');
    // Exactly at the slot is not "after" it.
    expect(nextRunAt(cadence, new Date('2026-10-16T22:00:00Z'))).toBe('2026-10-17T22:00:00.000Z');
  });

  it('keeps the wall clock across the fall-back change (EST after Nov 1)', () => {
    expect(nextRunAt(weekly([1], 8), new Date('2026-10-30T16:00:00Z'))).toBe(
      '2026-11-02T13:00:00.000Z'
    );
  });

  it('finds a monthly day in the next month', () => {
    const cadence: Cadence = { frequency: 'monthly', weekdays: [], monthDay: 1, hour: 9 };
    expect(nextRunAt(cadence, new Date('2026-10-16T16:00:00Z'))).toBe('2026-11-01T14:00:00.000Z');
  });

  it('uses the Eastern date, not the UTC one, late in the evening', () => {
    // Sun Oct 18, 11pm EDT = Mon 03:00 UTC: Monday 8am is hours away, same day.
    expect(nextRunAt(weekly([1], 8), new Date('2026-10-19T03:00:00Z'))).toBe(
      '2026-10-19T12:00:00.000Z'
    );
  });
});

describe('nextRunAt, spaced out', () => {
  it('runs every other week, on each of its days in the weeks that count', () => {
    // Started on a Wednesday: that week counts, but not its Monday.
    const cadence = { ...weekly([1, 5], 8), every: 2, startDate: '2026-10-14' };
    expect(runDates(cadence, '2026-10-01T16:00:00Z', 5)).toEqual([
      '2026-10-16',
      '2026-10-26',
      '2026-10-30',
      '2026-11-09',
      '2026-11-13',
    ]);
  });

  it('counts Sunday as the end of its week', () => {
    const cadence = { ...weekly([0], 8), every: 2, startDate: '2026-10-12' };
    expect(runDates(cadence, '2026-10-12T16:00:00Z', 2)).toEqual(['2026-10-18', '2026-11-01']);
  });

  it('counts days across the clock change, and months across the year', () => {
    const base = { weekdays: [], monthDay: null, hour: 8 };
    expect(
      runDates(
        { ...base, frequency: 'daily', every: 3, startDate: '2026-10-30' },
        '2026-10-30T16:00:00Z',
        2
      )
    ).toEqual(['2026-11-02', '2026-11-05']);
    expect(
      runDates(
        { ...base, frequency: 'monthly', monthDay: 15, every: 3, startDate: '2026-10-20' },
        '2026-10-20T16:00:00Z',
        2
      )
    ).toEqual(['2027-01-15', '2027-04-15']);
  });

  it('runs on the last day of a month too short for its date', () => {
    const cadence: Cadence = { frequency: 'monthly', weekdays: [], monthDay: 31, hour: 8 };
    expect(runDates(cadence, '2027-01-15T16:00:00Z', 4)).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
    ]);
  });

  it('finds the first and the last weekday of a month', () => {
    const on = (monthWeek: number, day: number): Cadence => ({
      frequency: 'monthly',
      weekdays: [day],
      monthDay: null,
      hour: 8,
      monthWeek,
    });
    expect(runDates(on(1, 1), '2026-10-10T16:00:00Z', 2)).toEqual(['2026-11-02', '2026-12-07']);
    expect(runDates(on(5, 5), '2026-10-10T16:00:00Z', 2)).toEqual(['2026-10-30', '2026-11-27']);
  });

  it('runs at each of its hours, then the next day', () => {
    const cadence: Cadence = {
      frequency: 'daily',
      weekdays: [],
      monthDay: null,
      hour: 8,
      moreHours: [17],
    };
    expect(nextRunAt(cadence, new Date('2026-10-16T12:00:00Z'))).toBe('2026-10-16T21:00:00.000Z');
    expect(nextRunAt(cadence, new Date('2026-10-16T21:00:00Z'))).toBe('2026-10-17T12:00:00.000Z');
  });
});

describe('describeCadence', () => {
  it('says how it is spaced out', () => {
    const start = { startDate: '2026-10-12' };
    expect(describeCadence({ ...weekly([1], 8), every: 2, ...start })).toBe(
      'Every other week on Monday at 8am'
    );
    expect(describeCadence({ ...weekly([1, 4], 8), every: 3, ...start })).toBe(
      'Every 3 weeks on Monday and Thursday at 8am'
    );
    const monthly: Cadence = { frequency: 'monthly', weekdays: [5], monthDay: null, hour: 16 };
    expect(describeCadence({ ...monthly, monthWeek: 5 })).toBe(
      'The last Friday of each month at 4pm'
    );
    expect(describeCadence({ ...monthly, monthDay: 31, every: 2, ...start })).toBe(
      'The last day of every other month at 4pm'
    );
    expect(
      describeCadence({
        frequency: 'daily',
        weekdays: [],
        monthDay: null,
        hour: 8,
        moreHours: [12, 17],
      })
    ).toBe('Every day at 8am, 12pm, and 5pm');
  });

  it('reads like a person would say it', () => {
    expect(describeCadence(weekly([1], 8))).toBe('Mondays at 8am');
    expect(describeCadence(weekly([1, 2, 3, 4, 5], 17))).toBe('Weekdays at 5pm');
    expect(describeCadence(weekly([1, 3, 5], 12))).toBe('Mondays, Wednesdays, and Fridays at 12pm');
    expect(describeCadence({ frequency: 'monthly', weekdays: [], monthDay: 2, hour: 0 })).toBe(
      'The 2nd of each month at 12am'
    );
    expect(describeCadence({ frequency: 'daily', weekdays: [], monthDay: null, hour: 7 })).toBe(
      'Every day at 7am'
    );
  });
});

describe('parseRoutineInput', () => {
  const base = { title: 'Weekly notes', prompt: 'Summarize the week', hour: 8 };

  it('accepts a weekly routine and tidies its days', () => {
    const parsed = parseRoutineInput({ ...base, frequency: 'weekly', weekdays: [5, 1, 1, 9] });
    expect(parsed).toEqual({
      ok: true,
      value: {
        title: 'Weekly notes',
        prompt: 'Summarize the week',
        cadence: { frequency: 'weekly', weekdays: [1, 5], monthDay: null, hour: 8 },
        intelligence: 'high',
        enabled: true,
        toolsOff: [],
        approval: 'settings',
        autoApprove: [],
      },
    });
  });

  it('starts a spaced-out routine today unless told when, and tidies its hours', () => {
    const cadenceFor = (extra: Record<string, unknown>) => {
      const parsed = parseRoutineInput({ ...base, frequency: 'weekly', weekdays: [1], ...extra });
      return parsed.ok ? parsed.value.cadence : parsed.error;
    };
    const today = easternDate(new Date());
    expect(cadenceFor({ every: 2 })).toMatchObject({ every: 2, startDate: today });
    expect(cadenceFor({ every: 1, startDate: '2026-10-12' })).not.toHaveProperty('startDate');
    expect(cadenceFor({ hour: 17, moreHours: [8, 17] })).toMatchObject({
      hour: 8,
      moreHours: [17],
    });
    for (const extra of [
      { every: 13 },
      { every: 1.5 },
      { every: 2, startDate: '2026-02-30' },
      { every: 2, startDate: addDays(today, 400) },
      { moreHours: [24] },
    ]) {
      expect(cadenceFor(extra)).toEqual(expect.any(String));
    }
  });

  it('keeps only tools and kinds of change it knows', () => {
    const parsed = parseRoutineInput({
      ...base,
      frequency: 'daily',
      toolsOff: ['web', 'nonsense'],
      approval: 'chosen',
      autoApprove: ['board_card.create', 'nonsense'],
    });
    expect(parsed.ok && parsed.value).toMatchObject({
      toolsOff: ['web'],
      approval: 'chosen',
      autoApprove: ['board_card.create'],
    });
  });

  it('keeps the chosen model, and runs on the most capable one when it names none', () => {
    const level = (intelligence?: unknown) => {
      const parsed = parseRoutineInput({ ...base, frequency: 'daily', intelligence });
      return parsed.ok ? parsed.value.intelligence : null;
    };
    expect([level('low'), level('medium'), level(), level('huge')]).toEqual([
      'low',
      'medium',
      'high',
      'high',
    ]);
  });

  it('refuses a weekly routine with no days, a monthly one past the 31st, and a bad hour', () => {
    expect(parseRoutineInput({ ...base, frequency: 'weekly', weekdays: [] }).ok).toBe(false);
    expect(parseRoutineInput({ ...base, frequency: 'monthly', monthDay: 32 }).ok).toBe(false);
    expect(
      parseRoutineInput({ ...base, frequency: 'monthly', monthWeek: 1, weekdays: [1, 2] }).ok
    ).toBe(false);
    expect(parseRoutineInput({ ...base, frequency: 'daily', hour: 24 }).ok).toBe(false);
    expect(parseRoutineInput({ ...base, frequency: 'hourly' }).ok).toBe(false);
    expect(parseRoutineInput({ ...base, title: ' ', frequency: 'daily' }).ok).toBe(false);
  });
});
