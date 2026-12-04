// Pyre Agent's guest reads: the /admin/guests grant gates all three, guest
// profiles must be switched on for Who's coming and profiles, each filter
// narrows what comes back, and no guest email or phone number ever leaves.
// Momence, settings and the staff roster are mocked; the database is a tiny
// in-memory stand-in that records any write (there must be none).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const momence = vi.hoisted(() => ({
  fetchHostSessions: vi.fn(),
  fetchSessionBookings: vi.fn(),
  fetchMembersFiltered: vi.fn(),
  fetchHostMember: vi.fn(),
  fetchMemberActivePacks: vi.fn(),
  fetchMemberBoughtMemberships: vi.fn(),
  fetchMemberSessions: vi.fn(),
}));
const feed = vi.hoisted(() => ({ fetchScheduleFeed: vi.fn() }));
const settings = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));
const floorMembers = vi.hoisted(() => ({ loadFloorMembers: vi.fn() }));

vi.mock('@/lib/momence/host-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/momence/host-api')>()),
  ...momence,
}));
vi.mock('@/lib/schedule/signups', () => feed);
vi.mock('@/lib/settings/store', () => ({
  getSetting: async (key: string) => settings.values[key],
}));
vi.mock('@/lib/sops/people', () => ({
  getPeopleNames: async (emails: Iterable<string>) => {
    const roster: Record<string, string> = { 'ana@pyresauna.com': 'Ana Ruiz' };
    return Object.fromEntries([...emails].filter((e) => roster[e]).map((e) => [e, roster[e]]));
  },
}));
vi.mock('@/lib/guests/floor-members', () => floorMembers);

const {
  guestCheckinsRead,
  guestProfileRead,
  guestSessionsRead,
  classifyGuest,
  guestName,
  limitOf,
  matchesSession,
  parseCheckinsInput,
  parseClock,
  parseDay,
  parseProfileInput,
  parseSessionFilter,
  pickGuest,
  scrub,
  sessionsToLoad,
} = await import('./guests');

// --- A small in-memory Supabase stand-in ---

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>) {
  const writes: string[] = [];
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    let single = false;
    const builder = {
      select: () => builder,
      in: (col: string, vals: unknown[]) => {
        rows = rows.filter((r) => vals.includes(r[col]));
        return builder;
      },
      eq: (col: string, val: unknown) => {
        rows = rows.filter((r) => r[col] === val);
        return builder;
      },
      ilike: (col: string, pattern: string) => {
        const needle = pattern.replace(/%/g, '').trim().toLowerCase();
        rows = rows.filter((r) =>
          String(r[col] ?? '')
            .toLowerCase()
            .includes(needle)
        );
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        const dir = opts?.ascending === false ? -1 : 1;
        rows.sort((a, b) => String(a[col]).localeCompare(String(b[col])) * dir);
        return builder;
      },
      limit: (n: number) => {
        rows = rows.slice(0, n);
        return builder;
      },
      maybeSingle: () => {
        single = true;
        return builder;
      },
      upsert: () => {
        writes.push(`upsert ${table}`);
        return builder;
      },
      update: () => {
        writes.push(`update ${table}`);
        return builder;
      },
      insert: () => {
        writes.push(`insert ${table}`);
        return builder;
      },
      delete: () => {
        writes.push(`delete ${table}`);
        return builder;
      },
      // biome-ignore lint/suspicious/noThenProperty: a PostgREST builder is awaited.
      then: (resolve: (v: unknown) => void) =>
        resolve({ data: single ? (rows[0] ?? null) : rows, error: null }),
    };
    return builder;
  };
  // biome-ignore lint/suspicious/noExplicitAny: the reads take a SupabaseClient.
  return { db: { from } as any, writes };
}

const GUESTS = { isAdmin: false, pages: ['/admin/guests'], source: 'db' as const };
const reader = { email: 'sam@pyresauna.com', access: GUESTS };

/** No guest contact detail anywhere in a result. */
function expectNoContact(result: unknown) {
  const json = JSON.stringify(result);
  expect(json).not.toMatch(/@example\.com/);
  expect(json).not.toMatch(/555/);
  expect(json).not.toMatch(/sam@|ana@pyresauna/);
}

