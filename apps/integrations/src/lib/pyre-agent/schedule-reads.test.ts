// Pyre Agent's schedule reads: each slice shows the person what the
// dashboard would — everyone's for the manage side, their own (plus what is
// public on the board) for everyone else, pay only with timesheet access.
// The shaping is pure, so these pin the visibility rules without a database.

import type {
  DutyAssignmentRow,
  DutyCatalog,
  HoursChangeRequestRow,
  ShiftAssignmentRow,
  ShiftRequestRow,
  StaffStipendRow,
  SubRequestRow,
  SubSwapOfferRow,
  TimeOffRow,
} from '@pyre/schedule-core';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/schedule/duties', () => ({
  loadDutyCatalog: async () => [],
  loadDutyTrainingRows: async () => [],
}));
vi.mock('@/lib/schedule/pay-schedule', () => ({ getPaySchedule: async () => null }));

const {
  findPeople,
  resolvePerson,
  resolveWindow,
  shapeAvailability,
  shapeChanges,
  shapeDuties,
  shapeRequests,
  shapeTimesheet,
  timeOffOverlaps,
  viewerFor,
} = await import('./schedule-reads');

type Roster = Parameters<typeof viewerFor>[1][number];

function person(id: string, display_name: string, extra: Partial<Roster> = {}): Roster {
  return {
    id,
    display_name,
    email: `${id}@pyresauna.com`,
    active: true,
    is_founder: false,
    is_shift_lead: false,
    pay_rate: 20,
    target_hours_per_week: 20,
    min_shifts_per_week: 2,
    preferred_shifts_per_week: 3,
    max_shifts_per_week: 4,
    scheduling_notes: `${display_name} prefers mornings`,
    ...extra,
  };
}

const STAFF: Roster[] = [
  person('sam', 'Sam Lee'),
  person('wes', 'Wes Moon', { pay_rate: 25 }),
  person('ana', 'Ana Ruiz', { is_founder: true, pay_rate: 0 }),
];

const EMPLOYEE = viewerFor(
  { isAdmin: false, pages: ['/admin/schedule'] },
  STAFF,
  'Sam@PyreSauna.com'
);
const MANAGER = viewerFor(
  { isAdmin: false, pages: ['schedule:manage'] },
  STAFF,
  'ana@pyresauna.com'
);
const ACCOUNTANT = viewerFor({ isAdmin: false, pages: ['schedule:timesheet'] }, STAFF, 'x@y.co');
const ADMIN = viewerFor({ isAdmin: true, pages: ['/admin/schedule'] }, STAFF, 'ana@pyresauna.com');

const T = '2026-11-20T12:00:00Z';
const SHIFT = {
  id: 'shift-sat',
  shift_date: '2026-12-05',
  label: 'Evening',
  starts_at: '16:00:00',
  ends_at: '21:00:00',
  status: 'active' as const,
};
const OTHER_SHIFT = { ...SHIFT, id: 'shift-tue', shift_date: '2026-12-01', label: 'Morning' };
const CATALOG: DutyCatalog = [
  {
    key: 'plunge_care',
    label: 'Plunge Care',
    detail: null,
    phase: 'off_shift',
    side: null,
    sessionDefault: null,
    sopSlug: 'plunge-care',
    days: [2],
    sortOrder: 1,
    requiresTraining: true,
    archived: false,
  },
  {
    key: 'host',
    label: 'Host',
    detail: null,
    phase: 'session',
    side: null,
    sessionDefault: null,
    sopSlug: null,
    days: null,
    sortOrder: 2,
    requiresTraining: false,
    archived: false,
  },
  {
    key: 'old',
    label: 'Old duty',
    detail: null,
    phase: 'session',
    side: null,
    sessionDefault: null,
    sopSlug: null,
    days: null,
    sortOrder: 3,
    requiresTraining: false,
    archived: true,
  },
];

function shiftRequest(staff_id: string, status: ShiftRequestRow['status']): ShiftRequestRow {
  return {
    id: `req-${staff_id}-${status}`,
    shift_id: SHIFT.id,
    staff_id,
    status,
    requested_starts_at: '16:00:00',
    requested_ends_at: '21:00:00',
    note: `${staff_id} would love it`,
    decided_by: status === 'pending' ? null : 'ana@pyresauna.com',
    decided_at: status === 'pending' ? null : T,
    decision_note: status === 'denied' ? 'Already full' : null,
    created_at: T,
    updated_at: T,
  };
}

