// Pyre Agent's email stats: the /admin/email grant, the window and filter
// parsing, grouping by template / journey / step / campaign / day, the
// newsletter's copies in the same log, the failure list,
// and that no recipient address ever leaves — not from a column, not from
// an error message.

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/email/journeys/store', () => ({ loadJourneys: async () => [] }));

const {
  emailStatsRead,
  likeEscape,
  matchJourneys,
  parseEmailStatsInput,
  readEmailStats,
  redactError,
  SEND_COLUMNS,
  shapeEmailStats,
} = await import('./email-stats');

type SendRow = Parameters<typeof shapeEmailStats>[0]['sends'][number];

const TODAY = '2026-12-01';
const READER = {
  email: 'me@pyresauna.com',
  access: { isAdmin: false, pages: ['/admin/email'], source: 'db' as const },
};

const JOURNEYS = [
  {
    id: 'welcome',
    name: 'Welcome series',
    steps: [
      { key: 'day-1', name: 'Day 1 hello' },
      { key: 'day-7', name: 'Week one check-in' },
    ],
  },
  { id: 'win-back', name: 'Win back lapsed guests', steps: [{ key: 'w1', name: 'Miss you' }] },
];

function send(extra: Partial<SendRow>): SendRow {
  return {
    sent_at: '2026-11-30T15:00:00Z',
    status: 'sent',
    kind: 'transactional',
    template: 'confirmation',
    journey_id: null,
    step_id: null,
    campaign: null,
    error: null,
    delivered_at: '2026-11-30T15:00:05Z',
    opened_at: null,
    clicked_at: null,
    bounced_at: null,
    ...extra,
  };
}

const opened = { opened_at: '2026-11-30T16:00:00Z' };
const clicked = { opened_at: '2026-11-30T16:00:00Z', clicked_at: '2026-11-30T16:01:00Z' };
const welcome = (step: string, extra: Partial<SendRow> = {}) =>
  send({ template: 'journey', kind: 'marketing', journey_id: 'welcome', step_id: step, ...extra });
const winBack = (extra: Partial<SendRow> = {}) =>
  send({ template: 'journey', kind: 'marketing', journey_id: 'win-back', step_id: 'w1', ...extra });

const SENDS: SendRow[] = [
  send({ ...opened }),
  send({ ...clicked }),
  send({ sent_at: '2026-11-29T03:30:00Z' }), // 2026-11-28 evening, Eastern
  send({
    status: 'failed',
    delivered_at: null,
    sent_at: '2026-12-01T14:05:00Z',
    error: 'Invalid `to` field: guest.person@gmail.com is not a valid address',
  }),
  send({
    status: 'failed',
    template: 'sub-open-notice',
    delivered_at: null,
    error: 'Invalid `to` field: other@example.org is not a valid address',
  }),
  welcome('day-1', clicked),
  welcome('day-1', opened),
  welcome('day-7', opened),
  welcome('day-7', { bounced_at: '2026-11-30T15:00:09Z', delivered_at: null }),
  winBack(),
  winBack(),
  winBack({ ...opened }),
  winBack({ status: 'suppressed', delivered_at: null }),
];

const data = (extra: Partial<Parameters<typeof shapeEmailStats>[0]> = {}) => ({
  sends: SENDS,
  sendsTruncated: false,
  newSuppressions: { bounce: 1, unsubscribe: 2 },
  suppressionsTotal: 40,
  journeys: JOURNEYS,
  enrollments: null,
  enrollmentsTruncated: false,
  nowIso: '2026-12-01T17:00:00Z',
  ...extra,
});

function noAddresses(value: unknown) {
  const s = JSON.stringify(value);
  expect(s).not.toMatch(/@gmail\.com|@example\.org|@pyresauna\.com/);
}

describe('email stats grant', () => {
  it('is the /admin/email page, nothing else', () => {
    expect(emailStatsRead.canRead({ isAdmin: false, pages: ['/admin/email'] } as never)).toBe(true);
    expect(emailStatsRead.canRead({ isAdmin: true, pages: ['/admin/journeys'] } as never)).toBe(
      false
    );
    expect(emailStatsRead.canRead({ isAdmin: false, pages: [] } as never)).toBe(false);
  });
});