// Times on 2026-12-01 (EST, UTC-5).
const at = (hhmm: string) => `2026-12-01T${hhmm}:00.000Z`;
const S10 = {
  id: 1001,
  name: 'Social Sauna',
  startsAt: at('15:00'),
  endsAt: at('16:30'),
  isDraft: false,
  bookingCount: 2,
  capacity: 12,
}; // 10:00 AM ET
const S16 = {
  id: 1002,
  name: 'Guided Sound Bath',
  startsAt: at('21:00'),
  endsAt: at('22:30'),
  isDraft: false,
  bookingCount: 3,
  capacity: 10,
}; // 4:00 PM ET
const S18 = {
  id: 1003,
  name: 'Silent Sauna',
  startsAt: at('23:00'),
  endsAt: '2026-12-02T00:30:00.000Z',
  isDraft: false,
  bookingCount: 0,
  capacity: 10,
}; // 6:00 PM ET
const S19 = { ...S18, id: 1004, name: 'Social Sauna', startsAt: '2026-12-02T00:00:00.000Z' };

const booking = (id: number, member: Row, extra: Row = {}) => ({
  id,
  checkedIn: false,
  ticketsBought: 1,
  cancelledAt: null,
  createdAt: at('12:00'),
  member,
  ...extra,
});

const MARIA = {
  id: 501,
  firstName: 'Maria',
  lastName: 'Lopez',
  email: 'maria@example.com',
};
const JOHN = { id: 502, firstName: 'John', lastName: 'Park', email: 'john@example.com' };
const NAMELESS = { id: 503, email: 'nobody@example.com' };

const FIELDS: Row[] = [
  {
    key: 'heat',
    label: 'Heat',
    kind: 'choice',
    options: ['Gentle', 'Hot'],
    section: 'About them',
    hint: null,
    show_on_roster: true,
    sort_order: 10,
    archived: false,
  },
  {
    key: 'scents',
    label: 'Scents',
    kind: 'multi_choice',
    options: ['Birch', 'Eucalyptus'],
    section: 'Preferences',
    hint: null,
    show_on_roster: false,
    sort_order: 20,
    archived: false,
  },
];
const MARIA_PROFILE: Row = {
  id: 'p-maria',
  momence_member_id: '501',
  email: 'maria@example.com',
  name: 'Maria Lopez',
  summary: 'Regular; call her at 555-123-4567 or maria@example.com',
  field_values: { heat: 'Hot', scents: ['Birch'] },
  created_by: 'ana@pyresauna.com',
  updated_by: 'ana@pyresauna.com',
  created_at: '2026-10-01T12:00:00Z',
  updated_at: '2026-11-20T12:00:00Z',
};
const NOTES: Row[] = [
  {
    id: 'n1',
    profile_id: 'p-maria',
    body: 'Loved the birch tonight',
    author_email: 'ana@pyresauna.com',
    created_at: '2026-11-20T12:00:00Z',
    updated_at: '2026-11-20T12:00:00Z',
  },
  {
    id: 'n2',
    profile_id: 'p-maria',
    body: 'Asked about the plunge',
    author_email: 'gone@pyresauna.com',
    created_at: '2026-11-01T12:00:00Z',
    updated_at: '2026-11-02T12:00:00Z',
  },
];

beforeEach(() => {
  settings.values = {
    'guests.profiles': true,
    'floor.checkpoints': [
      { id: 'warning-15', label: '15-minute warning', minutes: 15, from: 'before_end' },
    ],
  };
  for (const fn of Object.values(momence)) fn.mockReset();
  feed.fetchScheduleFeed.mockReset();
  floorMembers.loadFloorMembers.mockReset();
  feed.fetchScheduleFeed.mockResolvedValue({ sessions: [S10, S16, S18], appointments: [] });
  momence.fetchSessionBookings.mockImplementation(async (id: number) => {
    if (id === 1001) return [booking(1, JOHN)];
    if (id === 1002) {
      return [
        booking(2, MARIA, { checkedIn: true }),
        booking(3, NAMELESS),
        booking(4, JOHN, { cancelledAt: at('13:00') }),
      ];
    }
    return [];
  });
});

afterEach(() => {
  vi.useRealTimers();
});

// --- Access ---

