import { DEFAULT_DUTY_CATALOG, type DutyTraining } from '@pyre/schedule-core';
import { describe, expect, it, vi } from 'vitest';
import type {
  HoursChangeRequestRow,
  PyreAgentActionRow,
  ShiftAssignmentRow,
  ShiftRequestRow,
  SubRequestRow,
  SubSwapOfferRow,
  TimeOffRow,
} from '@/lib/db';

vi.mock('@/lib/db', () => ({ getDb: () => null }));

const { replayAction } = await import('./actions');
const { replayAll } = await import('./opening-hours');
const {
  HOURS_CHANGES_API,
  planAvailabilityChanges,
  planCrewChanges,
  planRequestDecisions,
  SHIFT_ASSIGNMENTS_API,
  SHIFT_REQUESTS_API,
  SHIFT_SUB_API,
  SHIFT_SWAP_API,
  STAFF_PREFS_API,
  TIME_OFF_API,
} = await import('./schedule-edits');
type CrewContext = import('./schedule-edits').CrewContext;
type DecisionContext = import('./schedule-edits').DecisionContext;
type AvailabilityContext = import('./schedule-edits').AvailabilityContext;
type EditShift = import('./schedule-edits').EditShift;
type RosterRow = import('./schedule-reads').RosterRow;
type ScheduleViewer = import('./schedule-reads').ScheduleViewer;
type ApplyStep = import('./types').ApplyStep;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const person = (n: number, name: string, extra: Partial<RosterRow> = {}): RosterRow => ({
  id: id(n),
  display_name: name,
  email: `${name.split(' ')[0].toLowerCase()}@pyre.test`,
  active: true,
  is_founder: false,
  is_shift_lead: false,
  pay_rate: null,
  target_hours_per_week: null,
  min_shifts_per_week: null,
  preferred_shifts_per_week: null,
  max_shifts_per_week: null,
  scheduling_notes: null,
  ...extra,
});

const SAM = person(1, 'Sam Staff');
const CASEY = person(2, 'Casey Crew');
const MORGAN = person(3, 'Morgan Manager');
const GONE = person(4, 'Gale Gone', { active: false });
const STAFF = [SAM, CASEY, MORGAN, GONE];

const viewer = (self: RosterRow | null, canManage: boolean): ScheduleViewer => ({
  selfId: self?.id ?? null,
  canManage,
  canViewAllHours: canManage,
  canViewPay: false,
  canViewChanges: false,
});
const MANAGER = viewer(MORGAN, true);

const shift = (n: number, extra: Partial<EditShift> = {}): EditShift => ({
  id: id(100 + n),
  shift_date: '2099-01-08',
  label: 'Morning',
  starts_at: '09:00:00',
  ends_at: '13:00:00',
  sessions_start_at: null,
  sessions_end_at: null,
  status: 'active',
  is_draft: false,
  ...extra,
});

const assignment = (
  n: number,
  on: EditShift,
  who: RosterRow,
  extra: Partial<ShiftAssignmentRow> = {}
): ShiftAssignmentRow => ({
  id: id(200 + n),
  shift_id: on.id,
  staff_id: who.id,
  starts_at: '09:00:00',
  ends_at: '13:00:00',
  duties: [],
  notes: null,
  proposal_id: null,
  is_draft: false,
  created_at: '2099-01-01T00:00:00Z',
  updated_at: '2099-01-01T00:00:00Z',
  ...extra,
});

const CATALOG = DEFAULT_DUTY_CATALOG;
const [DUTY, OTHER_DUTY] = CATALOG.filter((d) => d.phase !== 'off_shift' && !d.archived);

const crew = (extra: Partial<CrewContext> = {}): CrewContext => {
  const morning = shift(1);
  return {
    staff: STAFF,
    shifts: [morning],
    assignments: [assignment(1, morning, SAM, { duties: [DUTY.key] })],
    catalog: CATALOG,
    training: new Map() as DutyTraining,
    timeOff: [],
    buffers: undefined,
    ...extra,
  };
};
const MORNING = id(101);

const plan = <T extends { ok: boolean }>(checked: T) => {
  if (!checked.ok) throw new Error((checked as unknown as { error: string }).error);
  return (checked as unknown as { proposal: import('./schedule-edits').Plan }).proposal;
};

