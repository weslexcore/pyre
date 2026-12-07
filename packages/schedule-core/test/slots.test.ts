// Shift slots decide a slot day's shifts outright, so occurrence rules,
// closures, absorbing sessions, and the planner's slot matching are pinned.

import { describe, expect, it } from 'vitest';
import { timeToMinutes } from '../src/availability';
import { expandOpenHours, type ScheduleEvent } from '../src/core-hours';
import {
  buildCoverageWindows,
  parseShiftSlotInput,
  type ShiftSlot,
  slotIdOfRefs,
  slotsOn,
} from '../src/slots';
import { type CoverageEvent, notesForWindow, planShiftSync, type SyncShiftInput } from '../src/windows';

const min = timeToMinutes;
const THU = '2026-12-10';

const slot = (partial: Partial<ShiftSlot>): ShiftSlot => ({
  id: 'm',
  dayOfWeek: 4,
  label: 'Morning',
  startsAt: '06:30',
  endsAt: '12:30',
  staffNeeded: 2,
  notes: null,
  startsOn: null,
  endsOn: null,
  regularStaffIds: [],
  ...partial,
});

const closure = (partial: Partial<ScheduleEvent>): ScheduleEvent => ({
  id: 'c',
  date: THU,
  kind: 'closed',
  startsAt: null,
  endsAt: null,
  title: 'Closed',
  staffNeeded: null,
  notes: null,
  ...partial,
});

const session = (id: number, start: string, end: string, title = 'Social'): CoverageEvent => ({
  kind: 'session',
  id,
  title,
  date: THU,
  startMin: min(start),
  endMin: min(end),
});

describe('slotsOn', () => {
  const morning = slot({});
  const evening = slot({ id: 'e', label: 'Evening', startsAt: '14:30', endsAt: '20:30' });

  it('matches the weekday and bounds', () => {
    expect(slotsOn([morning, evening], [], THU).map((s) => s.id)).toEqual(['m', 'e']);
    expect(slotsOn([morning], [], '2026-12-09')).toEqual([]);
    expect(slotsOn([slot({ startsOn: '2026-12-11' })], [], THU)).toEqual([]);
  });

  it('drops all slots on an all-day closure, and the ones a closure covers most of', () => {
    expect(slotsOn([morning, evening], [closure({})], THU)).toEqual([]);
    const lateMorningClosed = closure({ startsAt: '08:00', endsAt: '13:00' });
    expect(slotsOn([morning, evening], [lateMorningClosed], THU).map((s) => s.id)).toEqual(['e']);
    const lunchClosed = closure({ startsAt: '12:00', endsAt: '16:00' });
    expect(slotsOn([morning, evening], [lunchClosed], THU).map((s) => s.id)).toEqual(['m', 'e']);
  });
});

describe('buildCoverageWindows', () => {
  const morning = slot({ notes: 'Opening crew' });
  const evening = slot({ id: 'e', label: 'Evening', startsAt: '14:30', endsAt: '20:30', staffNeeded: 3 });

  it('makes a slot day from its slots, ignoring core hours and absorbing sessions inside', () => {
    const hours = expandOpenHours(
      [
        { id: 'h', dayOfWeek: 4, opensAt: '08:00', closesAt: '12:00', label: null, startsOn: null, endsOn: null, notes: null },
      ],
      [],
      THU,
      THU
    );
    const windows = buildCoverageWindows(
      [...hours, session(1, '09:00', '10:00'), session(2, '16:00', '17:00', 'Yoga')],
      [morning, evening],
      [],
      THU,
      THU
    );
    expect(windows.map((w) => [w.label, w.startMin, w.endMin, w.staffNeeded])).toEqual([
      ['Morning', min('06:30'), min('12:30'), 2],
      ['Evening', min('14:30'), min('20:30'), 3],
    ]);
    expect(windows[0].sessionRefs).toEqual([
      { type: 'slot', id: `m@${THU}` },
      { type: 'session', id: 1 },
    ]);
    expect(windows[0].sessionsStartMin).toBeNull();
    expect(notesForWindow(windows[0])).toBe('Opening crew · Social');
    expect(notesForWindow(windows[1])).toBe('Yoga');
  });

  it('still covers a session outside every slot with a padded window', () => {
    const windows = buildCoverageWindows([session(3, '21:00', '22:00', 'Late')], [morning, evening], [], THU, THU);
    expect(windows).toHaveLength(3);
    expect(windows[2]).toMatchObject({ startMin: min('19:30'), endMin: min('22:30'), titles: ['Late'] });
    expect(windows[2].slotId).toBeUndefined();
  });

  it('leaves days without slots to the padded windows', () => {
    const windows = buildCoverageWindows(
      [{ ...session(4, '16:00', '20:00'), date: '2026-12-09' }],
      [morning],
      [],
      '2026-12-09',
      THU
    );
    expect(windows.map((w) => [w.date, w.label])).toEqual([
      ['2026-12-09', 'Evening'],
      [THU, 'Morning'],
    ]);
  });
});