describe('canRead', () => {
  it('is the /admin/guests grant, which guests:manage implies; admin alone is not enough', () => {
    for (const read of [guestSessionsRead, guestCheckinsRead, guestProfileRead]) {
      const can = (isAdmin: boolean, pages: string[]) =>
        read.canRead({ isAdmin, pages, source: 'db' });
      expect(can(false, ['/admin/guests'])).toBe(true);
      expect(can(false, ['guests:manage'])).toBe(true);
      expect(can(false, ['/admin/schedule'])).toBe(false);
      expect(can(true, [])).toBe(false);
    }
  });
});

describe('the guest profiles switch', () => {
  it("closes Who's coming and profiles, but not Check Ins", async () => {
    settings.values['guests.profiles'] = false;
    const { db } = fakeDb({});
    const sessions = await guestSessionsRead.read(db, reader, {});
    const profile = await guestProfileRead.read(db, reader, { name: 'Maria' });
    expect(sessions).toMatchObject({ status: 403 });
    expect(profile).toMatchObject({ status: 403 });
    expect(String((sessions as { error: string }).error)).toMatch(/guest_checkins/);
    expect(feed.fetchScheduleFeed).not.toHaveBeenCalled();
    expect(momence.fetchMembersFiltered).not.toHaveBeenCalled();

    vi.useFakeTimers({ now: Date.parse(at('21:30')), toFake: ['Date'] });
    momence.fetchHostSessions.mockResolvedValue([S16]);
    const checkins = await guestCheckinsRead.read(db, reader, {});
    expect(checkins).not.toHaveProperty('error');
  });
});

// --- Input parsing ---

describe('input parsing', () => {
  it('reads start times the way staff say them', () => {
    expect(parseClock('16:00')).toEqual({ minutes: 960, hourOnly: false });
    expect(parseClock('4pm')).toEqual({ minutes: 960, hourOnly: true });
    expect(parseClock('4:30 p.m.')).toEqual({ minutes: 990, hourOnly: false });
    expect(parseClock('4')).toEqual({ minutes: 960, hourOnly: true });
    expect(parseClock('9')).toEqual({ minutes: 540, hourOnly: true });
    expect(parseClock('12am')).toEqual({ minutes: 0, hourOnly: true });
    expect(parseClock('25:00')).toBeNull();
    expect(parseClock('soon')).toBeNull();
    expect(parseClock({ hour: 4 })).toBeNull();
  });

  it('defaults bad dates to today and understands today/tomorrow/yesterday', () => {
    expect(parseDay(undefined, '2026-12-01')).toBe('2026-12-01');
    expect(parseDay('2026-02-31', '2026-12-01')).toBe('2026-12-01');
    expect(parseDay('next week', '2026-12-01')).toBe('2026-12-01');
    expect(parseDay('Tomorrow', '2026-12-01')).toBe('2026-12-02');
    expect(parseDay('yesterday', '2026-12-01')).toBe('2026-11-30');
    expect(parseDay('2026-12-24', '2026-12-01')).toBe('2026-12-24');
  });

  it('caps limits and strings, and ignores unknown values', () => {
    expect(limitOf(undefined, 30, 60)).toBe(30);
    expect(limitOf(1000, 30, 60)).toBe(60);
    expect(limitOf(-3, 30, 60)).toBe(1);
    expect(limitOf('12', 30, 60)).toBe(12);
    expect(limitOf('lots', 30, 60)).toBe(30);
    const filter = parseSessionFilter({ session: 'x'.repeat(500), partOfDay: 'midnight' });
    expect(filter.words[0].length).toBeLessThanOrEqual(80);
    expect(filter.partOfDay).toBeNull();
    expect(parseSessionFilter({ session: '1002' }).sessionId).toBe('1002');
  });

  it('matches sessions by id, name words, start hour and part of day (Eastern)', () => {
    const s16 = { id: '1002', name: 'Guided Sound Bath', startsAt: S16.startsAt };
    expect(matchesSession(s16, parseSessionFilter({ time: '4pm' }))).toBe(true);
    expect(matchesSession(s16, parseSessionFilter({ time: '16:30' }))).toBe(false);
    expect(matchesSession(s16, parseSessionFilter({ partOfDay: 'afternoon' }))).toBe(true);
    expect(matchesSession(s16, parseSessionFilter({ partOfDay: 'morning' }))).toBe(false);
    expect(matchesSession(s16, parseSessionFilter({ session: 'sound guided' }))).toBe(true);
    expect(matchesSession(s16, parseSessionFilter({ session: 'silent' }))).toBe(false);
    expect(matchesSession(s16, parseSessionFilter({ session: '1001' }))).toBe(false);
  });

  it('check-ins: the floor shows who is here; a day or session shows everyone', () => {
    expect(parseCheckinsInput({}, '2026-12-01')).toMatchObject({
      view: { kind: 'floor' },
      status: 'here',
      limit: 40,
    });
    expect(parseCheckinsInput({ date: 'tomorrow' }, '2026-12-01')).toMatchObject({
      view: { kind: 'day', date: '2026-12-02' },
      status: 'all',
    });
    expect(parseCheckinsInput({ view: 'bogus', status: 'nope' }, '2026-12-01')).toMatchObject({
      view: { kind: 'floor' },
      status: 'here',
    });
    expect(parseCheckinsInput({ view: 'current', limit: 999 }, '2026-12-01').limit).toBe(100);
  });

  it('profile: include narrows to known parts, defaulting to all', () => {
    expect([...parseProfileInput({}).include].sort()).toEqual([
      'notes',
      'preferences',
      'purchases',
      'visits',
    ]);
    expect([...parseProfileInput({ include: 'notes, bogus' }).include]).toEqual(['notes']);
    expect(parseProfileInput({ memberId: 'abc' }).memberId).toBeNull();
    expect(parseProfileInput({ memberId: 501 }).memberId).toBe('501');
    expect(parseProfileInput({ notesLimit: 500 }).notesLimit).toBe(50);
  });
});