describe('planCrewChanges', () => {
  it('adds someone with the shift hours and the duties named by label or key', () => {
    const proposal = plan(
      planCrewChanges(crew(), MANAGER, {
        changes: [
          { op: 'add', shiftId: MORNING, person: 'casey', duties: [DUTY.label.toUpperCase()] },
        ],
      })
    );
    expect(proposal.steps).toEqual([
      {
        method: 'POST',
        path: SHIFT_ASSIGNMENTS_API,
        body: {
          shiftId: MORNING,
          staffId: CASEY.id,
          startsAt: '09:00',
          endsAt: '13:00',
          duties: [DUTY.key],
        },
      },
    ]);
    expect(proposal.summary).toContain('Add Casey Crew to Thu 2099-01-08 · Morning (9am–1pm)');
    expect(proposal.summary).toContain(DUTY.label);
    expect(proposal.target.href).toContain('2099-01-0');
  });

  it('warns when the hours overlap their time off, without refusing', () => {
    const timeOff = [
      {
        id: id(900),
        staff_id: CASEY.id,
        kind: 'range',
        start_date: '2099-01-08',
        end_date: '2099-01-08',
        days_of_week: [],
        starts_at: null,
        ends_at: null,
        note: null,
        is_emergency: false,
        created_by: 'staff',
      } as unknown as TimeOffRow,
    ];
    const proposal = plan(
      planCrewChanges(crew({ timeOff }), MANAGER, {
        changes: [{ op: 'add', shiftId: MORNING, person: 'Casey Crew' }],
      })
    );
    expect(proposal.details[0]).toContain('Heads up: Casey Crew has time off');
  });

  it('refuses adding someone already on, off the roster, or onto a draft or cancelled shift', () => {
    const add = (ctx: CrewContext, who: string) =>
      planCrewChanges(ctx, MANAGER, { changes: [{ op: 'add', shiftId: MORNING, person: who }] });
    expect(add(crew(), 'Sam')).toMatchObject({
      ok: false,
      error: expect.stringContaining('already on'),
    });
    expect(add(crew(), 'Gale')).toMatchObject({
      ok: false,
      error: expect.stringContaining('no longer on the active roster'),
    });
    expect(add(crew({ shifts: [shift(1, { is_draft: true })] }), 'Casey')).toMatchObject({
      ok: false,
      error: expect.stringContaining('still a draft'),
    });
    expect(add(crew({ shifts: [shift(1, { status: 'cancelled' })] }), 'Casey')).toMatchObject({
      ok: false,
      error: expect.stringContaining('cancelled'),
    });
    expect(add(crew(), 'Nobody')).toMatchObject({ ok: false });
    expect(
      planCrewChanges(crew(), MANAGER, { changes: [{ op: 'add', shiftId: 'x', person: 'Casey' }] })
    ).toMatchObject({ ok: false, error: expect.stringContaining('shift id from get_shifts') });
  });

  it('refuses a duty someone is not trained on', () => {
    const trained = CATALOG.map((d) => (d.key === DUTY.key ? { ...d, requiresTraining: true } : d));
    const checked = planCrewChanges(crew({ catalog: trained }), MANAGER, {
      changes: [{ op: 'add', shiftId: MORNING, person: 'Casey', duties: [DUTY.key] }],
    });
    expect(checked).toMatchObject({ ok: false, error: expect.stringContaining("isn't trained") });
  });

  it('updates only what changes, and says what it was', () => {
    const proposal = plan(
      planCrewChanges(crew(), MANAGER, {
        changes: [
          {
            op: 'update',
            shiftId: MORNING,
            person: 'Sam',
            endsAt: '14:00',
            duties: [DUTY.key, OTHER_DUTY.key],
          },
        ],
      })
    );
    const [step] = proposal.steps;
    expect(step.method).toBe('PATCH');
    expect(step.body).toMatchObject({ id: id(201), endsAt: '14:00' });
    expect(step.body).not.toHaveProperty('startsAt');
    expect((step.body.duties as string[]).sort()).toEqual([DUTY.key, OTHER_DUTY.key].sort());
    expect(proposal.details[0]).toContain('hours 9am–2pm (was 9am–1pm)');

    expect(
      planCrewChanges(crew(), MANAGER, {
        changes: [{ op: 'update', shiftId: MORNING, person: 'Sam', duties: [DUTY.key] }],
      })
    ).toMatchObject({ ok: false, error: expect.stringContaining('would not change anything') });
  });

  it('removes by assignment id, and never touches a draft assignment', () => {
    const proposal = plan(
      planCrewChanges(crew(), MANAGER, {
        changes: [{ op: 'remove', shiftId: MORNING, person: 'Sam' }],
      })
    );
    expect(proposal.steps).toEqual([
      { method: 'DELETE', path: SHIFT_ASSIGNMENTS_API, query: { id: id(201) }, body: {} },
    ]);

    const morning = shift(1);
    const drafted = crew({ assignments: [assignment(1, morning, SAM, { is_draft: true })] });
    expect(
      planCrewChanges(drafted, MANAGER, {
        changes: [{ op: 'remove', shiftId: MORNING, person: 'Sam' }],
      })
    ).toMatchObject({ ok: false, error: expect.stringContaining('open draft') });
    expect(
      planCrewChanges(crew(), MANAGER, {
        changes: [{ op: 'remove', shiftId: MORNING, person: 'Casey' }],
      })
    ).toMatchObject({ ok: false, error: expect.stringContaining('is not on') });
  });

  it('replaces someone: the other goes on with their hours and duties, then they come off', () => {
    const proposal = plan(
      planCrewChanges(crew(), MANAGER, {
        changes: [{ op: 'replace', shiftId: MORNING, person: 'Sam', with: 'Casey' }],
      })
    );
    expect(proposal.steps).toEqual([
      {
        method: 'POST',
        path: SHIFT_ASSIGNMENTS_API,
        body: {
          shiftId: MORNING,
          staffId: CASEY.id,
          startsAt: '09:00',
          endsAt: '13:00',
          duties: [DUTY.key],
        },
      },
      {
        method: 'DELETE',
        path: SHIFT_ASSIGNMENTS_API,
        query: { id: id(201) },
        body: {},
        after: 0,
      },
    ]);
    expect(proposal.summary).toContain('Replace Sam Staff with Casey Crew');
  });

  it('refuses the same person on the same shift twice in one proposal', () => {
    expect(
      planCrewChanges(crew(), MANAGER, {
        changes: [
          { op: 'remove', shiftId: MORNING, person: 'Sam' },
          { op: 'update', shiftId: MORNING, person: 'Sam', endsAt: '12:00' },
        ],
      })
    ).toMatchObject({ ok: false, error: expect.stringContaining('changed twice') });
  });
});