describe('email stats input', () => {
  it('defaults to the last 14 days ending today, grouped by template', () => {
    expect(parseEmailStatsInput({}, TODAY)).toMatchObject({
      from: '2026-11-18',
      to: TODAY,
      days: 14,
      groupBy: 'template',
      sortBy: 'sent',
      order: 'desc',
      minSent: 0,
      limit: 15,
      errors: 10,
      clipped: false,
    });
  });

  it('takes days, from/to, and clips to 90 days and to today', () => {
    expect(parseEmailStatsInput({ days: 1 }, TODAY)).toMatchObject({
      from: TODAY,
      to: TODAY,
      days: 1,
    });
    expect(parseEmailStatsInput({ days: '7' }, TODAY)).toMatchObject({
      from: '2026-11-25',
      days: 7,
    });
    expect(parseEmailStatsInput({ from: '2026-11-23', to: '2026-11-29' }, TODAY)).toMatchObject({
      from: '2026-11-23',
      to: '2026-11-29',
      days: 7,
    });
    expect(parseEmailStatsInput({ from: '2026-11-29', to: '2026-11-23' }, TODAY)).toMatchObject({
      from: '2026-11-23',
      to: '2026-11-29',
    });
    expect(parseEmailStatsInput({ days: 400 }, TODAY)).toMatchObject({ days: 90, clipped: true });
    expect(parseEmailStatsInput({ from: '2025-01-01', to: TODAY }, TODAY)).toMatchObject({
      from: '2026-09-03',
      days: 90,
      clipped: true,
    });
    expect(parseEmailStatsInput({ to: '2027-03-01' }, TODAY).to).toBe(TODAY);
    expect(parseEmailStatsInput({ from: 'last week' }, TODAY).from).toBe('2026-11-18');
  });

  it('reads group, sort, kind and limits defensively', () => {
    const p = parseEmailStatsInput(
      {
        groupBy: 'journeys',
        sortBy: 'openrate',
        order: 'asc',
        kind: 'Marketing',
        limit: 1e6,
        errors: -4,
      },
      TODAY
    );
    expect(p).toMatchObject({
      groupBy: 'journey',
      sortBy: 'openRate',
      order: 'asc',
      kind: 'marketing',
      minSent: 5,
      limit: 100,
      errors: 0,
    });
    expect(parseEmailStatsInput({ groupBy: 'daily' }, TODAY)).toMatchObject({
      groupBy: 'day',
      chronological: true,
      limit: 90,
    });
    expect(
      parseEmailStatsInput({ groupBy: 'weird', sortBy: 'weird', kind: 'x' }, TODAY)
    ).toMatchObject({
      groupBy: 'template',
      sortBy: 'sent',
      kind: null,
    });
    expect(parseEmailStatsInput({ template: `  ${'Z'.repeat(300)}` }, TODAY).template).toHaveLength(
      80
    );
  });
});