function sub(
  requester: string,
  status: SubRequestRow['status'],
  claimer: string | null = null
): SubRequestRow {
  return {
    id: `sub-${requester}-${status}`,
    shift_id: SHIFT.id,
    requester_staff_id: requester,
    starts_at: '16:00:00',
    ends_at: '21:00:00',
    duties: ['host'],
    time_off_id: null,
    status,
    claimed_by_staff_id: claimer,
    claimed_at: claimer ? T : null,
    notified_count: 4,
    reason: 'Family thing',
    is_emergency: false,
    created_at: T,
    updated_at: T,
  };
}

const OFFER: SubSwapOfferRow = {
  id: 'offer-1',
  sub_request_id: 'sub-wes-open',
  offerer_staff_id: 'ana',
  offered_shift_id: OTHER_SHIFT.id,
  starts_at: '09:00:00',
  ends_at: '13:00:00',
  duties: [],
  note: 'Happy to trade',
  status: 'pending',
  decided_at: null,
  created_at: T,
  updated_at: T,
};

const HOURS: HoursChangeRequestRow = {
  id: 'hours-wes',
  assignment_id: 'a1',
  shift_id: SHIFT.id,
  staff_id: 'wes',
  from_starts_at: '16:00:00',
  from_ends_at: '21:00:00',
  requested_starts_at: '16:00:00',
  requested_ends_at: '22:30:00',
  status: 'pending',
  note: 'Stayed to close',
  decided_by: null,
  decided_at: null,
  decision_note: null,
  created_at: T,
  updated_at: T,
};

function requestRows() {
  return {
    shifts: new Map([
      [SHIFT.id, SHIFT],
      [OTHER_SHIFT.id, OTHER_SHIFT],
    ]),
    shiftRequests: [
      shiftRequest('sam', 'pending'),
      shiftRequest('wes', 'pending'),
      shiftRequest('sam', 'denied'),
    ],
    subRequests: [sub('wes', 'open'), sub('ana', 'claimed', 'wes'), sub('sam', 'cancelled')],
    swapOffers: [OFFER],
    hoursChanges: [HOURS],
  };
}

describe('viewerFor', () => {
  it('matches the asker by email and reads each grant', () => {
    expect(EMPLOYEE).toEqual({
      selfId: 'sam',
      canManage: false,
      canViewAllHours: false,
      canViewPay: false,
      canViewChanges: false,
    });
    expect(MANAGER).toMatchObject({
      selfId: 'ana',
      canManage: true,
      canViewAllHours: true,
      canViewPay: false,
    });
    expect(ACCOUNTANT).toMatchObject({
      selfId: null,
      canManage: false,
      canViewAllHours: true,
      canViewPay: true,
    });
    expect(ADMIN).toMatchObject({ canManage: true, canViewPay: true, canViewChanges: true });
  });
});

describe('findPeople and resolvePerson', () => {
  it('prefers an exact name, then a word start, then anywhere', () => {
    expect(findPeople(STAFF, 'wes moon').map((s) => s.id)).toEqual(['wes']);
    expect(findPeople(STAFF, 'ru').map((s) => s.id)).toEqual(['ana']);
    expect(findPeople(STAFF, 'oo').map((s) => s.id)).toEqual(['wes']);
  });

  it('keeps an employee to their own on the private reads', () => {
    expect(resolvePerson(STAFF, EMPLOYEE, undefined, true)).toEqual({ ids: new Set(['sam']) });
    expect(resolvePerson(STAFF, EMPLOYEE, 'Wes', true)).toHaveProperty('error');
    expect(resolvePerson(STAFF, EMPLOYEE, 'me', true)).toEqual({ ids: new Set(['sam']) });
    expect(resolvePerson(STAFF, MANAGER, undefined, true)).toEqual({ ids: null });
    expect(resolvePerson(STAFF, MANAGER, 'Wes', true)).toEqual({ ids: new Set(['wes']) });
    expect(resolvePerson(STAFF, EMPLOYEE, 'Wes', false)).toEqual({ ids: new Set(['wes']) });
    expect(resolvePerson(STAFF, MANAGER, 'Zed', true)).toHaveProperty('error');
  });
});