describe('planShiftSync with slots', () => {
  const shift = (partial: Partial<SyncShiftInput>): SyncShiftInput => ({
    id: 's1',
    shift_date: THU,
    starts_at: '14:30',
    ends_at: '20:30',
    source: 'momence',
    momence_session_ids: [],
    sync_locked: false,
    status: 'active',
    sync_flag: null,
    is_draft: false,
    assignmentCount: 0,
    notes: null,
    sessions_start_at: null,
    sessions_end_at: null,
    staff_needed: 2,
    label: 'Evening',
    ...partial,
  });
  const evening = slot({ id: 'e', label: 'Evening close', startsAt: '15:00', endsAt: '21:00', staffNeeded: 3 });
  const windows = () => buildCoverageWindows([], [evening], [], THU, THU);

  it('adopts the shift already covering the slot, with its label, refs and head count', () => {
    const plan = planShiftSync(windows(), [shift({})], { applyStaffing: false });
    expect(plan.create).toEqual([]);
    expect(plan.update).toEqual([
      expect.objectContaining({
        shiftId: 's1',
        startsAt: '15:00',
        endsAt: '21:00',
        label: 'Evening close',
        sessionRefs: [{ type: 'slot', id: `e@${THU}` }],
      }),
    ]);
    expect(plan.staffing).toEqual([{ shiftId: 's1', staffNeeded: 3 }]);
  });

  it('never lets a padded window take a slot shift', () => {
    const slotShift = shift({ momence_session_ids: [{ type: 'slot', id: `e@${THU}` }], starts_at: '15:00', ends_at: '21:00' });
    const padded = buildCoverageWindows([session(9, '20:00', '22:00')], [], [], THU, THU);
    const plan = planShiftSync(padded, [slotShift]);
    expect(plan.create).toHaveLength(1);
    expect(plan.update).toEqual([]);
    expect(plan.cancel).toEqual([{ shiftId: 's1', reason: 'Shift slot removed' }]);
  });

  it('flags rather than cancels a staffed slot shift whose slot was removed', () => {
    const slotShift = shift({ momence_session_ids: [{ type: 'slot', id: `e@${THU}` }], assignmentCount: 2 });
    expect(planShiftSync([], [slotShift]).flag).toEqual([{ shiftId: 's1', flag: 'sessions_cancelled' }]);
  });

  it('reads the slot id back off a shift', () => {
    expect(slotIdOfRefs([{ type: 'session', id: 1 }, { type: 'slot', id: `e@${THU}` }])).toBe('e');
    expect(slotIdOfRefs([])).toBeNull();
  });
});

describe('parseShiftSlotInput', () => {
  it('validates times, length and head count', () => {
    expect(parseShiftSlotInput({ dayOfWeek: 'Thu', label: 'Morning', startsAt: '06:30', endsAt: '12:30' })).toMatchObject({
      dayOfWeek: 4,
      staffNeeded: 2,
      regularStaffIds: [],
    });
    expect(parseShiftSlotInput({ dayOfWeek: 4, label: 'Long', startsAt: '06:00', endsAt: '16:00' })).toBe(
      'A shift runs at most 8 hours; make it two slots'
    );
    expect(parseShiftSlotInput({ dayOfWeek: 4, label: '', startsAt: '06:00', endsAt: '08:00' })).toBe(
      'label must be 1–40 characters'
    );
  });
});
