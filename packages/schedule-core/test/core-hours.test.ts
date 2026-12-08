// Core hours expansion decides which shifts the sync plans weeks ahead, so the
// weekday/bounds matching, closures, one-off events and their path through the
// window derivation get pinned.

import { describe, expect, it } from 'vitest';
import { timeToMinutes } from '../src/availability';
import {
  type CoreHoursRule,
  closedMomenceEvents,
  describeCoreHours,
  expandOpenHours,
  parseCoreHoursInput,
  parseDayOfWeek,
  parseScheduleEventInput,
  type ScheduleEvent,
} from '../src/core-hours';
import { deriveCoverageWindows, planShiftSync } from '../src/windows';

const min = timeToMinutes;

// 2026-12-09 is a Wednesday, 12-10 Thursday, 12-11 Friday.
const rule = (partial: Partial<CoreHoursRule>): CoreHoursRule => ({
  id: 'r1',
  dayOfWeek: 3,
  opensAt: '16:00',
  closesAt: '20:00',
  label: null,
  startsOn: null,
  endsOn: null,
  notes: null,
  ...partial,
});

const event = (partial: Partial<ScheduleEvent>): ScheduleEvent => ({
  id: 'e1',
  date: '2026-12-09',
  kind: 'closed',
  startsAt: null,
  endsAt: null,
  title: 'Holiday',
  staffNeeded: null,
  notes: null,
  ...partial,
});

describe('expandOpenHours', () => {
  it('produces one span per matching weekday, with unique ids per occurrence', () => {
    const out = expandOpenHours([rule({})], [], '2026-12-07', '2026-12-20');
    expect(out.map((e) => e.date)).toEqual(['2026-12-09', '2026-12-16']);
    expect(out[0]).toMatchObject({
      kind: 'hours',
      id: 'r1@2026-12-09#0',
      title: 'Open hours',
      startMin: min('16:00'),
      endMin: min('20:00'),
    });
    expect(new Set(out.map((e) => e.id)).size).toBe(2);
  });

  it('honours the starts/ends bounds', () => {
    const out = expandOpenHours(
      [rule({ startsOn: '2026-12-10', endsOn: '2026-12-23' })],
      [],
      '2026-12-01',
      '2026-12-31'
    );
    expect(out.map((e) => e.date)).toEqual(['2026-12-16', '2026-12-23']);
  });

  it('drops every core span on an all-day closure', () => {
    const out = expandOpenHours([rule({})], [event({})], '2026-12-09', '2026-12-09');
    expect(out).toEqual([]);
  });

  it('cuts a partial closure out of the span', () => {
    const out = expandOpenHours(
      [rule({ opensAt: '08:00', closesAt: '20:00' })],
      [event({ startsAt: '12:00', endsAt: '16:00' })],
      '2026-12-09',
      '2026-12-09'
    );
    expect(out.map((e) => [e.startMin, e.endMin, e.id])).toEqual([
      [min('08:00'), min('12:00'), 'r1@2026-12-09#0'],
      [min('16:00'), min('20:00'), 'r1@2026-12-09#1'],
    ]);
  });

  it('adds open events, even on a closed day, with their own head count', () => {
    const out = expandOpenHours(
      [rule({})],
      [
        event({}),
        event({ id: 'e2', kind: 'open', startsAt: '18:00', endsAt: '22:00', title: 'Private event', staffNeeded: 3 }),
      ],
      '2026-12-09',
      '2026-12-09'
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: 'event', title: 'Private event', staffNeeded: 3 });
  });
});

