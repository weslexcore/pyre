// Pyre Agent's schedule-lint read: the page's gate, the filters a question
// narrows by, and the shape the model reads. The shaping is pure; the read is
// run once end to end over a stubbed feed, rule store and roster.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MomenceEvent } from '@/lib/momence-events';
import type { Finding, LintReport, RuleInstance } from '@/lib/schedule-lint/types';

const fetchMomenceEvents = vi.fn<() => Promise<MomenceEvent[]>>();
vi.mock('@/lib/momence-events', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/momence-events')>()),
  fetchMomenceEvents: () => fetchMomenceEvents(),
}));

const listRuleRows = vi.fn();
const listResolutions = vi.fn();
vi.mock('@/lib/schedule-lint/store', () => ({
  listRuleRows: () => listRuleRows(),
  listResolutions: () => listResolutions(),
}));

const {
  DEFAULT_LINT_LIMIT,
  findingDate,
  horizonDaysFor,
  matchRules,
  parseLintInput,
  scheduleLintRead,
  shapeLint,
} = await import('./schedule-lint');
const { defaultRules } = await import('@/lib/schedule-lint/registry');

const access = (isAdmin: boolean, pages: string[]) => ({
  isAdmin,
  pages,
  source: 'db' as const,
});

const TODAY = '2026-12-01';
const RULES: RuleInstance[] = [
  ...defaultRules(),
  {
    id: 'custom-1',
    kind: 'opening-hours',
    label: 'Winter hours',
    enabled: false,
    params: {},
    builtIn: false,
  },
];

/** A Dec 2026 ET wall clock (EST, -05:00) as an ISO instant. */
const et = (date: string, time: string) => new Date(`${date}T${time}:00-05:00`).toISOString();

function session(title: string, date: string, start: string, end: string, type = 'open hours') {
  return {
    id: Math.floor(Math.random() * 1e6),
    title,
    type,
    startsAt: et(date, start),
    endsAt: et(date, end),
    location: 'Pyre Sauna',
    bookingCount: 3,
    capacity: 12,
    link: 'https://momence.com/s/1',
  };
}

function finding(over: Partial<Finding> & Pick<Finding, 'key'>): Finding {
  return {
    rule: 'untagged',
    ruleId: 'untagged',
    ruleLabel: 'Untagged sessions',
    severity: 'fix',
    session: session('Mystery session', '2026-12-03', '18:00', '19:00'),
    message: 'Mystery session has no type tag',
    ...over,
  };
}

const OVERLAP = finding({
  key: 'overlap:1',
  rule: 'special-event-overlap',
  ruleId: 'special-event-overlap',
  ruleLabel: 'Special event overlaps',
  severity: 'cancel',
  session: session('Open Hours', '2026-12-05', '19:00', '20:00'),
  context: session('DJ Night', '2026-12-05', '18:30', '22:00', 'special event'),
  message: 'Open Hours sits under DJ Night',
});
const UNTAGGED = finding({ key: 'untagged:2' });
const FAR = finding({
  key: 'untagged:3',
  session: session('Far session', '2026-12-20', '10:00', '11:00'),
  message: 'Far session has no type tag',
});
const HORIZON = finding({
  key: 'horizon-short:2026-12-12',
  rule: 'horizon-short',
  ruleId: 'horizon-short',
  ruleLabel: 'Schedule running out',
  severity: 'notice',
  session: null,
  message: 'Open Hours and Social are published through Sat, Dec 12 only',
});
const RESOLVED_DUP = finding({
  key: 'duplicate:4',
  rule: 'duplicate',
  ruleId: 'duplicate',
  ruleLabel: 'Duplicate sessions',
  severity: 'fix',
  session: session('Social', '2026-12-04', '20:00', '22:00', 'social'),
  message: 'Social is listed twice',
});

const REPORT: LintReport = {
  horizonStart: TODAY,
  horizonEnd: '2026-12-29',
  findings: [OVERLAP, UNTAGGED, FAR, HORIZON],
  resolved: [RESOLVED_DUP],
  digest: 'abc',
};

