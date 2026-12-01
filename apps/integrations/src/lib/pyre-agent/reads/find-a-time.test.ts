// Pyre Agent's Find a Time read: the page's gate (schedule managers), the
// filters a question narrows by, and the search itself — time off and
// existing shift assignments are busy, the group's common free blocks come
// back soonest first, and near misses say who is busy without saying why.

import type { TimeOffRow } from '@pyre/schedule-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/schedule/settings', () => ({ getConfirmedHorizonDays: async () => 14 }));

const {
  DEFAULT_SLOT_LIMIT,
  findATimeRead,
  findCommonTime,
  freeGaps,
  parseClock,
  parseDays,
  parseFindTimeInput,
  resolveGroup,
} = await import('./find-a-time');

type Input = Exclude<ReturnType<typeof parseFindTimeInput>, { error: string }>;
type Member = Parameters<typeof resolveGroup>[0][number];

const access = (isAdmin: boolean, pages: string[]) => ({
  isAdmin,
  pages,
  source: 'db' as const,
});

const TODAY = '2026-12-01'; // a Tuesday

function member(id: string, display_name: string, extra: Partial<Member> = {}): Member {
  return {
    id,
    display_name,
    email: `${id}@pyresauna.com`,
    active: true,
    is_founder: false,
    is_shift_lead: false,
    ...extra,
  };
}

const STAFF: Member[] = [
  member('sam', 'Sam Lee'),
  member('wes', 'Wes Moon', { is_shift_lead: true }),
  member('ana', 'Ana Ruiz', { is_founder: true }),
  member('anabel', 'Anabel Fox'),
  member('old', 'Olga Old', { active: false }),
];

function timeOff(over: Partial<TimeOffRow> & Pick<TimeOffRow, 'id' | 'staff_id'>): TimeOffRow {
  return {
    kind: 'range',
    start_date: null,
    end_date: null,
    days_of_week: [],
    starts_at: null,
    ends_at: null,
    note: 'Dentist appointment',
    is_emergency: false,
    created_by: 'staff',
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    ...over,
  };
}

function parse(input: Record<string, unknown>): Input {
  const parsed = parseFindTimeInput(input, TODAY);
  if ('error' in parsed) throw new Error(parsed.error);
  return parsed;
}

const CLOCK = { today: TODAY, nowMin: 0, tentativeFrom: '2026-12-14' };

describe('findATimeRead.canRead', () => {
  it('is the schedule manage side, as the page checks it', () => {
    expect(findATimeRead.canRead(access(false, ['schedule:manage']))).toBe(true);
    expect(findATimeRead.canRead(access(true, ['/admin/schedule']))).toBe(true);
    expect(findATimeRead.canRead(access(false, ['/admin/schedule']))).toBe(false);
    expect(findATimeRead.canRead(access(false, ['schedule:timesheet']))).toBe(false);
    expect(findATimeRead.canRead(access(true, []))).toBe(false);
  });
});