describe('resolveWindow', () => {
  it('defaults around today, swaps a reversed window, and caps its width', () => {
    expect(resolveWindow({}, '2026-11-30', { back: 7, ahead: 14 })).toEqual({
      from: '2026-11-23',
      to: '2026-12-14',
    });
    expect(
      resolveWindow({ from: '2026-12-10', to: '2026-12-01' }, '2026-11-30', { back: 0, ahead: 1 })
    ).toEqual({
      from: '2026-12-01',
      to: '2026-12-10',
    });
    expect(
      resolveWindow(
        { from: '2026-01-01', to: '2026-12-31' },
        '2026-11-30',
        { back: 0, ahead: 1 },
        31
      )
    ).toEqual({
      from: '2026-01-01',
      to: '2026-01-31',
    });
  });
});

describe('shapeRequests', () => {
  it('shows an employee their own requests and the open subs, without other people’s reasons', () => {
    const out = shapeRequests(requestRows(), STAFF, CATALOG, EMPLOYEE, { status: 'all' }, null);
    expect(out.shiftRequests.map((r) => r.id)).toEqual(['req-sam-pending', 'req-sam-denied']);
    expect(out.hoursChanges).toEqual([]);
    // Wes's open sub is public; Ana's claimed one is between Ana, Wes and managers.
    expect(out.subRequests.map((s) => s.id)).toEqual(['sub-wes-open', 'sub-sam-cancelled']);
    expect(out.subRequests[0]).toMatchObject({
      requestedBy: 'Wes Moon',
      reason: null,
      duties: ['Host'],
    });
    expect(out.subRequests[0].notifiedCount).toBeUndefined();
    expect(out.subRequests[1]).toMatchObject({ isMine: true, reason: 'Family thing' });
    // The pending offer on an open sub is on the board; its note is not.
    expect(out.swapOffers).toHaveLength(1);
    expect(out.swapOffers[0]).toMatchObject({
      offeredBy: 'Ana Ruiz',
      offeredTo: 'Wes Moon',
      note: null,
    });
    expect(out.swapOffers[0].gives).toMatchObject({ label: 'Morning', date: '2026-12-01' });
  });

  it('shows a manager everyone’s, with reasons, notes, and who decided', () => {
    const out = shapeRequests(requestRows(), STAFF, CATALOG, MANAGER, { status: 'all' }, null);
    expect(out.shiftRequests).toHaveLength(3);
    expect(out.subRequests).toHaveLength(3);
    expect(out.subRequests.every((s) => s.reason === 'Family thing')).toBe(true);
    expect(out.swapOffers[0].note).toBe('Happy to trade');
    expect(out.hoursChanges[0]).toMatchObject({ person: 'Wes Moon', hoursDelta: 1.5 });
    const denied = out.shiftRequests.find((r) => r.status === 'denied');
    expect(denied).toMatchObject({ decidedBy: 'Ana Ruiz', decisionNote: 'Already full' });
  });

  it('never names a decider by email', () => {
    const rows = requestRows();
    rows.shiftRequests = [{ ...shiftRequest('sam', 'approved'), decided_by: 'gone@pyresauna.com' }];
    const out = shapeRequests(rows, STAFF, CATALOG, MANAGER, { status: 'all' }, null);
    expect(out.shiftRequests[0].decidedBy).toBe('a manager');
  });

  it('filters by status, kind, and person', () => {
    const rows = requestRows();
    expect(shapeRequests(rows, STAFF, CATALOG, MANAGER, {}, null).counts).toEqual({
      shiftRequests: 2,
      subRequests: 1,
      swapOffers: 1,
      hoursChanges: 1,
    });
    const decided = shapeRequests(
      rows,
      STAFF,
      CATALOG,
      MANAGER,
      { status: 'decided', type: 'sub' },
      null
    );
    expect(decided.subRequests.map((s) => s.status)).toEqual(['claimed', 'cancelled']);
    expect(decided.shiftRequests).toEqual([]);
    const wes = shapeRequests(rows, STAFF, CATALOG, MANAGER, { status: 'all' }, new Set(['wes']));
    expect(wes.shiftRequests.map((r) => r.person)).toEqual(['Wes Moon']);
    // A sub Wes claimed counts as his too.
    expect(wes.subRequests.map((s) => s.id).sort()).toEqual(['sub-ana-claimed', 'sub-wes-open']);
  });
});