const RESOLUTIONS = new Map([
  [
    'duplicate:4',
    { note: 'Two rooms', resolvedBy: 'Ana Ruiz', resolvedAt: '2026-11-30T15:00:00Z' },
  ],
]);

describe('scheduleLintRead.canRead', () => {
  it('is the Schedule Lint page grant, as the page and the API check it', () => {
    expect(scheduleLintRead.canRead(access(false, ['/admin/schedule-lint']))).toBe(true);
    expect(scheduleLintRead.canRead(access(true, ['/admin/schedule-lint']))).toBe(true);
    // Admin is not a page: an admin without it is refused, like everyone else.
    expect(scheduleLintRead.canRead(access(true, ['/admin/schedule']))).toBe(false);
    expect(scheduleLintRead.canRead(access(false, ['schedule:manage']))).toBe(false);
    expect(scheduleLintRead.noAccess).toMatch(/Schedule Lint/);
  });
});

describe('parseLintInput', () => {
  it('defaults to the next two weeks, every rule, unresolved, 25 rows', () => {
    expect(parseLintInput({}, TODAY)).toEqual({
      from: TODAY,
      to: '2026-12-14',
      rules: [],
      severities: [],
      status: 'unresolved',
      query: '',
      includeDisabled: false,
      limit: DEFAULT_LINT_LIMIT,
    });
  });

  it('falls back on junk and keeps what makes sense', () => {
    const parsed = parseLintInput(
      {
        from: 'next week',
        to: 42,
        rule: { kind: 'x' },
        severity: 'urgent',
        status: 'maybe',
        limit: 'lots',
        includeDisabled: 'yes',
      },
      TODAY
    );
    expect(parsed).toMatchObject({
      from: TODAY,
      to: '2026-12-14',
      rules: [],
      severities: [],
      status: 'unresolved',
      includeDisabled: false,
      limit: DEFAULT_LINT_LIMIT,
    });
  });

  it('takes one day, swaps reversed edges, and never looks back or past 60 days', () => {
    expect(parseLintInput({ from: '2026-12-05', to: '2026-12-05' }, TODAY)).toMatchObject({
      from: '2026-12-05',
      to: '2026-12-05',
    });
    expect(parseLintInput({ from: '2026-12-10', to: '2026-12-04' }, TODAY)).toMatchObject({
      from: '2026-12-04',
      to: '2026-12-10',
    });
    expect(parseLintInput({ from: '2026-11-01', to: '2026-11-20' }, TODAY)).toMatchObject({
      from: TODAY,
      to: TODAY,
    });
    expect(parseLintInput({ to: '2027-06-01' }, TODAY)).toMatchObject({
      from: TODAY,
      to: '2027-01-29',
    });
    expect(parseLintInput({ from: '2026-12-08' }, TODAY)).toMatchObject({ to: '2026-12-21' });
  });

  it('reads severities, rules and status as strings or lists, trimmed and capped', () => {
    const parsed = parseLintInput(
      {
        severity: ['Cancel', 'notice', 'bogus'],
        rules: ' overlap , drafts ',
        status: 'ALL',
        query: `  ${'x'.repeat(200)}  `,
        limit: 1000,
        includeDisabled: true,
      },
      TODAY
    );
    expect(parsed.severities).toEqual(['cancel', 'notice']);
    expect(parsed.rules).toEqual(['overlap', 'drafts']);
    expect(parsed.status).toBe('all');
    expect(parsed.query).toHaveLength(80);
    expect(parsed.limit).toBe(100);
    expect(parsed.includeDisabled).toBe(true);
    expect(parseLintInput({ limit: 0 }, TODAY).limit).toBe(1);
    expect(parseLintInput({ status: 'resolved' }, TODAY).status).toBe('resolved');
  });
});

