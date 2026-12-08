import type { ScheduleEvent } from '@pyre/schedule-core';
import { describe, expect, it } from 'vitest';
import { dayEventLabel, eventsOn, partClosuresOn } from './ScheduleDayEvents';

const event = (partial: Partial<ScheduleEvent>): ScheduleEvent => ({
  id: 'e',
  date: '2026-12-24',
  kind: 'closed',
  startsAt: null,
  endsAt: null,
  title: 'Holiday',
  staffNeeded: null,
  notes: null,
  ...partial,
});

describe('schedule day events', () => {
  it('labels closures and openings with their hours', () => {
    expect(dayEventLabel(event({}))).toBe('Closed');
    expect(dayEventLabel(event({ startsAt: '12:00', endsAt: '16:00' }))).toBe('Closed 12pm–4pm');
    expect(dayEventLabel(event({ kind: 'open', startsAt: '18:00', endsAt: '22:00' }))).toBe(
      'Open 6pm–10pm'
    );
  });

  it('lists a date’s events closures first, and only part-day closures as rows', () => {
    const events = [
      event({ id: 'open', kind: 'open', startsAt: '18:00', endsAt: '22:00' }),
      event({ id: 'late', startsAt: '15:00', endsAt: '16:00' }),
      event({ id: 'noon', startsAt: '12:00', endsAt: '13:00' }),
      event({ id: 'allday', date: '2026-12-25' }),
    ];
    expect(eventsOn(events, '2026-12-24').map((e) => e.id)).toEqual(['late', 'noon', 'open']);
    expect(partClosuresOn(events, '2026-12-24').map((e) => e.id)).toEqual(['noon', 'late']);
    expect(partClosuresOn(events, '2026-12-25')).toEqual([]);
  });
});
