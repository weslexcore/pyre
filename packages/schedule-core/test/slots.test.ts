// Shift slots decide a slot day's shifts outright, so occurrence rules,
// closures, absorbing sessions, and the planner's slot matching are pinned.

import { describe, expect, it } from 'vitest';
import { timeToMinutes } from '../src/availability';
import { expandOpenHours, type ScheduleEvent } from '../src/core-hours';
import {
  buildCoverageWindows,
  describeShiftSlot,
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
  needsShiftLead: true,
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

  it('covers a session outside every slot with a padded window that stops at the slot', () => {
    const windows = buildCoverageWindows([session(3, '21:00', '22:00', 'Late')], [morning, evening], [], THU, THU);
    expect(windows).toHaveLength(3);
    // Padding would start it at 19:30, inside the evening slot; it starts when the slot ends.
    expect(windows[2]).toMatchObject({
      startMin: min('20:30'),
      endMin: min('22:30'),
      titles: ['Late'],
      sessionsStartMin: null,
      sessionsEndMin: min('22:00'),
    });
    expect(windows[2].slotId).toBeUndefined();
  });

  it('puts a session crossing a slot edge on the slot instead of a second shift', () => {
    const windows = buildCoverageWindows(
      [session(5, '20:00', '21:00', 'Sunset'), session(6, '12:00', '15:00', 'Midday')],
      [morning, evening],
      [],
      THU,
      THU
    );
    expect(windows.map((w) => w.label)).toEqual(['Morning', 'Evening']);
    expect(windows[1].sessionRefs).toContainEqual({ type: 'session', id: 5 });
    // 12:00–15:00 overlaps the morning by 30 minutes and the evening by 30: the first wins the tie.
    expect(windows[0].sessionRefs).toContainEqual({ type: 'session', id: 6 });
  });

  it('never leaves a padded shift overlapping a slot shift', () => {
    const windows = buildCoverageWindows(
      [session(7, '13:00', '13:45', 'Gap'), session(8, '21:30', '22:00')],
      [morning, evening],
      [],
      THU,
      THU
    );
    const slotWindows = windows.filter((w) => w.slotId);
    for (const w of windows.filter((x) => !x.slotId)) {
      for (const s of slotWindows) expect(w.endMin <= s.startMin || w.startMin >= s.endMin).toBe(true);
    }
    expect(windows.find((w) => w.titles.includes('Gap'))).toMatchObject({
      startMin: min('12:30'),
      endMin: min('14:30'),
    });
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

  it('moves a shift to its slot\'s shift-lead setting, unless it was set by hand', () => {
    const setup = buildCoverageWindows([], [{ ...evening, needsShiftLead: false }], [], THU, THU);
    expect(planShiftSync(setup, [shift({ needs_shift_lead: true })]).leads).toEqual([
      { shiftId: 's1', needsShiftLead: false },
    ]);
    // Staffed and locked shifts follow too: only the board's warning changes.
    expect(
      planShiftSync(setup, [shift({ needs_shift_lead: true, sync_locked: true, assignmentCount: 2 })]).leads
    ).toHaveLength(1);
    expect(planShiftSync(setup, [shift({ needs_shift_lead: false })]).leads).toEqual([]);
    expect(
      planShiftSync(windows(), [shift({ needs_shift_lead: false, needs_shift_lead_manual: true })]).leads
    ).toEqual([]);
  });

  it('leaves the shift-lead setting alone on a shift with no slot', () => {
    const padded = buildCoverageWindows([session(9, '16:00', '18:00')], [], [], THU, THU);
    expect(planShiftSync(padded, [shift({ needs_shift_lead: false })]).leads).toEqual([]);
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

  it('turns two Momence shifts under one slot into the slot shift, cancelling the other', () => {
    const day = slot({ id: 'd', label: 'Day', startsAt: '09:00', endsAt: '17:00' });
    const windows = buildCoverageWindows(
      [session(1, '10:00', '11:00'), session(2, '15:00', '16:00')],
      [day],
      [],
      THU,
      THU
    );
    const old = [
      shift({ id: 'a', starts_at: '08:30', ends_at: '11:30', momence_session_ids: [{ type: 'session', id: 1 }] }),
      shift({ id: 'b', starts_at: '13:30', ends_at: '16:30', momence_session_ids: [{ type: 'session', id: 2 }] }),
    ];
    const plan = planShiftSync(windows, old);
    expect(plan.create).toEqual([]);
    expect(plan.update.map((u) => [u.shiftId, u.startsAt, u.endsAt, u.label])).toEqual([['a', '09:00', '17:00', 'Day']]);
    expect(plan.cancel).toEqual([{ shiftId: 'b', reason: 'Covered by the Day shift slot' }]);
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

describe('the shift-lead setting on a slot', () => {
  const input = { dayOfWeek: 4, label: 'Set-up', startsAt: '06:00', endsAt: '08:00' };

  it('needs a lead unless told otherwise', () => {
    expect(parseShiftSlotInput(input)).toMatchObject({ needsShiftLead: true });
    expect(parseShiftSlotInput({ ...input, needsShiftLead: false })).toMatchObject({ needsShiftLead: false });
    expect(parseShiftSlotInput({ ...input, needsShiftLead: 'no' })).toBe('needsShiftLead must be true or false');
  });

  it('is described only when no lead is needed', () => {
    expect(describeShiftSlot(slot({}))).not.toContain('shift lead');
    expect(describeShiftSlot(slot({ needsShiftLead: false }))).toContain('needs 2, no shift lead needed');
  });
});

describe('never double-cover', () => {
  const base = {
    shift_date: THU,
    source: 'momence' as const,
    sync_locked: false,
    status: 'active' as const,
    sync_flag: null,
    is_draft: false,
    assignmentCount: 0,
    notes: null,
    sessions_start_at: null,
    sessions_end_at: null,
    staff_needed: 2,
  };
  // A slot ending at 4pm, and a Momence session just after it: its padded
  // window is trimmed to start at 4pm, ending 5:30pm.
  const morning = slot({ id: 'm', label: 'Day', startsAt: '10:00', endsAt: '16:00' });
  const windows = () =>
    buildCoverageWindows([session(1, '16:00', '17:00')], [morning], [], THU, THU);

  it('does not create a shift inside one that stays on the board', () => {
    expect(windows().map((w) => [w.label, w.startMin, w.endMin])).toContainEqual([
      'Evening',
      min('16:00'),
      min('17:30'),
    ]);
    // An existing 11:30–5:30 shift from another slot already covers 4–5:30.
    const wide = {
      ...base,
      id: 'wide',
      starts_at: '11:30',
      ends_at: '17:30',
      momence_session_ids: [{ type: 'slot', id: `other@${THU}` }],
      assignmentCount: 2,
      label: 'Wide',
    };
    const plan = planShiftSync(windows(), [wide]);
    expect(plan.create.map((w) => w.label)).toEqual(['Day']);
  });

  it('still creates it when the covering shift is being cancelled this run', () => {
    const doomed = {
      ...base,
      id: 'doomed',
      starts_at: '11:30',
      ends_at: '17:30',
      momence_session_ids: [{ type: 'slot', id: `gone@${THU}` }],
      label: 'Old',
    };
    const plan = planShiftSync(windows(), [doomed]);
    expect(plan.cancel.map((c) => c.shiftId)).toEqual(['doomed']);
    expect(plan.create.map((w) => [w.startMin, w.endMin])).toContainEqual([min('16:00'), min('17:30')]);
  });

  it('still creates it when an existing shift only grazes it', () => {
    const grazing = {
      ...base,
      id: 'graze',
      starts_at: '12:00',
      ends_at: '16:30',
      source: 'manual' as const,
      momence_session_ids: [],
      label: 'Manual',
    };
    // 30 of 90 minutes overlap: less than half — but a manual overlap suppresses as before.
    const plan = planShiftSync(windows(), [{ ...grazing, source: 'momence', momence_session_ids: [{ type: 'slot', id: `x@${THU}` }], assignmentCount: 1 }]);
    expect(plan.create.map((w) => [w.startMin, w.endMin])).toContainEqual([min('16:00'), min('17:30')]);
  });
});

describe('reviving shifts the sync cancelled', () => {
  const cancelledEvening = {
    id: 'old',
    shift_date: THU,
    starts_at: '14:30',
    ends_at: '20:30',
    source: 'momence' as const,
    momence_session_ids: [{ type: 'hours', id: `h@${THU}#0` }],
    sync_locked: false,
    status: 'cancelled' as const,
    sync_flag: null,
    is_draft: false,
    assignmentCount: 0,
    notes: 'Opening hours removed',
    sessions_start_at: null,
    sessions_end_at: null,
    staff_needed: 2,
    label: 'Evening',
  };
  const evening = slot({ id: 'e', label: 'Evening', startsAt: '14:30', endsAt: '20:30' });

  it('brings back a cancelled shift a new slot takes over', () => {
    const plan = planShiftSync(buildCoverageWindows([], [evening], [], THU, THU), [cancelledEvening]);
    expect(plan.create).toEqual([]);
    expect(plan.update).toEqual([expect.objectContaining({ shiftId: 'old', revive: true })]);
  });

  it('revives even when nothing else about the shift changed', () => {
    const already = {
      ...cancelledEvening,
      momence_session_ids: [{ type: 'slot', id: `e@${THU}` }],
      notes: null,
    };
    const plan = planShiftSync(buildCoverageWindows([], [evening], [], THU, THU), [already]);
    expect(plan.update).toEqual([expect.objectContaining({ shiftId: 'old', revive: true })]);
  });

  it('leaves a shift cancelled by hand alone', () => {
    const plan = planShiftSync(buildCoverageWindows([], [evening], [], THU, THU), [
      { ...cancelledEvening, sync_locked: true },
    ]);
    expect(plan.update).toEqual([]);
  });

  it('prefers the live shift over a cancelled one at the same time', () => {
    const live = { ...cancelledEvening, id: 'live', status: 'active' as const, notes: null };
    const plan = planShiftSync(buildCoverageWindows([], [evening], [], THU, THU), [cancelledEvening, live]);
    expect(plan.update.map((u) => u.shiftId)).toEqual(['live']);
    expect(plan.update[0].revive).toBeUndefined();
  });
});

describe('clearing a duplicate already on the board', () => {
  const shiftBase = {
    shift_date: THU,
    source: 'momence' as const,
    sync_locked: false,
    status: 'active' as const,
    sync_flag: null,
    is_draft: false,
    notes: null,
    sessions_start_at: null,
    sessions_end_at: null,
    staff_needed: 2,
  };
  const day = slot({ id: 'm', label: 'Day', startsAt: '10:00', endsAt: '16:00' });
  const windows = () => buildCoverageWindows([session(1, '16:00', '17:00')], [day], [], THU, THU);
  const wide = {
    ...shiftBase,
    id: 'wide',
    starts_at: '11:30',
    ends_at: '17:30',
    momence_session_ids: [{ type: 'slot', id: `other@${THU}` }],
    assignmentCount: 2,
    label: 'Wide',
  };
  const dup = {
    ...shiftBase,
    id: 'dup',
    starts_at: '16:00',
    ends_at: '17:30',
    momence_session_ids: [{ type: 'session', id: 1 }],
    assignmentCount: 0,
    label: 'Evening',
  };

  it('cancels the unstaffed 4–5:30 shift inside the 11:30–5:30 one', () => {
    const plan = planShiftSync(windows(), [wide, dup]);
    expect(plan.cancel).toContainEqual({ shiftId: 'dup', reason: 'Already covered by another shift' });
    expect(plan.update.map((u) => u.shiftId)).not.toContain('dup');
  });

  it('keeps it when someone is on it', () => {
    const plan = planShiftSync(windows(), [wide, { ...dup, assignmentCount: 1 }]);
    expect(plan.cancel.map((c) => c.shiftId)).not.toContain('dup');
  });
});