describe('horizonDaysFor', () => {
  it('scans at least the standard four weeks, further when the window does', () => {
    expect(horizonDaysFor(TODAY, '2026-12-05')).toBe(28);
    expect(horizonDaysFor(TODAY, '2027-01-29')).toBe(60);
  });
});

describe('matchRules', () => {
  it('matches kinds, aliases, ids and label words', () => {
    expect(matchRules(RULES, [])).toBeNull();
    expect([...(matchRules(RULES, ['overlaps']) ?? [])]).toEqual(['special-event-overlap']);
    expect([...(matchRules(RULES, ['draft']) ?? [])]).toEqual(['draft-soon']);
    expect([...(matchRules(RULES, ['custom-1']) ?? [])]).toEqual(['custom-1']);
    expect([...(matchRules(RULES, ['winter']) ?? [])]).toEqual(['custom-1']);
    expect([...(matchRules(RULES, ['opening hours']) ?? [])]).toEqual(['custom-1']);
    expect([...(matchRules(RULES, ['capacity']) ?? [])]).toContain('capacity-outlier');
    expect(matchRules(RULES, ['nonsense'])?.size).toBe(0);
  });
});

describe('shapeLint', () => {
  const shape = (input: Record<string, unknown>) =>
    shapeLint(REPORT, RULES, RESOLUTIONS, parseLintInput(input, TODAY));

  it('lists the unresolved findings in the window, schedule-wide ones included', () => {
    const out = shape({});
    expect(out.findings.map((f) => f.key)).toEqual([
      'overlap:1',
      'untagged:2',
      'horizon-short:2026-12-12',
    ]);
    expect(out).toMatchObject({
      count: 3,
      unresolved: 3,
      resolved: 0,
      truncated: false,
      bySeverity: { cancel: 1, fix: 1, notice: 1 },
      byRule: { 'Special event overlaps': 1, 'Untagged sessions': 1, 'Schedule running out': 1 },
    });
  });

  it('shows sessions in Eastern wall-clock time with the other party, no emails', () => {
    const [overlap] = shape({}).findings;
    expect(overlap).toMatchObject({
      rule: 'special-event-overlap',
      severity: 'cancel',
      resolved: false,
      session: {
        title: 'Open Hours',
        date: '2026-12-05',
        weekday: 'Sat',
        start: '19:00',
        end: '20:00',
        bookings: 3,
        capacity: 12,
      },
      relatedTo: { title: 'DJ Night', start: '18:30', end: '22:00' },
    });
    expect(JSON.stringify(shape({ status: 'all' }))).not.toMatch(/@/);
    expect(shape({}).findings[2]).toMatchObject({ scheduleWide: true });
  });

  it('narrows to one day ("any overlaps on Saturday?")', () => {
    const out = shape({ from: '2026-12-05', to: '2026-12-05', rule: 'overlap' });
    expect(out.findings.map((f) => f.key)).toEqual(['overlap:1']);
    expect(out.rules.map((r) => r.id)).toEqual(['special-event-overlap']);
  });

  it('widens the window on request', () => {
    expect(shape({ to: '2026-12-31' }).findings.map((f) => f.key)).toContain('untagged:3');
  });

  it('filters by severity and by words in the title or message', () => {
    expect(shape({ severity: 'notice' }).findings.map((f) => f.key)).toEqual([
      'horizon-short:2026-12-12',
    ]);
    expect(shape({ query: 'dj night' }).findings.map((f) => f.key)).toEqual(['overlap:1']);
  });

  it('shows resolved findings only when asked, with who resolved them by name', () => {
    const resolved = shape({ status: 'resolved' });
    expect(resolved.findings).toEqual([
      expect.objectContaining({
        key: 'duplicate:4',
        resolved: true,
        resolvedBy: 'Ana Ruiz',
        resolutionNote: 'Two rooms',
      }),
    ]);
    const all = shape({ status: 'all' });
    expect(all).toMatchObject({ count: 4, unresolved: 3, resolved: 1 });
  });

  it('cuts at the limit and says so', () => {
    const out = shape({ limit: 1 });
    expect(out.findings).toHaveLength(1);
    expect(out).toMatchObject({ count: 3, truncated: true });
  });

  it('dates a finding by its session, else its context', () => {
    expect(findingDate(OVERLAP)).toBe('2026-12-05');
    expect(findingDate(HORIZON)).toBeNull();
    expect(findingDate({ ...OVERLAP, session: null })).toBe('2026-12-05');
  });
});