describe('replaying a crew change', () => {
  const steps: ApplyStep[] = [
    { method: 'POST', path: SHIFT_ASSIGNMENTS_API, body: {} },
    { method: 'DELETE', path: SHIFT_ASSIGNMENTS_API, query: { id: id(201) }, body: {}, after: 0 },
  ];

  it('leaves someone on when their replacement could not be added', async () => {
    const calls: string[] = [];
    const outcome = await replayAll(steps, async (step) => {
      calls.push(step.method);
      return { status: 400, body: { error: 'Already assigned to this shift' } };
    });
    expect(calls).toEqual(['POST']);
    expect(outcome).toEqual({ ok: false, error: 'Already assigned to this shift' });
  });

  it('takes them off once the replacement is on, also on a second Apply', async () => {
    const calls: string[] = [];
    const run = async (step: ApplyStep) => {
      calls.push(step.method);
      return { status: 200, body: {} };
    };
    expect(await replayAll(steps, run)).toMatchObject({ ok: true, failed: 0 });
    expect(calls).toEqual(['POST', 'DELETE']);
    calls.length = 0;
    expect(await replayAll(steps, run, { done: new Set([0]) })).toMatchObject({ ok: true });
    expect(calls).toEqual(['DELETE']);
  });

  it('only replays the routes of its own kind', async () => {
    const row = (kind: string, path: string) =>
      ({
        id: 'action-1',
        kind,
        summary: 'A change',
        request: { steps: [{ method: 'PATCH', path, body: { id: id(1) } }] },
      }) as unknown as PyreAgentActionRow;
    const db = {
      from: () => ({ update: () => ({ eq: async () => ({ error: null }) }) }),
    } as never;
    const run = vi.fn(async () => ({ status: 200, body: {} }));
    expect(
      await replayAction(db, row('schedule_availability.change', SHIFT_ASSIGNMENTS_API), run)
    ).toMatchObject({ ok: false });
    expect(
      await replayAction(db, row('schedule_request.decide', STAFF_PREFS_API), run)
    ).toMatchObject({ ok: false });
    expect(run).not.toHaveBeenCalled();
    expect(
      await replayAction(db, row('schedule_crew.change', SHIFT_ASSIGNMENTS_API), run)
    ).toMatchObject({ ok: true, warning: null });
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('planRequestDecisions', () => {
  const morning = shift(1);
  const evening = shift(2, { label: 'Evening', starts_at: '16:00:00', ends_at: '20:00:00' });
  const shiftRequest = {
    id: id(301),
    shift_id: morning.id,
    staff_id: SAM.id,
    status: 'pending',
    requested_starts_at: '09:00:00',
    requested_ends_at: '12:00:00',
  } as ShiftRequestRow;
  const hoursChange = {
    id: id(302),
    shift_id: morning.id,
    staff_id: SAM.id,
    status: 'pending',
    from_starts_at: '09:00:00',
    from_ends_at: '13:00:00',
    requested_starts_at: '09:00:00',
    requested_ends_at: '14:00:00',
  } as HoursChangeRequestRow;
  const sub = {
    id: id(303),
    shift_id: morning.id,
    requester_staff_id: SAM.id,
    starts_at: '09:00:00',
    ends_at: '13:00:00',
    status: 'open',
  } as SubRequestRow;
  const offer = {
    id: id(304),
    sub_request_id: sub.id,
    offerer_staff_id: CASEY.id,
    offered_shift_id: evening.id,
    starts_at: '16:00:00',
    ends_at: '20:00:00',
    status: 'pending',
  } as SubSwapOfferRow;
  const ctx = (extra: Partial<DecisionContext> = {}): DecisionContext => ({
    staff: STAFF,
    shifts: [morning, evening],
    shiftRequests: [shiftRequest],
    hoursChanges: [hoursChange],
    subRequests: [sub],
    swapOffers: [offer],
    selfShiftIds: new Set(),
    today: '2099-01-01',
    ...extra,
  });
  const decide = (who: ScheduleViewer, decision: Record<string, unknown>, context = ctx()) =>
    planRequestDecisions(context, who, { decisions: [decision] });

  it('lets a manager approve and deny, with the note the requester is sent', () => {
    const proposal = plan(
      planRequestDecisions(ctx(), MANAGER, {
        decisions: [
          { type: 'shift', id: shiftRequest.id, action: 'approve' },
          { type: 'hours', id: hoursChange.id, action: 'deny', note: 'We close at one' },
        ],
      })
    );
    expect(proposal.steps).toEqual([
      {
        method: 'PATCH',
        path: SHIFT_REQUESTS_API,
        body: { id: shiftRequest.id, action: 'approve' },
      },
      {
        method: 'PATCH',
        path: HOURS_CHANGES_API,
        body: { id: hoursChange.id, action: 'deny', note: 'We close at one' },
      },
    ]);
    expect(proposal.summary).toBe('2 schedule request decisions');
    expect(proposal.details[0]).toContain("Approve Sam Staff's request to work");
    expect(proposal.details[1]).toContain('9am–1pm to 9am–2pm');
    expect(proposal.details[1]).toContain('We close at one');
  });

  it('keeps approving to managers, and other people’s asks out of sight', () => {
    expect(
      decide(viewer(SAM, false), { type: 'shift', id: shiftRequest.id, action: 'approve' })
    ).toMatchObject({ ok: false, error: expect.stringContaining('only a schedule manager') });
    expect(
      decide(viewer(CASEY, false), { type: 'hours', id: hoursChange.id, action: 'withdraw' })
    ).toMatchObject({ ok: false, error: expect.stringContaining('no hours change with that id') });
  });

  it('lets someone withdraw their own ask', () => {
    const proposal = plan(
      decide(viewer(SAM, false), { type: 'shift', id: shiftRequest.id, action: 'withdraw' })
    );
    expect(proposal.steps).toEqual([
      { method: 'DELETE', path: SHIFT_REQUESTS_API, query: { id: shiftRequest.id }, body: {} },
    ]);
    expect(proposal.summary).toContain('Withdraw your request to work');
  });

  it('refuses a request that was already decided, or an approval onto a cancelled shift', () => {
    expect(
      decide(
        MANAGER,
        { type: 'shift', id: shiftRequest.id, action: 'approve' },
        ctx({ shiftRequests: [{ ...shiftRequest, status: 'denied' }] })
      )
    ).toMatchObject({ ok: false, error: expect.stringContaining('already denied') });
    expect(
      decide(
        MANAGER,
        { type: 'shift', id: shiftRequest.id, action: 'approve' },
        ctx({ shifts: [{ ...morning, status: 'cancelled' }, evening] })
      )
    ).toMatchObject({ ok: false, error: expect.stringContaining('cancelled') });
  });

  it('lets a teammate take an open sub, but not their own or a shift they are on', () => {
    const proposal = plan(
      decide(viewer(CASEY, false), { type: 'sub', id: sub.id, action: 'claim' })
    );
    expect(proposal.steps).toEqual([
      { method: 'PATCH', path: SHIFT_SUB_API, body: { id: sub.id, action: 'claim' } },
    ]);
    expect(proposal.summary).toContain("Take Sam Staff's shift yourself");

    expect(decide(viewer(SAM, false), { type: 'sub', id: sub.id, action: 'claim' })).toMatchObject({
      ok: false,
      error: expect.stringContaining('their own sub request'),
    });
    expect(
      decide(
        viewer(CASEY, false),
        { type: 'sub', id: sub.id, action: 'claim' },
        ctx({ selfShiftIds: new Set([morning.id]) })
      )
    ).toMatchObject({ ok: false, error: expect.stringContaining('already on that shift') });
    expect(
      decide(
        viewer(CASEY, false),
        { type: 'sub', id: sub.id, action: 'claim' },
        ctx({ today: '2099-02-01' })
      )
    ).toMatchObject({ ok: false, error: expect.stringContaining('in the past') });
  });

  it('lets the requester or a manager cancel a sub request, nobody else', () => {
    for (const who of [viewer(SAM, false), MANAGER]) {
      expect(plan(decide(who, { type: 'sub', id: sub.id, action: 'cancel' })).steps).toEqual([
        { method: 'DELETE', path: SHIFT_SUB_API, query: { id: sub.id }, body: {} },
      ]);
    }
    expect(
      decide(viewer(CASEY, false), { type: 'sub', id: sub.id, action: 'cancel' })
    ).toMatchObject({ ok: false });
  });

  it('holds each swap action to the person the board gives it to', () => {
    const swap = (who: ScheduleViewer, action: string) =>
      decide(who, { type: 'swap', id: offer.id, action });
    expect(plan(swap(viewer(SAM, false), 'accept')).steps).toEqual([
      { method: 'PATCH', path: SHIFT_SWAP_API, body: { id: offer.id, action: 'accept' } },
    ]);
    expect(swap(MANAGER, 'accept')).toMatchObject({ ok: false });
    expect(swap(MANAGER, 'decline').ok).toBe(true);
    expect(swap(viewer(CASEY, false), 'decline')).toMatchObject({ ok: false });
    expect(swap(viewer(CASEY, false), 'withdraw').ok).toBe(true);
    expect(swap(viewer(SAM, false), 'withdraw')).toMatchObject({ ok: false });
    // Someone who is neither party does not learn the offer exists.
    expect(swap(viewer(GONE, false), 'decline')).toMatchObject({
      ok: false,
      error: expect.stringContaining('no swap offer with that id'),
    });
  });

  it('refuses an unknown type, action or id', () => {
    expect(decide(MANAGER, { type: 'time_off', id: sub.id, action: 'approve' }).ok).toBe(false);
    expect(decide(MANAGER, { type: 'sub', id: sub.id, action: 'approve' }).ok).toBe(false);
    expect(decide(MANAGER, { type: 'sub', id: 'nope', action: 'cancel' }).ok).toBe(false);
    expect(planRequestDecisions(ctx(), MANAGER, { decisions: [] }).ok).toBe(false);
  });
});

describe('planAvailabilityChanges', () => {
  const entry = {
    id: id(401),
    staff_id: SAM.id,
    kind: 'range',
    start_date: '2099-01-08',
    end_date: '2099-01-09',
    days_of_week: [],
    starts_at: null,
    ends_at: null,
    note: null,
    is_emergency: false,
    created_by: 'staff',
  } as unknown as TimeOffRow;
  const ctx = (extra: Partial<AvailabilityContext> = {}): AvailabilityContext => ({
    staff: STAFF,
    timeOff: [entry],
    subLinked: new Set(),
    ...extra,
  });
  const change = (who: ScheduleViewer, c: Record<string, unknown>, context = ctx()) =>
    planAvailabilityChanges(context, who, { changes: [c] });

  it('enters a day off for the asker, all day unless times are given', () => {
    const proposal = plan(
      change(viewer(SAM, false), { op: 'addTimeOff', startDate: '2099-02-03', note: 'Dentist' })
    );
    expect(proposal.steps).toEqual([
      {
        method: 'POST',
        path: TIME_OFF_API,
        body: {
          staffId: SAM.id,
          kind: 'range',
          startDate: '2099-02-03',
          endDate: null,
          startsAt: null,
          endsAt: null,
          note: 'Dentist',
          emergency: false,
        },
      },
    ]);
    expect(proposal.summary).toContain('Time off for Sam Staff: 2099-02-03–2099-02-03');
    expect(proposal.target.href).toBe('/admin/schedule/availability');
  });

  it('enters a weekly pattern from weekday names', () => {
    const proposal = plan(
      change(viewer(SAM, false), {
        op: 'addTimeOff',
        daysOfWeek: ['Tuesday', 'thu'],
        startsAt: '09:00',
        endsAt: '12:00',
      })
    );
    expect(proposal.steps[0].body).toMatchObject({ kind: 'recurring', daysOfWeek: [2, 4] });
    expect(proposal.summary).toContain('weekly on Tue, Thu (09:00–12:00)');
  });

  it('keeps other people’s time off and preferences to managers', () => {
    expect(
      change(viewer(SAM, false), { op: 'addTimeOff', person: 'Casey', startDate: '2099-02-03' })
    ).toMatchObject({ ok: false, error: expect.stringContaining('only schedule managers') });
    expect(change(viewer(CASEY, false), { op: 'removeTimeOff', id: entry.id })).toMatchObject({
      ok: false,
      error: expect.stringContaining('no time off entry'),
    });
    expect(
      change(viewer(SAM, false), { op: 'setPreferences', person: 'Casey', targetHours: 20 })
    ).toMatchObject({ ok: false });
    expect(
      plan(change(MANAGER, { op: 'addTimeOff', person: 'Casey', startDate: '2099-02-03' })).steps[0]
        .body
    ).toMatchObject({ staffId: CASEY.id });
    expect(change(viewer(null, false), { op: 'addTimeOff', startDate: '2099-02-03' }).ok).toBe(
      false
    );
  });

  it('changes only what is given on an existing entry, and refuses a no-op', () => {
    const proposal = plan(
      change(viewer(SAM, false), { op: 'updateTimeOff', id: entry.id, endDate: '2099-01-10' })
    );
    expect(proposal.steps[0]).toMatchObject({
      method: 'PATCH',
      path: TIME_OFF_API,
      body: {
        id: entry.id,
        staffId: SAM.id,
        kind: 'range',
        startDate: '2099-01-08',
        endDate: '2099-01-10',
      },
    });
    expect(proposal.summary).toContain('(was 2099-01-08–2099-01-09)');
    expect(
      change(viewer(SAM, false), { op: 'updateTimeOff', id: entry.id, endDate: '2099-01-09' })
    ).toMatchObject({ ok: false, error: expect.stringContaining('would not change') });
  });

  it('removes an entry, unless an open sub request brought it in', () => {
    expect(plan(change(viewer(SAM, false), { op: 'removeTimeOff', id: entry.id })).steps).toEqual([
      { method: 'DELETE', path: TIME_OFF_API, query: { id: entry.id }, body: {} },
    ]);
    expect(
      change(
        viewer(SAM, false),
        { op: 'removeTimeOff', id: entry.id },
        ctx({ subLinked: new Set([entry.id]) })
      )
    ).toMatchObject({ ok: false, error: expect.stringContaining('cancel the sub request') });
  });

  it('sets preferences, sending only what changes', () => {
    const sam = { ...SAM, target_hours_per_week: 20, max_shifts_per_week: 4 };
    const context = ctx({ staff: [sam, CASEY, MORGAN] });
    const proposal = plan(
      change(
        viewer(sam, false),
        { op: 'setPreferences', targetHours: 20, maxShifts: 3, schedulingNotes: 'No Sundays' },
        context
      )
    );
    expect(proposal.steps).toEqual([
      {
        method: 'PATCH',
        path: STAFF_PREFS_API,
        body: { id: sam.id, maxShifts: 3, schedulingNotes: 'No Sundays' },
      },
    ]);
    expect(proposal.summary).toContain('maximum shifts per week: 3 (was 4)');
    expect(
      change(viewer(sam, false), { op: 'setPreferences', targetHours: 20 }, context)
    ).toMatchObject({ ok: false, error: expect.stringContaining('would not change') });
    expect(
      change(viewer(sam, false), { op: 'setPreferences', minShifts: 6 }, context)
    ).toMatchObject({ ok: false, error: expect.stringContaining('minimum ≤ preferred ≤ maximum') });
  });
});
