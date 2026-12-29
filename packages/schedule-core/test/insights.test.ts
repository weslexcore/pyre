import { describe, expect, it } from 'vitest';
import { completedWeekStarts, openHoursByDay } from '../src/insights';

describe('completedWeekStarts', () => {
  it('lists the Mondays of the last N completed weeks, oldest first', () => {
    // 2026-08-17 is a Monday; its week is in progress, so the window ends 8/10.
    expect(completedWeekStarts('2026-08-17', 3)).toEqual([
      '2026-07-27',
      '2026-08-03',
      '2026-08-10',
    ]);
  });

  it('excludes the current week for a mid-week today', () => {
    expect(completedWeekStarts('2026-08-20', 2)).toEqual(['2026-08-03', '2026-08-10']);
  });
});

describe('openHoursByDay', () => {
  const shift = (
    date: string,
    startsAt: string,
    endsAt: string,
    status: 'active' | 'cancelled' = 'active',
    source: 'momence' | 'manual' = 'momence'
  ) => ({ shift_date: date, starts_at: startsAt, ends_at: endsAt, status, source });

  it('trims staff-only padding to customer-facing hours, skipping cancelled shifts', () => {
    // Windows carry 1.5h setup + 0.5h shutdown of staff-only time, so a
    // 15:00–21:00 shift is 4 revenue hours (16:30 first session → 20:30 last
    // session end).
    expect(
      openHoursByDay([
        shift('2026-08-05', '15:00', '21:00'),
        shift('2026-08-08', '09:00', '16:30'),
        shift('2026-08-12', '15:00', '21:00', 'cancelled'),
      ])
    ).toEqual({ '2026-08-05': 4, '2026-08-08': 5.5 });
  });

  it('counts manual (maintenance) shifts as zero revenue hours', () => {
    // No session attached — sessions only exist in Momence — so a hand-made
    // shift never adds sellable time, however long it runs.
    expect(
      openHoursByDay([
        shift('2026-08-05', '15:00', '21:00'),
        shift('2026-08-06', '08:00', '18:00', 'active', 'manual'),
      ])
    ).toEqual({ '2026-08-05': 4 });
  });

  it('floors windows shorter than the padding at zero revenue hours', () => {
    expect(openHoursByDay([shift('2026-08-13', '15:00', '17:00')])).toEqual({ '2026-08-13': 0 });
  });
});