// --- The read, end to end over stubs ---

function fakeDb(staff: Array<{ display_name: string; email: string | null }>) {
  return {
    from: (table: string) => {
      if (table !== 'staff') throw new Error(`unexpected table ${table}`);
      return { select: async () => ({ data: staff, error: null }) };
    },
  } as unknown as Parameters<typeof scheduleLintRead.read>[0];
}

const READER = {
  email: 'sam@pyresauna.com',
  access: { isAdmin: false, pages: ['/admin/schedule-lint'], source: 'db' as const },
};

let nextId = 500;
const event = (over: Partial<MomenceEvent>): MomenceEvent => ({
  id: nextId++,
  title: 'Open Hours',
  tags: ['Open Hours'],
  dateTime: et('2026-12-05', '19:00'),
  duration: 60,
  location: 'Pyre Sauna',
  capacity: 12,
  spotsRemaining: 10,
  ...over,
});

describe('scheduleLintRead.read', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T17:00:00Z'));
    listRuleRows.mockResolvedValue([]);
  });
  afterEach(() => {
    vi.useRealTimers();
    fetchMomenceEvents.mockReset();
  });

  it('runs the saved rules over the feed and names the resolver', async () => {
    fetchMomenceEvents.mockResolvedValue([
      event({ id: 1, title: 'DJ Night', tags: ['Special Event'], duration: 180 }),
      event({ id: 2 }),
      event({ id: 3, title: 'Mystery', tags: [], dateTime: et('2026-12-03', '18:00') }),
    ]);
    listResolutions.mockResolvedValue([
      {
        key: 'untagged:3',
        rule_id: 'untagged',
        summary: 'Mystery has no tag',
        note: 'Private booking',
        resolved_by: 'ANA@pyresauna.com',
        created_at: '2026-11-30T15:00:00Z',
        last_seen_at: '2026-11-30T15:00:00Z',
      },
    ]);
    const db = fakeDb([{ display_name: 'Ana Ruiz', email: 'ana@pyresauna.com' }]);

    const open = (await scheduleLintRead.read(db, READER, { rule: 'overlap' })) as Record<
      string,
      unknown
    >;
    expect(open.today).toBe(TODAY);
    expect(open.url).toBe('/admin/schedule-lint');
    expect(open.findings).toEqual([
      expect.objectContaining({
        rule: 'special-event-overlap',
        session: expect.objectContaining({ title: 'Open Hours', weekday: 'Sat' }),
        relatedTo: expect.objectContaining({ title: 'DJ Night' }),
      }),
    ]);

    const resolved = (await scheduleLintRead.read(db, READER, { status: 'resolved' })) as {
      findings: Array<Record<string, unknown>>;
    };
    expect(resolved.findings).toEqual([
      expect.objectContaining({ resolvedBy: 'Ana Ruiz', resolutionNote: 'Private booking' }),
    ]);
    expect(JSON.stringify(resolved)).not.toMatch(/@/);
  });

  it('answers a Momence outage with a 502 the model can relay', async () => {
    // Past the read's feed cache, so this call fetches again.
    vi.setSystemTime(new Date('2026-12-01T18:00:00Z'));
    fetchMomenceEvents.mockRejectedValue(new Error('Momence Events API returned 503'));
    listResolutions.mockResolvedValue([]);
    const out = await scheduleLintRead.read(fakeDb([]), READER, {});
    expect(out).toEqual({
      error: 'Could not read the Momence schedule: Momence Events API returned 503',
      status: 502,
    });
  });
});