describe('availability', () => {
  const window = { from: '2026-12-01', to: '2026-12-07' };
  const entries: TimeOffRow[] = [
    {
      id: 't1',
      staff_id: 'wes',
      kind: 'range',
      start_date: '2026-12-05',
      end_date: '2026-12-06',
      days_of_week: [],
      starts_at: null,
      ends_at: null,
      note: 'Wedding',
      is_emergency: false,
      created_by: 'staff',
      created_at: T,
      updated_at: T,
    },
    {
      id: 't2',
      staff_id: 'sam',
      kind: 'recurring',
      start_date: null,
      end_date: null,
      days_of_week: [2],
      starts_at: '09:00:00',
      ends_at: '12:00:00',
      note: 'Class',
      is_emergency: false,
      created_by: 'staff',
      created_at: T,
      updated_at: T,
    },
    {
      id: 't3',
      staff_id: 'ana',
      kind: 'range',
      start_date: '2026-10-01',
      end_date: '2026-10-02',
      days_of_week: [],
      starts_at: null,
      ends_at: null,
      note: null,
      is_emergency: false,
      created_by: 'admin',
      created_at: T,
      updated_at: T,
    },
  ];

  it('keeps entries that touch the window', () => {
    expect(entries.map((e) => timeOffOverlaps(e, window))).toEqual([true, true, false]);
  });

  it('shows an employee only their own time off and preferences', () => {
    const out = shapeAvailability(entries, STAFF, EMPLOYEE, window, null);
    expect(out.timeOff.map((t) => t.person)).toEqual(['Sam Lee']);
    expect(out.timeOff[0].when).toBe('every Tue, 09:00–12:00');
    expect(out.preferences.map((p) => p.person)).toEqual(['Sam Lee']);
    expect(out.outByDay).toEqual([
      {
        date: '2026-12-01',
        weekday: 'Tue',
        out: [{ person: 'Sam Lee', allDay: false, from: '09:00', to: '12:00', isEmergency: false }],
      },
    ]);
  });

  it('shows a manager everyone’s, day by day', () => {
    const out = shapeAvailability(entries, STAFF, MANAGER, window, null);
    expect(out.timeOff.map((t) => t.person).sort()).toEqual(['Sam Lee', 'Wes Moon']);
    expect(out.preferences).toHaveLength(3);
    expect(out.outByDay.map((d) => d.date)).toEqual(['2026-12-01', '2026-12-05', '2026-12-06']);
    expect(out.outByDay[1].out[0]).toMatchObject({ person: 'Wes Moon', allDay: true });
  });
});

describe('shapeDuties', () => {
  const assignments: DutyAssignmentRow[] = [
    {
      id: 'd1',
      duty_key: 'plunge_care',
      duty_date: '2026-12-01',
      staff_id: 'wes',
      notes: null,
      done_at: T,
      done_by: 'wes@pyresauna.com',
      created_by: null,
      updated_by: null,
      proposal_id: null,
      is_draft: false,
      created_at: T,
      updated_at: T,
    },
  ];
  const training = [{ staff_id: 'wes', duty_key: 'plunge_care', trained_by: null, created_at: T }];

  it('lists live duties with who is trained, and each off-shift slot', () => {
    const out = shapeDuties(
      CATALOG,
      training,
      assignments,
      STAFF,
      EMPLOYEE,
      { from: '2026-12-01', to: '2026-12-14' },
      null
    );
    expect(out.duties.map((d) => d.key)).toEqual(['plunge_care', 'host']);
    expect(out.duties[0]).toMatchObject({
      trained: ['Wes Moon'],
      myTraining: false,
      days: ['Tue'],
      sopUrl: '/admin/sops/plunge-care',
    });
    expect(out.offShift).toEqual([
      expect.objectContaining({ date: '2026-12-01', person: 'Wes Moon', done: true, open: false }),
      expect.objectContaining({ date: '2026-12-08', person: null, open: true }),
    ]);
  });

  it('narrows the slots to one person', () => {
    const out = shapeDuties(
      CATALOG,
      training,
      assignments,
      STAFF,
      EMPLOYEE,
      { from: '2026-12-01', to: '2026-12-14' },
      new Set(['wes'])
    );
    expect(out.offShift.map((s) => s.date)).toEqual(['2026-12-01']);
  });
});