describe('email stats shaping', () => {
  it('totals the window with rates per send and per attempt', () => {
    const out = shapeEmailStats(data(), parseEmailStatsInput({ groupBy: 'none' }, TODAY), null);
    expect(out.totals).toMatchObject({
      sent: 10,
      failed: 2,
      suppressed: 1,
      opened: 6,
      clicked: 2,
      bounced: 1,
      failureRate: 16.7,
      openRate: 60,
      clickRate: 20,
      bounceRate: 10,
    });
    expect(out).not.toHaveProperty('groups');
    expect(out.suppressions).toEqual({
      newInWindow: 3,
      newByReason: { bounce: 1, unsubscribe: 2 },
      total: 40,
    });
  });

  it('groups by template, busiest first', () => {
    const out = shapeEmailStats(data(), parseEmailStatsInput({}, TODAY), null);
    expect(out.groups?.map((g) => g.template)).toEqual([
      'journey',
      'confirmation',
      'sub-open-notice',
    ]);
    expect(out.groups?.[1]).toMatchObject({
      sent: 3,
      failed: 1,
      kind: 'transactional',
      failureRate: 25,
    });
  });

  it('groups by journey by name, and ranks the worst open rate', () => {
    const out = shapeEmailStats(
      data(),
      parseEmailStatsInput(
        { groupBy: 'journey', sortBy: 'openRate', order: 'asc', minSent: 1 },
        TODAY
      ),
      null
    );
    expect(out.groups?.map((g) => g.journey)).toEqual([
      'Win back lapsed guests',
      'Not in a journey',
      'Welcome series',
    ]);
    expect(out.groups?.[0]).toMatchObject({ sent: 3, openRate: 33.3 });
    // The default minSent for a rate sort (5) leaves the small groups out, and says so.
    const strict = shapeEmailStats(
      data(),
      parseEmailStatsInput({ groupBy: 'journey', sortBy: 'openRate', order: 'asc' }, TODAY),
      null
    );
    expect(strict.groups).toEqual([]);
    expect(strict.notes.join(' ')).toMatch(/fewer than 5 sends/);
  });

  it('adds enrollment state to the journey groups when it was read', () => {
    const out = shapeEmailStats(
      data({
        enrollments: [
          { journey_id: 'welcome', status: 'active', next_at: '2026-11-30T00:00:00Z' },
          { journey_id: 'welcome', status: 'completed', next_at: null },
          { journey_id: 'dormant', status: 'active', next_at: '2026-12-09T00:00:00Z' },
        ],
      }),
      parseEmailStatsInput({ groupBy: 'journey' }, TODAY),
      null
    );
    const welcomeGroup = out.groups?.find((g) => g.journey === 'Welcome series');
    expect(welcomeGroup).toMatchObject({
      enrollments: { active: 1, completed: 1, exited: 0, overdue: 1 },
    });
    expect(out.groups?.find((g) => g.journey === 'dormant')).toMatchObject({ sent: 0 });
  });

  it('groups one journey by step, with step names', () => {
    const ids = new Set(matchJourneys(JOURNEYS, 'welcome').map((j) => j.id));
    const out = shapeEmailStats(
      data(),
      parseEmailStatsInput({ groupBy: 'step', journey: 'welcome' }, TODAY),
      ids
    );
    expect(out.groups?.map((g) => g.step)).toEqual(['Day 1 hello', 'Week one check-in']);
    expect(out.totals.sent).toBe(4);
    expect(out.url).toBe('/admin/journeys/welcome');
  });

  it('groups by Eastern day, in date order', () => {
    const out = shapeEmailStats(
      data(),
      parseEmailStatsInput({ groupBy: 'day', template: 'confirm' }, TODAY),
      null
    );
    expect(out.groups?.map((g) => [g.date, g.sent, g.failed])).toEqual([
      ['2026-11-28', 1, 0],
      ['2026-11-30', 2, 0],
      ['2026-12-01', 0, 1],
    ]);
  });

  it('filters by kind, template and campaign', () => {
    expect(
      shapeEmailStats(data(), parseEmailStatsInput({ kind: 'marketing' }, TODAY), null).totals.sent
    ).toBe(7);
    expect(
      shapeEmailStats(data(), parseEmailStatsInput({ template: 'SUB-open' }, TODAY), null).totals
        .failed
    ).toBe(1);
    expect(
      shapeEmailStats(data(), parseEmailStatsInput({ campaign: 'nope' }, TODAY), null).totals.sent
    ).toBe(0);
  });

  it('groups by campaign, with the newsletter as template newsletter', () => {
    const issue = (extra: Partial<SendRow> = {}) =>
      send({ template: 'newsletter', kind: 'marketing', campaign: 'newsletter-2026-11', ...extra });
    const sends = [
      ...SENDS,
      issue(clicked),
      issue(),
      issue({ status: 'failed', delivered_at: null }),
      winBack({ campaign: 'win-back' }),
    ];
    const out = shapeEmailStats(
      data({ sends }),
      parseEmailStatsInput({ groupBy: 'campaigns', kind: 'marketing' }, TODAY),
      null
    );
    expect(out.groupBy).toBe('campaign');
    expect(out.groups?.find((g) => g.campaign === 'newsletter-2026-11')).toMatchObject({
      sent: 2,
      failed: 1,
      clicked: 1,
    });
    expect(out.groups?.find((g) => g.campaign === 'No campaign')).toBeDefined();

    const one = shapeEmailStats(
      data({ sends }),
      parseEmailStatsInput({ campaign: 'newsletter-2026-11', groupBy: 'template' }, TODAY),
      null
    );
    expect(one.groups).toEqual([expect.objectContaining({ template: 'newsletter', sent: 2 })]);
    expect(one.notes.join(' ')).not.toMatch(/broadcast/i);
    expect(one.notes.join(' ')).toMatch(/newsletter/);
  });

  it('lists failures newest first with the template and error, never the address', () => {
    const out = shapeEmailStats(data(), parseEmailStatsInput({}, TODAY), null);
    expect(out.failures?.[0]).toEqual({
      at: '2026-12-01 09:05',
      template: 'confirmation',
      error: 'Invalid `to` field: [address] is not a valid address',
    });
    expect(out.topErrors).toEqual([
      { error: 'Invalid `to` field: [address] is not a valid address', count: 2 },
    ]);
    noAddresses(out);
    const limited = shapeEmailStats(data(), parseEmailStatsInput({ errors: 1 }, TODAY), null);
    expect(limited.failures).toHaveLength(1);
    expect(limited.truncated).toBe(true);
    expect(
      shapeEmailStats(data(), parseEmailStatsInput({ errors: 0 }, TODAY), null)
    ).not.toHaveProperty('failures');
  });

  it('masks addresses in any error text and caps it', () => {
    expect(redactError('bounce for <Jane.Doe+x@sub.mail.co.uk>')).toBe('bounce for <[address]>');
    expect(redactError(null)).toBeNull();
    expect(redactError('x'.repeat(500))?.length).toBe(201);
  });

  it('limits groups and flags truncation', () => {
    const out = shapeEmailStats(data(), parseEmailStatsInput({ limit: 1 }, TODAY), null);
    expect(out.groups).toHaveLength(1);
    expect(out.count).toBe(3);
    expect(out.truncated).toBe(true);
  });
});