describe('core hours through the window derivation', () => {
  it('pads a Thursday of two spans into two shifts', () => {
    const rules = [
      rule({ id: 'a', dayOfWeek: 4, opensAt: '08:00', closesAt: '12:00' }),
      rule({ id: 'b', dayOfWeek: 4, opensAt: '16:00', closesAt: '20:00' }),
    ];
    const windows = deriveCoverageWindows(expandOpenHours(rules, [], '2026-12-10', '2026-12-10'));
    expect(windows.map((w) => [w.startMin, w.endMin, w.label])).toEqual([
      [min('06:30'), min('12:30'), 'Morning'],
      [min('14:30'), min('20:30'), 'Evening'],
    ]);
    expect(windows[0].titles).toEqual(['Open hours']);
    expect(windows[0].sessionsStartMin).toBe(min('08:00'));
  });

  it('merges a Momence session inside the hours into the same shift', () => {
    const hours = expandOpenHours([rule({})], [], '2026-12-09', '2026-12-09');
    const windows = deriveCoverageWindows([
      ...hours,
      { kind: 'session', id: 42, title: 'Social', date: '2026-12-09', startMin: min('17:00'), endMin: min('18:00') },
    ]);
    expect(windows).toHaveLength(1);
    expect(windows[0].sessionRefs).toEqual([
      { type: 'hours', id: 'r1@2026-12-09#0' },
      { type: 'session', id: 42 },
    ]);
  });

  it('carries an event head count onto its window', () => {
    const windows = deriveCoverageWindows(
      expandOpenHours(
        [],
        [event({ kind: 'open', startsAt: '18:00', endsAt: '22:00', staffNeeded: 4 })],
        '2026-12-09',
        '2026-12-09'
      )
    );
    expect(windows[0].staffNeededOverride).toBe(4);
  });

  it('re-matches the same shift on the next run and cancels it when the hours go', () => {
    const windows = deriveCoverageWindows(expandOpenHours([rule({})], [], '2026-12-09', '2026-12-09'));
    const existing = {
      id: 's1',
      shift_date: '2026-12-09',
      starts_at: '14:30',
      ends_at: '20:30',
      source: 'momence' as const,
      momence_session_ids: windows[0].sessionRefs,
      sync_locked: false,
      status: 'active' as const,
      sync_flag: null,
      is_draft: false,
      assignmentCount: 0,
      notes: 'Open hours',
      sessions_start_at: '16:00',
      sessions_end_at: '20:00',
    };
    const same = planShiftSync(windows, [existing]);
    expect(same.create).toEqual([]);
    expect(same.update).toEqual([]);
    const gone = planShiftSync([], [existing]);
    expect(gone.cancel).toEqual([{ shiftId: 's1', reason: 'Opening hours removed' }]);
  });
});

describe('parsing', () => {
  it('reads weekday names and numbers', () => {
    expect(parseDayOfWeek('Wednesday')).toBe(3);
    expect(parseDayOfWeek('thu')).toBe(4);
    expect(parseDayOfWeek(0)).toBe(0);
    expect(parseDayOfWeek('w')).toBeNull();
  });

  it('validates core hours', () => {
    expect(parseCoreHoursInput({ dayOfWeek: 'Fri', opensAt: '16:00', closesAt: '21:00' })).toMatchObject({
      dayOfWeek: 5,
      opensAt: '16:00',
      closesAt: '21:00',
    });
    expect(parseCoreHoursInput({ dayOfWeek: 5, opensAt: '16:00', closesAt: '15:00' })).toBe(
      'closesAt must be after opensAt'
    );
  });

  it('validates events', () => {
    expect(parseScheduleEventInput({ date: '2026-12-25', kind: 'closed', title: 'Christmas' })).toMatchObject({
      startsAt: null,
      endsAt: null,
    });
    expect(parseScheduleEventInput({ date: '2026-12-25', kind: 'open', title: 'x' })).toBe(
      'An open event needs startsAt and endsAt'
    );
  });

  it('describes a rule', () => {
    expect(describeCoreHours(rule({ dayOfWeek: 4, opensAt: '08:00', closesAt: '12:00' }))).toBe('Thu 8am–12pm');
  });
});

describe('closedMomenceEvents', () => {
  const session = (id: number, start: string, end: string, kind: 'session' | 'appointment' = 'session') => ({
    kind,
    id,
    title: 'Momence',
    date: '2026-12-20',
    startMin: min(start),
    endMin: min(end),
  });

  it('drops Momence bookings that start during a closure, keeping ones that start before it', () => {
    const party = event({ date: '2026-12-20', startsAt: '17:00', endsAt: '23:59', title: 'Staff party' });
    const closed = closedMomenceEvents(
      [
        session(1, '18:00', '20:00'),
        session(2, '16:00', '18:00'),
        session(3, '19:00', '20:00', 'appointment'),
        { ...session(4, '18:00', '20:00'), date: '2026-12-21' },
      ],
      [party]
    );
    expect([...closed.entries()]).toEqual([
      ['session:1', 'Staff party'],
      ['appointment:3', 'Staff party'],
    ]);
  });

  it('drops every booking on an all-day closure, and ignores labels and open days', () => {
    const allDay = event({ date: '2026-12-20', title: 'Holiday' });
    const label = event({ id: 'l', date: '2026-12-20', kind: 'label', title: 'Payday' });
    expect(closedMomenceEvents([session(1, '09:00', '10:00')], [allDay]).size).toBe(1);
    expect(closedMomenceEvents([session(1, '09:00', '10:00')], [label]).size).toBe(0);
  });
});