describe('parseClock and parseDays', () => {
  it('reads 24h, 12h and words', () => {
    expect(parseClock('14:30')).toBe(870);
    expect(parseClock('9')).toBe(540);
    expect(parseClock('2pm')).toBe(840);
    expect(parseClock('2:30 PM')).toBe(870);
    expect(parseClock('12am')).toBe(0);
    expect(parseClock('noon')).toBe(720);
    expect(parseClock('24:00')).toBe(1440);
    expect(parseClock(18)).toBe(1080);
    expect(parseClock('25:00')).toBeNull();
    expect(parseClock('13pm')).toBeNull();
    expect(parseClock('soon')).toBeNull();
  });

  it('reads weekdays, weekends, names and lists; anything else is every day', () => {
    expect(parseDays('weekdays')).toEqual([1, 2, 3, 4, 5]);
    expect(parseDays('weekend')).toEqual([0, 6]);
    expect(parseDays(['Saturday', 'sun'])).toEqual([0, 6]);
    expect(parseDays('fri, sat')).toEqual([5, 6]);
    expect(parseDays('Tuesday')).toEqual([2]);
    expect(parseDays('any')).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(parseDays(7)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});

describe('parseFindTimeInput', () => {
  it('requires people', () => {
    expect(parseFindTimeInput({}, TODAY)).toEqual({ error: expect.stringMatching(/people/) });
    expect(parseFindTimeInput({ people: ['  ', 3] }, TODAY)).toHaveProperty('error');
  });

  it('defaults to an hour between 8 and 10 over the next 7 days, 10 slots', () => {
    expect(parse({ people: ['Sam', 'Wes'] })).toEqual({
      people: ['Sam', 'Wes'],
      from: TODAY,
      to: '2026-12-07',
      durationMin: 60,
      earliestMin: 480,
      latestMin: 1320,
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      limit: DEFAULT_SLOT_LIMIT,
    });
  });

  it('splits a string of names, trims, dedupes and caps them', () => {
    expect(parse({ people: 'Sam, Wes and Ana & Sam' }).people).toEqual(['Sam', 'Wes', 'Ana']);
    expect(parse({ people: [`  ${'x'.repeat(100)} `] }).people[0]).toHaveLength(60);
    expect(parse({ people: Array.from({ length: 20 }, (_, i) => `P${i}`) }).people).toHaveLength(
      12
    );
  });

  it('clamps the window to today onward and at most 31 days', () => {
    expect(parse({ people: ['Sam'], from: '2026-11-01', to: '2026-11-05' })).toMatchObject({
      from: TODAY,
      to: TODAY,
    });
    expect(parse({ people: ['Sam'], from: '2026-12-01', to: '2027-03-01' })).toMatchObject({
      to: '2026-12-31',
    });
    expect(parse({ people: ['Sam'], from: '2026-12-12', to: '2026-12-05' })).toMatchObject({
      from: '2026-12-05',
      to: '2026-12-12',
    });
    expect(parse({ people: ['Sam'], from: 'soon', to: 'later' })).toMatchObject({
      from: TODAY,
      to: '2026-12-07',
    });
  });

  it('clamps the duration and limit, and refuses a duration that cannot fit', () => {
    expect(parse({ people: ['Sam'], durationMinutes: 5 }).durationMin).toBe(15);
    expect(parse({ people: ['Sam'], durationMinutes: 'long' }).durationMin).toBe(60);
    expect(parse({ people: ['Sam'], durationMinutes: 600 }).durationMin).toBe(600);
    expect(parse({ people: ['Sam'], limit: 500 }).limit).toBe(50);
    expect(parse({ people: ['Sam'], limit: -3 }).limit).toBe(1);
    expect(
      parseFindTimeInput(
        { people: ['Sam'], earliest: '18:00', latest: '19:00', durationMinutes: 120 },
        TODAY
      )
    ).toEqual({ error: expect.stringMatching(/does not fit/) });
    expect(
      parseFindTimeInput({ people: ['Sam'], earliest: '18:00', latest: '9am' }, TODAY)
    ).toEqual({
      error: expect.stringMatching(/must be after/),
    });
  });

  it('falls back to the default hours on junk times', () => {
    expect(parse({ people: ['Sam'], earliest: 'whenever', latest: {} })).toMatchObject({
      earliestMin: 480,
      latestMin: 1320,
    });
  });
});

describe('resolveGroup', () => {
  it('matches names on the active roster, "me" and "leads"', () => {
    const group = resolveGroup(STAFF, ['sam', 'Wes Moon'], 'x@y.co');
    expect(Array.isArray(group) && group.map((g) => g.id)).toEqual(['sam', 'wes']);
    const withMe = resolveGroup(STAFF, ['me', 'Wes'], 'SAM@pyresauna.com');
    expect(Array.isArray(withMe) && withMe.map((g) => g.id)).toEqual(['sam', 'wes']);
    const leads = resolveGroup(STAFF, ['leads'], 'x@y.co');
    expect(Array.isArray(leads) && leads.map((g) => g.id)).toEqual(['wes', 'ana']);
  });

  it('refuses unknown, ambiguous and inactive names', () => {
    expect(resolveGroup(STAFF, ['Zed'], 'x@y.co')).toEqual({
      error: 'No one on the roster is called "Zed".',
    });
    expect(resolveGroup(STAFF, ['Ana'], 'x@y.co')).toEqual({ error: expect.any(String) });
    // Display names are full names, so "Ana" starts a word in two of them.
    expect((resolveGroup(STAFF, ['Ana'], 'x@y.co') as { error: string }).error).toMatch(
      /Ana Ruiz, Anabel Fox/
    );
    expect(resolveGroup(STAFF, ['Olga'], 'x@y.co')).toEqual({
      error: 'Olga Old is not on the active roster.',
    });
    expect(resolveGroup(STAFF, ['me'], 'nobody@else.co')).toHaveProperty('error');
  });
});

describe('freeGaps', () => {
  it('finds the uncovered stretches, ends exclusive', () => {
    expect(
      freeGaps(
        [
          { startMin: 600, endMin: 720 },
          { startMin: 700, endMin: 780 },
          { startMin: 900, endMin: 960 },
        ],
        540,
        1020
      )
    ).toEqual([
      { startMin: 540, endMin: 600 },
      { startMin: 780, endMin: 900 },
      { startMin: 960, endMin: 1020 },
    ]);
    expect(freeGaps([{ startMin: 0, endMin: 1440 }], 540, 1020)).toEqual([]);
    expect(freeGaps([], 540, 1020)).toEqual([{ startMin: 540, endMin: 1020 }]);
  });
});

describe('findCommonTime', () => {
  const GROUP = [STAFF[0], STAFF[1], STAFF[2]]; // Sam, Wes, Ana

  const data = (over: Partial<Parameters<typeof findCommonTime>[0]> = {}) => ({
    group: GROUP,
    timeOff: [] as TimeOffRow[],
    assignments: [],
    shiftsByDate: new Map<string, number>(),
    ...over,
  });

  it('finds whole free blocks when nobody is busy', () => {
    const out = findCommonTime(
      data(),
      parse({
        people: ['x'],
        from: '2026-12-02',
        to: '2026-12-03',
        earliest: '9:00',
        latest: '17:00',
      }),
      CLOCK
    );
    expect(out.slots).toEqual([
      expect.objectContaining({
        date: '2026-12-02',
        weekday: 'Wed',
        start: '09:00',
        end: '17:00',
        minutes: 480,
      }),
      expect.objectContaining({ date: '2026-12-03', weekday: 'Thu', start: '09:00', end: '17:00' }),
    ]);
    expect(out).toMatchObject({
      people: ['Sam Lee', 'Wes Moon', 'Ana Ruiz'],
      groupHasLead: true,
      count: 2,
      truncated: false,
      daysSearched: 2,
    });
    expect(out.slots[0].url).toBe('/admin/schedule?view=week&date=2026-12-02');
  });

  it('works around time off (ranges and recurring) and existing shifts', () => {
    const out = findCommonTime(
      data({
        timeOff: [
          // Sam is away all of Wed.
          timeOff({ id: 't1', staff_id: 'sam', start_date: '2026-12-02', end_date: '2026-12-02' }),
          // Wes has class every Thursday 10–12.
          timeOff({
            id: 't2',
            staff_id: 'wes',
            kind: 'recurring',
            days_of_week: [4],
            starts_at: '10:00:00',
            ends_at: '12:00:00',
          }),
        ],
        // Ana works 14:30–20:30 on Thursday.
        assignments: [
          {
            staffId: 'ana',
            date: '2026-12-03',
            startMin: 870,
            endMin: 1230,
            shiftLabel: 'Evening',
          },
        ],
        shiftsByDate: new Map([['2026-12-03', 2]]),
      }),
      parse({
        people: ['x'],
        from: '2026-12-02',
        to: '2026-12-03',
        earliest: '9:00',
        latest: '22:00',
        durationMinutes: 90,
      }),
      CLOCK
    );
    expect(out.slots.map((s) => `${s.date} ${s.start}-${s.end}`)).toEqual([
      // 9:00–10:00 is only an hour: too short for 90 minutes.
      '2026-12-03 12:00-14:30',
      '2026-12-03 20:30-22:00',
    ]);
    expect(out.slots[0]).toMatchObject({ minutes: 150, shiftsThatDay: 2, tentative: false });
  });

  it('says who is busy on a near miss, never the time-off note', () => {
    const out = findCommonTime(
      data({
        timeOff: [
          timeOff({ id: 't1', staff_id: 'sam', start_date: '2026-12-05', end_date: '2026-12-06' }),
        ],
        assignments: [
          {
            staffId: 'wes',
            date: '2026-12-06',
            startMin: 540,
            endMin: 1320,
            shiftLabel: 'Doubles',
          },
        ],
      }),
      parse({ people: ['x'], days: 'weekends', durationMinutes: 120 }),
      CLOCK
    );
    expect(out.days).toEqual(['Sun', 'Sat']);
    expect(out.daysSearched).toBe(2);
    expect(out.slots).toEqual([]);
    expect(out.closest).toEqual([
      {
        date: '2026-12-05',
        weekday: 'Sat',
        start: '08:00',
        end: '10:00',
        freeCount: 2,
        free: ['Wes Moon', 'Ana Ruiz'],
        busy: [{ person: 'Sam Lee', why: ['time off'] }],
      },
      {
        date: '2026-12-06',
        weekday: 'Sun',
        start: '08:00',
        end: '10:00',
        freeCount: 1,
        free: ['Ana Ruiz'],
        busy: [
          { person: 'Sam Lee', why: ['time off'] },
          { person: 'Wes Moon', why: ['on shift "Doubles" 09:00–22:00'] },
        ],
      },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/Dentist/);
  });

  it('starts today after now, and skips the days the filter leaves out', () => {
    const out = findCommonTime(
      data(),
      parse({ people: ['x'], from: TODAY, to: '2026-12-03', days: 'Tue' }),
      { ...CLOCK, nowMin: 13 * 60 + 7 }
    );
    expect(out.slots).toEqual([
      expect.objectContaining({ date: TODAY, start: '13:15', end: '22:00' }),
    ]);
    const late = findCommonTime(data(), parse({ people: ['x'], from: TODAY, to: TODAY }), {
      ...CLOCK,
      nowMin: 21 * 60 + 30,
    });
    expect(late).toMatchObject({ daysSearched: 0, count: 0 });
  });

  it('cuts at the limit, flags tentative weeks, and drops near misses once slots exist', () => {
    const out = findCommonTime(
      data(),
      parse({ people: ['x'], from: '2026-12-10', to: '2026-12-20', limit: 4 }),
      CLOCK
    );
    expect(out).toMatchObject({ count: 11, truncated: true });
    expect(out.slots.map((s) => [s.date, s.tentative])).toEqual([
      ['2026-12-10', false],
      ['2026-12-11', false],
      ['2026-12-12', false],
      ['2026-12-13', false],
    ]);
    expect(out).not.toHaveProperty('closest');
    const later = findCommonTime(
      data(),
      parse({ people: ['x'], from: '2026-12-14', to: '2026-12-14' }),
      CLOCK
    );
    expect(later.slots[0].tentative).toBe(true);
  });
});

// --- The read, end to end over a stub database ---

type Row = Record<string, unknown>;

/** A chainable query stub that applies eq/neq/in/gte/lte to fixed rows. */
function fakeDb(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const keep = (test: (r: Row) => boolean) => {
        rows = rows.filter(test);
        return q;
      };
      const q = {
        select: () => q,
        order: () => q,
        eq: (col: string, v: unknown) => keep((r) => r[col] === v),
        neq: (col: string, v: unknown) => keep((r) => r[col] !== v),
        in: (col: string, vs: unknown[]) => keep((r) => vs.includes(r[col])),
        gte: (col: string, v: string) => keep((r) => String(r[col]) >= v),
        lte: (col: string, v: string) => keep((r) => String(r[col]) <= v),
        // biome-ignore lint/suspicious/noThenProperty: a PostgREST builder is awaited directly
        then: (resolve: (v: { data: Row[]; error: null }) => unknown) =>
          resolve({ data: rows, error: null }),
      };
      return q;
    },
  } as unknown as Parameters<typeof findATimeRead.read>[0];
}

const READER = {
  email: 'ana@pyresauna.com',
  access: { isAdmin: false, pages: ['schedule:manage'], source: 'db' as const },
};

describe('findATimeRead.read', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T17:00:00Z')); // Tue noon ET
  });
  afterEach(() => vi.useRealTimers());

  const db = fakeDb({
    staff: STAFF as unknown as Row[],
    time_off: [
      timeOff({ id: 't1', staff_id: 'sam', start_date: '2026-12-02', end_date: '2026-12-02' }),
      // Someone outside the group is never read into the answer.
      timeOff({ id: 't2', staff_id: 'anabel', start_date: '2026-12-03', end_date: '2026-12-03' }),
    ] as unknown as Row[],
    shifts: [
      { id: 's1', shift_date: '2026-12-03', label: 'Evening', status: 'active', is_draft: false },
      { id: 's2', shift_date: '2026-12-03', label: 'Gone', status: 'cancelled', is_draft: false },
      { id: 's3', shift_date: '2026-12-03', label: 'Draft', status: 'active', is_draft: true },
    ],
    shift_assignments: [
      {
        shift_id: 's1',
        staff_id: 'wes',
        starts_at: '14:30:00',
        ends_at: '20:30:00',
        is_draft: false,
      },
      {
        shift_id: 's2',
        staff_id: 'sam',
        starts_at: '09:00:00',
        ends_at: '22:00:00',
        is_draft: false,
      },
      {
        shift_id: 's3',
        staff_id: 'ana',
        starts_at: '09:00:00',
        ends_at: '22:00:00',
        is_draft: true,
      },
    ],
  });

  it('finds the group a time from the live board, ignoring cancelled and draft shifts', async () => {
    const out = (await findATimeRead.read(db, READER, {
      people: ['Sam', 'Wes', 'me'],
      from: '2026-12-02',
      to: '2026-12-03',
      durationMinutes: 120,
    })) as Record<string, unknown> & { slots: Array<Record<string, unknown>> };
    expect(out.people).toEqual(['Sam Lee', 'Wes Moon', 'Ana Ruiz']);
    expect(out.slots.map((s) => `${s.date} ${s.start}-${s.end}`)).toEqual([
      '2026-12-03 08:00-14:30',
    ]);
    expect(out.slots[0]).toMatchObject({ shiftsThatDay: 1 });
    expect(out.url).toBe('/admin/schedule/find-a-time');
    expect(out.today).toBe(TODAY);
    expect(JSON.stringify(out)).not.toMatch(/@|Dentist/);
  });

  it('relays bad input and unknown names as errors', async () => {
    expect(await findATimeRead.read(db, READER, {})).toHaveProperty('error');
    expect(await findATimeRead.read(db, READER, { people: ['Zed'] })).toEqual({
      error: 'No one on the roster is called "Zed".',
    });
  });
});