describe('privacy helpers', () => {
  it('never shows an email as a name', () => {
    expect(guestName('maria@example.com', 'Maria Lopez')).toBe('Maria Lopez');
    expect(guestName('maria@example.com')).toBe('Guest (no name on file)');
  });

  it('masks emails and phone numbers in free text, but not ordinary numbers', () => {
    expect(scrub('Call 555-123-4567 or maria@example.com')).toBe(
      'Call [phone removed] or [email removed]'
    );
    expect(scrub('3 rounds at 190 degrees')).toBe('3 rounds at 190 degrees');
    expect(scrub('x'.repeat(1000))?.length).toBe(400);
  });
});

// --- Who's coming ---

describe("guest_sessions (Who's coming)", () => {
  const tables = () => ({
    guest_profiles: [MARIA_PROFILE],
    guest_profile_fields: FIELDS,
    guest_profile_notes: NOTES,
  });

  it('lists the day with counts only when no filter narrows it to a few sessions', async () => {
    feed.fetchScheduleFeed.mockResolvedValue({ sessions: [S10, S16, S18, S19], appointments: [] });
    const { db } = fakeDb(tables());
    const result = (await guestSessionsRead.read(db, reader, { date: '2026-12-01' })) as Row;
    expect(feed.fetchScheduleFeed).toHaveBeenCalledWith('2026-12-01', '2026-12-01');
    expect(result).toMatchObject({ date: '2026-12-01', weekday: 'Tuesday', count: 4 });
    expect(result.totals).toEqual({ sessions: 4, booked: 5, capacity: 42 });
    expect(momence.fetchSessionBookings).not.toHaveBeenCalled();
    expect((result.sessions as Row[])[1]).toMatchObject({
      name: 'Guided Sound Bath',
      start: '4:00 PM',
      booked: 3,
      spotsLeft: 7,
    });
    expect(result.notes).toBeDefined();
  });

  it('"who is in the 4pm": one session, its roster, profile highlights, no contact details', async () => {
    const { db, writes } = fakeDb(tables());
    const result = (await guestSessionsRead.read(db, reader, {
      date: '2026-12-01',
      time: '4pm',
    })) as Row;
    expect(momence.fetchSessionBookings).toHaveBeenCalledTimes(1);
    expect(momence.fetchHostMember).not.toHaveBeenCalled();
    const sessions = result.sessions as Row[];
    expect(sessions).toHaveLength(1);
    const roster = sessions[0].roster as Row;
    expect(roster).toMatchObject({ people: 2, checkedIn: 1, truncated: false });
    const guests = roster.guests as Row[];
    expect(guests.map((g) => g.name)).toEqual(['Guest (no name on file)', 'Maria Lopez']);
    expect(guests[1]).toMatchObject({
      memberId: '501',
      hasProfile: true,
      checkedIn: true,
      preferences: ['Heat: Hot'],
      summary: 'Regular; call her at [phone removed] or [email removed]',
      latestNote: { text: 'Loved the birch tonight', by: 'Ana Ruiz', date: '2026-11-20' },
      url: '/admin/guests/501',
    });
    expect(writes).toEqual([]);
    expectNoContact(result);
  });

  it('roster: false keeps it to counts; roster: true loads them; the empty session costs nothing', async () => {
    const { db } = fakeDb(tables());
    const counts = (await guestSessionsRead.read(db, reader, {
      date: '2026-12-01',
      time: '4pm',
      roster: false,
    })) as Row;
    expect((counts.sessions as Row[])[0]).not.toHaveProperty('roster');
    expect(momence.fetchSessionBookings).not.toHaveBeenCalled();

    const all = (await guestSessionsRead.read(db, reader, {
      date: '2026-12-01',
      roster: true,
    })) as Row;
    expect((all.sessions as Row[]).every((s) => 'roster' in s)).toBe(true);
    expect(momence.fetchSessionBookings).toHaveBeenCalledTimes(2); // not the 0-booked 6pm
  });

  it('a guest name finds only the sessions they are booked on', async () => {
    const { db } = fakeDb(tables());
    const result = (await guestSessionsRead.read(db, reader, {
      date: '2026-12-01',
      guest: 'john',
    })) as Row;
    const sessions = result.sessions as Row[];
    // John's 4pm booking is cancelled, so only the 10am.
    expect(sessions.map((s) => s.name)).toEqual(['Social Sauna']);
    expect((sessions[0].roster as Row).guests).toEqual([
      expect.objectContaining({ name: 'John Park', hasProfile: false }),
    ]);
  });

  it('partOfDay and the session limit narrow the list', async () => {
    const { db } = fakeDb(tables());
    const evening = (await guestSessionsRead.read(db, reader, {
      date: '2026-12-01',
      partOfDay: 'evening',
      roster: false,
    })) as Row;
    expect((evening.sessions as Row[]).map((s) => s.name)).toEqual(['Silent Sauna']);
    const limited = (await guestSessionsRead.read(db, reader, {
      date: '2026-12-01',
      limit: 1,
      roster: false,
    })) as Row;
    expect(limited).toMatchObject({ count: 1, truncated: true });
  });

  it('detail adds first visit and standing from Momence, still without contact details', async () => {
    momence.fetchHostMember.mockImplementation(async (id: number) => ({
      ...(id === 501 ? MARIA : JOHN),
      phoneNumber: '555-000-1111',
      visits: { total: 9, totalVisits: id === 501 ? 1 : 0 },
      customerTags: [{ id: 1, name: 'Regular' }],
      customerFields: [],
    }));
    momence.fetchMemberActivePacks.mockResolvedValue([]);
    const { db } = fakeDb(tables());
    const result = (await guestSessionsRead.read(db, reader, {
      date: '2026-12-01',
      time: '4pm',
      detail: true,
    })) as Row;
    const roster = (result.sessions as Row[])[0].roster as Row;
    const maria = (roster.guests as Row[]).find((g) => g.name === 'Maria Lopez');
    expect(maria).toMatchObject({ firstVisit: true, standing: 'Drop-in', tags: ['Regular'] });
    expect(roster.firstVisits).toBeGreaterThanOrEqual(1);
    expectNoContact(result);
  });

  it('says so when Momence is down', async () => {
    feed.fetchScheduleFeed.mockRejectedValue(new Error('boom'));
    const { db } = fakeDb(tables());
    expect(await guestSessionsRead.read(db, reader, {})).toMatchObject({ status: 502 });
  });
});