// A chainable stand-in for the Supabase query builder that records each call.
function fakeDb(
  results: Record<string, { data?: unknown; count?: number; error?: { message: string } | null }>
) {
  const calls: Array<{ table: string; method: string; args: unknown[] }> = [];
  const db = {
    from(table: string) {
      const builder: Record<string, unknown> = {};
      for (const method of ['select', 'gte', 'lt', 'eq', 'in', 'ilike', 'order', 'range']) {
        builder[method] = (...args: unknown[]) => {
          calls.push({ table, method, args });
          return builder;
        };
      }
      // biome-ignore lint/suspicious/noThenProperty: stands in for the awaitable query builder
      builder.then = (resolve: (v: unknown) => void) =>
        resolve({ data: null, count: null, error: null, ...results[table] });
      return builder;
    },
  };
  return { db: db as never, calls };
}

describe('email stats read', () => {
  it('queries the window without any email column, and filters by journey', async () => {
    const { db, calls } = fakeDb({
      email_sends: { data: SENDS.filter((s) => s.journey_id === 'welcome') },
      email_suppressions: { data: [{ reason: 'bounce' }], count: 12 },
      journey_enrollments: { data: [] },
    });
    const out = (await readEmailStats(
      db,
      READER,
      { journey: 'welcome series', days: 7, groupBy: 'journey' },
      { journeys: async () => JOURNEYS },
      TODAY
    )) as Record<string, unknown>;
    const selects = calls.filter((c) => c.method === 'select').map((c) => String(c.args[0]));
    expect(selects).toContain(SEND_COLUMNS);
    for (const s of selects) expect(s).not.toMatch(/\bemail\b|member_id/);
    expect(calls).toContainEqual({
      table: 'email_sends',
      method: 'gte',
      args: ['sent_at', '2026-11-25T05:00:00.000Z'],
    });
    expect(calls).toContainEqual({
      table: 'email_sends',
      method: 'lt',
      args: ['sent_at', '2026-12-02T05:00:00.000Z'],
    });
    expect(calls).toContainEqual({
      table: 'email_sends',
      method: 'in',
      args: ['journey_id', ['welcome']],
    });
    expect(calls.some((c) => c.table === 'journey_enrollments')).toBe(true);
    expect(out).toMatchObject({ totals: { sent: 4 }, suppressions: { newInWindow: 1, total: 12 } });
    noAddresses(out);
  });

  it('filters a campaign in the query, its wildcards matched literally', async () => {
    const { db, calls } = fakeDb({
      email_sends: { data: [] },
      email_suppressions: { data: [], count: 0 },
    });
    await readEmailStats(
      db,
      READER,
      { campaign: 'Spring_50%' },
      { journeys: async () => [] },
      TODAY
    );
    expect(calls).toContainEqual({
      table: 'email_sends',
      method: 'ilike',
      args: ['campaign', '%spring\\_50\\%%'],
    });
    expect(likeEscape('a\\b')).toBe('a\\\\b');
  });

  it('skips enrollments unless grouping by journey, and reports query errors', async () => {
    const { db, calls } = fakeDb({
      email_sends: { data: [] },
      email_suppressions: { data: [], count: 0 },
    });
    await readEmailStats(db, READER, {}, { journeys: async () => [] }, TODAY);
    expect(calls.some((c) => c.table === 'journey_enrollments')).toBe(false);

    const broken = fakeDb({ email_sends: { error: { message: 'boom' } } });
    expect(
      await readEmailStats(broken.db, READER, {}, { journeys: async () => [] }, TODAY)
    ).toMatchObject({
      status: 500,
    });
  });
});