describe('shapeTimesheet', () => {
  const window = { from: '2026-11-23', to: '2026-12-06' };
  function assignment(staff_id: string, shiftDate: string, starts: string, ends: string) {
    return {
      shiftDate,
      assignment: {
        id: `${staff_id}-${shiftDate}`,
        shift_id: 's',
        staff_id,
        starts_at: starts,
        ends_at: ends,
        duties: [],
        notes: null,
        proposal_id: null,
        is_draft: false,
        created_at: T,
        updated_at: T,
      } as ShiftAssignmentRow,
    };
  }
  const stipend: StaffStipendRow = {
    id: 'st1',
    staff_id: 'wes',
    label: 'Ordering',
    hours_per_week: 1,
    effective_from: '2026-11-30',
    effective_until: null,
    created_at: T,
    updated_at: T,
  };
  const rows = {
    assignments: [
      assignment('sam', '2026-11-24', '10:00:00', '15:00:00'),
      assignment('wes', '2026-11-25', '16:00:00', '21:00:00'),
      assignment('wes', '2026-12-01', '16:00:00', '20:00:00'),
    ],
    stipends: [stipend],
    overrides: [],
  };

  it('gives an employee only their own hours and pay', () => {
    const out = shapeTimesheet(rows, STAFF, EMPLOYEE, window, null);
    expect(out.totals).toEqual([
      { person: 'Sam Lee', isMine: true, hours: 5, shifts: 1, pay: 100, payRate: 20 },
    ]);
    expect(out.weeks[0].laborCost).toBeUndefined();
    expect(out.weeks[0].founderShare).toBeUndefined();
    expect(out.stipends).toEqual([]);
  });

  it('gives a manager everyone’s hours but only their own pay', () => {
    const out = shapeTimesheet(rows, STAFF, MANAGER, window, null);
    const wes = out.totals.find((t) => t.person === 'Wes Moon');
    expect(wes).toMatchObject({ hours: 10, shifts: 2, stipendHours: 1 });
    expect(wes?.pay).toBeUndefined();
    expect(wes?.payRate).toBeUndefined();
    expect(out.weeks.every((w) => w.laborCost === undefined)).toBe(true);
  });

  it('gives timesheet access everyone’s pay and the labor cost', () => {
    const out = shapeTimesheet(rows, STAFF, ACCOUNTANT, window, null);
    expect(out.totals.find((t) => t.person === 'Wes Moon')).toMatchObject({
      pay: 250,
      payRate: 25,
    });
    expect(out.weeks.map((w) => [w.weekStart, w.laborCost])).toEqual([
      ['2026-11-23', 225],
      ['2026-11-30', 125],
    ]);
    expect(out.stipends).toEqual([
      {
        person: 'Wes Moon',
        label: 'Ordering',
        hoursPerWeek: 1,
        effectiveFrom: '2026-11-30',
        effectiveUntil: null,
      },
    ]);
  });
});

describe('shapeChanges', () => {
  it('names who made a change without their email or the raw details', () => {
    const out = shapeChanges([
      {
        id: 'c1',
        actor_kind: 'user',
        actor_email: 'ana@pyresauna.com',
        actor_label: 'Ana Ruiz',
        entity_type: 'assignment',
        entity_id: null,
        action: 'update',
        summary: 'Moved Sam to Tue evening',
        details: { secret: true },
        created_at: T,
      },
      {
        id: 'c2',
        actor_kind: 'system',
        actor_email: null,
        actor_label: 'Momence sync',
        entity_type: 'sync',
        entity_id: null,
        action: 'sync',
        summary: 'Synced 12 shifts',
        details: {},
        created_at: T,
      },
    ]);
    expect(out).toEqual([
      {
        at: T,
        by: 'Ana Ruiz',
        what: 'assignment',
        action: 'update',
        summary: 'Moved Sam to Tue evening',
      },
      {
        at: T,
        by: 'Momence sync (system)',
        what: 'sync',
        action: 'sync',
        summary: 'Synced 12 shifts',
      },
    ]);
  });
});
