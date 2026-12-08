// Repeating special days drive paydays, holiday closures and labels on the
// schedule, so the stepping, month ends, business-day moves and bounds are pinned.

import { describe, expect, it } from 'vitest';
import {
  describeRepeat,
  describeScheduleEvent,
  type EventRepeat,
  parseScheduleEventInput,
  type ScheduleEvent,
} from '../src/core-hours';
import { expandOpenHours } from '../src/core-hours';
import { expandScheduleEvents, nextOccurrence, occurrenceDates } from '../src/repeats';

const repeat = (partial: Partial<EventRepeat>): EventRepeat => ({
  unit: 'week',
  every: 1,
  daysOfMonth: [],
  until: null,
  businessDayRule: 'none',
  ...partial,
});

describe('occurrenceDates', () => {
  it('steps every N weeks from the start date', () => {
    // 2026-12-11 is a Friday.
    const event = { date: '2026-12-11', repeat: repeat({ every: 2 }) };
    expect(occurrenceDates(event, '2026-12-01', '2027-01-31')).toEqual([
      '2026-12-11',
      '2026-12-25',
      '2027-01-08',
      '2027-01-22',
    ]);
    expect(occurrenceDates(event, '2027-01-09', '2027-01-21')).toEqual([]);
  });

  it('moves a payday off a bank holiday', () => {
    const event = { date: '2026-12-11', repeat: repeat({ every: 2, businessDayRule: 'before' }) };
    // Christmas (Fri) moves to Thu the 24th.
    expect(occurrenceDates(event, '2026-12-20', '2026-12-31')).toEqual(['2026-12-24']);
  });

  it('lands monthly on set days, 31 meaning the month end', () => {
    const event = { date: '2027-01-01', repeat: repeat({ unit: 'month', daysOfMonth: [15, 31] }) };
    expect(occurrenceDates(event, '2027-01-01', '2027-03-31')).toEqual([
      '2027-01-15',
      '2027-01-31',
      '2027-02-15',
      '2027-02-28',
      '2027-03-15',
      '2027-03-31',
    ]);
  });

  it('defaults a monthly repeat to the start date’s day, every N months', () => {
    const event = { date: '2027-01-10', repeat: repeat({ unit: 'month', every: 3 }) };
    expect(occurrenceDates(event, '2027-01-01', '2027-12-31')).toEqual([
      '2027-01-10',
      '2027-04-10',
      '2027-07-10',
      '2027-10-10',
    ]);
  });

  it('repeats yearly and stops at until', () => {
    const event = { date: '2026-12-25', repeat: repeat({ unit: 'year', until: '2028-01-01' }) };
    expect(occurrenceDates(event, '2026-01-01', '2030-12-31')).toEqual(['2026-12-25', '2027-12-25']);
  });

  it('never lands before the start date', () => {
    const event = { date: '2027-01-10', repeat: repeat({}) };
    expect(occurrenceDates(event, '2026-12-01', '2027-01-20')).toEqual(['2027-01-10', '2027-01-17']);
  });

  it('finds the next one', () => {
    expect(nextOccurrence({ date: '2026-12-11', repeat: repeat({ every: 2 }) }, '2026-12-12')).toBe(
      '2026-12-25'
    );
    expect(nextOccurrence({ date: '2026-12-11', repeat: null }, '2026-12-12')).toBeNull();
  });
});

describe('repeating closures and labels in the shift sync', () => {
  const closedChristmas: ScheduleEvent = {
    id: 'xmas',
    date: '2026-12-25',
    kind: 'closed',
    startsAt: null,
    endsAt: null,
    title: 'Christmas',
    staffNeeded: null,
    notes: null,
    repeat: repeat({ unit: 'year' }),
  };
  const payday: ScheduleEvent = {
    ...closedChristmas,
    id: 'pay',
    date: '2026-12-11',
    kind: 'label',
    title: 'Payday',
    color: 'sage',
    repeat: repeat({ every: 2 }),
  };
  // Every Friday 4–8pm.
  const fridays = [
    { id: 'f', dayOfWeek: 5, opensAt: '16:00', closesAt: '20:00', label: null, startsOn: null, endsOn: null, notes: null },
  ];

  it('closes every Christmas, and a label changes no hours', () => {
    const events = expandScheduleEvents([closedChristmas, payday], '2027-12-20', '2027-12-31');
    expect(events.map((e) => [e.id, e.date])).toEqual([
      ['pay', '2027-12-24'],
      ['xmas', '2027-12-25'],
    ]);
    const spans = expandOpenHours(fridays, events, '2027-12-20', '2027-12-31');
    // Fri 2027-12-24 is open (a label is not a closure); Christmas is a Saturday that year.
    expect(spans.map((e) => e.date)).toEqual(['2027-12-24', '2027-12-31']);
  });
});

describe('parsing and describing', () => {
  it('reads a repeating label', () => {
    expect(
      parseScheduleEventInput({
        date: '2026-12-11',
        kind: 'label',
        title: 'Payday',
        color: 'sage',
        repeat: { unit: 'week', every: 2, businessDayRule: 'before' },
      })
    ).toMatchObject({
      kind: 'label',
      startsAt: null,
      color: 'sage',
      repeat: { unit: 'week', every: 2, daysOfMonth: [], until: null, businessDayRule: 'before' },
    });
  });

  it('refuses bad colors, head counts on labels and days of month on weekly repeats', () => {
    const base = { date: '2026-12-11', kind: 'label', title: 'x' };
    expect(parseScheduleEventInput({ ...base, color: 'pink' })).toMatch(/^color must be one of/);
    expect(parseScheduleEventInput({ ...base, staffNeeded: 2 })).toBe(
      'Only extra open hours have staffNeeded'
    );
    expect(parseScheduleEventInput({ ...base, repeat: { unit: 'week', daysOfMonth: [1] } })).toBe(
      'repeat.daysOfMonth only applies to a monthly repeat'
    );
  });

  it('describes repeats', () => {
    expect(describeRepeat({ date: '2026-12-11', repeat: repeat({ every: 2, businessDayRule: 'before' }) })).toBe(
      'every 2 weeks from 2026-12-11, moved to the business day before a weekend or bank holiday'
    );
    expect(describeRepeat({ date: '2027-01-01', repeat: repeat({ unit: 'month', daysOfMonth: [15, 31] }) })).toBe(
      'monthly on the 15th and last day'
    );
    expect(
      describeScheduleEvent({
        id: 'x',
        date: '2026-12-25',
        kind: 'closed',
        startsAt: null,
        endsAt: null,
        title: 'Christmas',
        staffNeeded: null,
        notes: null,
        repeat: repeat({ unit: 'year' }),
      })
    ).toBe('Closed all day: Christmas (repeats yearly on Dec 25)');
  });
});