// --- Check Ins ---

describe('guest_checkins (Check Ins)', () => {
  // 4:50 PM ET: the 4pm Sound Bath (90 min) has 40 min left; 10am is long over.
  const NOW = at('21:50');
  const checkinRows = (): Row[] => [
    {
      booking_id: '2',
      session_id: '1002',
      member_id: '501',
      checked_in_at: at('21:00'),
      session_minutes: null,
      checkpoints_done: {},
      moved_from_booking_id: null,
      moved_from_session_id: null,
      checked_out_at: null,
      checked_out_by: null,
      updated_by: 'ana@pyresauna.com',
      created_at: at('21:00'),
      updated_at: at('21:00'),
    },
  ];

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse(NOW), toFake: ['Date'] });
    momence.fetchHostSessions.mockResolvedValue([S10, S16, S18]);
  });

  it('who is here now: checked-in guests with time left, nothing written', async () => {
    const { db, writes } = fakeDb({ guest_floor_checkins: checkinRows() });
    const result = (await guestCheckinsRead.read(db, reader, {})) as Row;
    expect(result).toMatchObject({ view: 'floor', status: 'here', count: 1, now: '4:50 PM' });
    expect((result.guests as Row[])[0]).toMatchObject({
      name: 'Maria Lopez',
      status: 'in',
      session: 'Guided Sound Bath',
      checkedInAt: '4:00 PM',
      endsAt: '5:30 PM',
      minutesLeft: 40,
      checkInsDue: [],
      nextCheckIn: { label: '15-minute warning', at: '5:15 PM' },
    });
    expect(result.totals).toMatchObject({ here: 1, waiting: 1 });
    expect(result.checkIns).toEqual(['15-minute warning']);
    expect(writes).toEqual([]);
    expectNoContact(result);
  });

  it('whose time is up: a due check-in, then over time', async () => {
    vi.setSystemTime(Date.parse(at('22:20'))); // 5:20 PM: warning due at 5:15
    const { db } = fakeDb({ guest_floor_checkins: checkinRows() });
    const due = (await guestCheckinsRead.read(db, reader, { status: 'attention' })) as Row;
    expect((due.guests as Row[])[0]).toMatchObject({
      status: 'due',
      checkInsDue: ['15-minute warning'],
      minutesLeft: 10,
    });

    vi.setSystemTime(Date.parse(at('22:40'))); // 5:40 PM, warning marked done
    const rows = checkinRows();
    rows[0].checkpoints_done = { 'warning-15': { at: at('22:16'), by: 'ana@pyresauna.com' } };
    const { db: db2 } = fakeDb({ guest_floor_checkins: rows });
    const over = (await guestCheckinsRead.read(db2, reader, { status: 'over' })) as Row;
    expect((over.guests as Row[])[0]).toMatchObject({
      status: 'over',
      minutesOver: 10,
      checkInsDone: ['15-minute warning'],
    });
    expectNoContact(over);
  });

  it('waiting, all, the guest filter and the limit', async () => {
    const { db } = fakeDb({ guest_floor_checkins: checkinRows() });
    const waiting = (await guestCheckinsRead.read(db, reader, { status: 'waiting' })) as Row;
    expect((waiting.guests as Row[]).map((g) => g.name)).toEqual(['Guest (no name on file)']);

    // The 10am is outside the floor's four hours; the whole day has it.
    const floor = (await guestCheckinsRead.read(db, reader, { status: 'all' })) as Row;
    expect((floor.guests as Row[]).map((g) => g.status)).toEqual(['in', 'waiting']);
    const all = (await guestCheckinsRead.read(db, reader, {
      view: 'day',
      date: '2026-12-01',
    })) as Row;
    expect(all.status).toBe('all');
    expect((all.guests as Row[]).map((g) => g.status)).toEqual(['in', 'waiting', 'no_show']);

    const john = (await guestCheckinsRead.read(db, reader, {
      date: '2026-12-01',
      guest: 'John',
    })) as Row;
    expect((john.guests as Row[]).map((g) => [g.name, g.session])).toEqual([
      ['John Park', 'Social Sauna'],
    ]);

    const one = (await guestCheckinsRead.read(db, reader, {
      date: '2026-12-01',
      limit: 1,
    })) as Row;
    expect(one).toMatchObject({ count: 3, truncated: true });
    expectNoContact(all);
  });

  it('a session filter skips bookings for sessions that cannot matter', async () => {
    const { db } = fakeDb({ guest_floor_checkins: checkinRows() });
    const result = (await guestCheckinsRead.read(db, reader, {
      time: '4pm',
      status: 'all',
    })) as Row;
    expect(momence.fetchSessionBookings).toHaveBeenCalledTimes(1);
    expect(momence.fetchSessionBookings).toHaveBeenCalledWith(1002);
    expect((result.sessions as Row[]).map((s) => s.name)).toEqual(['Guided Sound Bath']);
  });

  it('detail adds plan and first visit for the guests shown only', async () => {
    floorMembers.loadFloorMembers.mockResolvedValue({
      '501': {
        firstVisit: false,
        plan: {
          kind: 'credits',
          name: '5 Pack',
          creditsLeft: 3,
          creditsTotal: 5,
          moneyLeft: 40,
          frozen: false,
          intro: null,
        },
      },
    });
    const { db } = fakeDb({ guest_floor_checkins: checkinRows() });
    const result = (await guestCheckinsRead.read(db, reader, { detail: true })) as Row;
    expect(floorMembers.loadFloorMembers).toHaveBeenCalledWith(
      [expect.objectContaining({ memberId: '501' })],
      expect.any(Number)
    );
    const maria = (result.guests as Row[])[0];
    expect(maria).toMatchObject({
      firstVisit: false,
      plan: { kind: 'credits', name: '5 Pack', creditsLeft: 3 },
    });
    expect(JSON.stringify(maria)).not.toMatch(/moneyLeft/);
  });

  it('classifies like the island: checked out, gone, no-show', () => {
    const session = {
      id: '1001',
      name: 'Social Sauna',
      startsAt: S10.startsAt,
      endsAt: S10.endsAt,
      minutes: 90,
    };
    const base = {
      bookingId: '9',
      sessionId: '1001',
      memberId: '',
      name: 'X',
      seats: 1,
      checkedIn: true,
      checkedInAt: at('15:00'),
      estimated: false,
      minutes: 90,
      customMinutes: false,
      checkpointsDone: {},
      checkedOutAt: null,
      movedFrom: null,
    };
    const now = Date.parse(NOW);
    expect(classifyGuest(base, session, [], now).status).toBe('gone');
    expect(classifyGuest({ ...base, checkedOutAt: at('16:30') }, session, [], now).status).toBe(
      'checked_out'
    );
    expect(
      classifyGuest({ ...base, checkedIn: false, checkedInAt: null }, session, [], now).status
    ).toBe('no_show');
  });

  it('keeps overlapping sessions when filtering, for moves between them', () => {
    const s = (id: string, start: string, end: string) => ({
      id,
      name: id,
      startsAt: at(start),
      endsAt: at(end),
      minutes: 60,
    });
    const sessions = [s('a', '15:00', '16:00'), s('b', '15:30', '17:00'), s('c', '18:00', '19:00')];
    expect(sessionsToLoad(sessions, parseSessionFilter({ session: 'a' })).map((x) => x.id)).toEqual(
      ['a', 'b']
    );
    expect(sessionsToLoad(sessions, parseSessionFilter({}))).toHaveLength(3);
  });
});

// --- Guest profiles ---

describe('guest_profile', () => {
  const tables = () => ({
    guest_profiles: [MARIA_PROFILE],
    guest_profile_fields: FIELDS,
    guest_profile_notes: NOTES,
  });

  function momenceFor(id: number) {
    momence.fetchHostMember.mockResolvedValue({
      ...(id === 501 ? MARIA : JOHN),
      phoneNumber: '555-987-6543',
      firstSeen: '2025-06-01T12:00:00Z',
      lastSeen: '2026-11-28T23:00:00Z',
      visits: { total: 12, totalVisits: 10 },
      customerTags: [{ id: 1, name: 'Regular' }],
      customerFields: [{ id: 1, label: 'Emergency contact', type: 'text', value: 'Ma 555-1111' }],
    });
    momence.fetchMemberActivePacks.mockResolvedValue([
      {
        id: 1,
        type: 'package-events',
        startDate: '2026-11-01',
        endDate: '2027-02-01T00:00:00Z',
        isFrozen: false,
        eventCreditsLeft: 3,
        eventCreditsTotal: 5,
        moneyCreditsLeft: null,
        moneyCreditsTotal: null,
        membership: { id: 9, name: '5 Pack' },
      },
    ]);
    momence.fetchMemberBoughtMemberships.mockResolvedValue(null);
    momence.fetchMemberSessions.mockResolvedValue([
      { name: 'Guided Sound Bath', startsAt: '2026-12-03T21:00:00Z', checkedIn: false },
      { name: 'Social Sauna', startsAt: '2026-11-25T23:00:00Z', checkedIn: true },
      { name: 'Social Sauna', startsAt: '2026-11-18T23:00:00Z', checkedIn: true },
      { name: 'Social Sauna', startsAt: '2026-11-11T23:00:00Z', checkedIn: true },
    ]);
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse(at('17:00')), toFake: ['Date'] });
  });

  it('an exact profile name opens it without asking Momence to search', async () => {
    momenceFor(501);
    const { db, writes } = fakeDb(tables());
    const result = (await guestProfileRead.read(db, reader, { name: 'maria lopez' })) as Row;
    expect(momence.fetchMembersFiltered).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      memberId: '501',
      name: 'Maria Lopez',
      hasProfile: true,
      url: '/admin/guests/501',
      profileUpdated: { date: '2026-11-20', by: 'Ana Ruiz' },
    });
    expect(result.preferences).toEqual([
      { section: 'About them', question: 'Heat', answer: 'Hot' },
      { section: 'Preferences', question: 'Scents', answer: 'Birch' },
    ]);
    expect(result.notes).toEqual([
      { text: 'Loved the birch tonight', by: 'Ana Ruiz', date: '2026-11-20' },
      { text: 'Asked about the plunge', by: 'a staff member', date: '2026-11-01', edited: true },
    ]);
    expect(result.momence).toMatchObject({
      visitsAttended: 10,
      tags: ['Regular'],
      favouriteType: 'Social',
      usually: 'Usually Wednesday evenings',
      standing: 'On a pack',
      activePurchases: [{ name: '5 Pack', sessionsLeft: 3, sessionsTotal: 5 }],
      upcoming: [{ session: 'Guided Sound Bath', date: '2026-12-03', time: '4:00 PM' }],
    });
    expect((result.momence as Row).recentVisits).toHaveLength(3);
    expect(writes).toEqual([]);
    expectNoContact(result);
    expect(JSON.stringify(result)).not.toMatch(/Emergency|maria@/);
  });

  it('include: notes reads only our notes — no Momence calls at all', async () => {
    const { db } = fakeDb(tables());
    const result = (await guestProfileRead.read(db, reader, {
      memberId: '501',
      include: ['notes'],
      notesLimit: 1,
    })) as Row;
    expect(momence.fetchHostMember).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty('preferences');
    expect(result).not.toHaveProperty('momence');
    expect(result).toMatchObject({ notesCount: 2, notesTruncated: true });
    expect(result.notes).toHaveLength(1);
  });

  it('several matches come back as a short list to choose from', async () => {
    momence.fetchMembersFiltered.mockResolvedValue({
      members: [
        { ...MARIA, lastSeen: '2026-11-28T23:00:00Z', phoneNumber: '555-0000' },
        {
          id: 777,
          firstName: 'Maria',
          lastName: 'Chen',
          email: 'mc@example.com',
          lastSeen: '2026-10-01T12:00:00Z',
          phoneNumber: '555-2222',
        },
      ],
      totalCount: 2,
    });
    const { db } = fakeDb(tables());
    const result = (await guestProfileRead.read(db, reader, { name: 'Maria' })) as Row;
    expect(result).toMatchObject({ count: 2, truncated: false });
    expect(result.matches).toEqual([
      expect.objectContaining({ memberId: '501', name: 'Maria Lopez', hasProfile: true }),
      expect.objectContaining({ memberId: '777', name: 'Maria Chen', hasProfile: false }),
    ]);
    expectNoContact(result);
  });

  it('one Momence-only match opens that guest, profile or not', async () => {
    momence.fetchMembersFiltered.mockResolvedValue({
      members: [{ ...JOHN, lastSeen: '2026-11-28T23:00:00Z' }],
      totalCount: 1,
    });
    momenceFor(502);
    const { db } = fakeDb(tables());
    const result = (await guestProfileRead.read(db, reader, { name: 'John' })) as Row;
    expect(result).toMatchObject({ memberId: '502', name: 'John Park', hasProfile: false });
    expect(result.notes).toEqual([]);
    expectNoContact(result);
  });

  it('asks for a name or member id', async () => {
    const { db } = fakeDb(tables());
    expect(await guestProfileRead.read(db, reader, { name: ' m ' })).toHaveProperty('error');
    expect(pickGuest([], 'x')).toBeNull();
  });
});
