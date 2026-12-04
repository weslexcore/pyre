// Pyre Agent's campaign reads: the campaigns page's grant (journeys holders
// may open one campaign by id or slug), the list / detail / link-search
// shapes and their filters, and the performance report narrowed and grouped
// against each campaign's goals. No Redis, PostHog or creator email.

import type { UtmCampaign, UtmLink } from '@pyre/webhook-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@pyre/webhook-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pyre/webhook-core')>()),
  getRedis: () => null,
  listCampaignsWithLinks: async () => [],
}));
vi.mock('@/lib/campaigns/performance-report', () => ({
  getPerformanceReport: async () => null,
}));
vi.mock('@/lib/campaigns/server', () => ({
  shortUrlFor: (code: string) => `https://pyresauna.com/s/${code}`,
  loadShortLinkIndex: async () => ({ byCode: new Map(), bySlug: new Map() }),
  orphanShortlinks: () => [],
}));
vi.mock('@/lib/shortlinks/server', () => ({
  listStandaloneShortLinks: async () => ({ links: [], total: 0, truncated: false }),
}));

const {
  campaignsRead,
  campaignPerformanceRead,
  clicksOnlyReport,
  joinLinks,
  matchCampaigns,
  parseCampaignsInput,
  parsePerformanceInput,
  readCampaignPerformance,
  readCampaigns,
  reportDaysOf,
  shapePerformance,
} = await import('./campaigns');

type CampaignData = Awaited<ReturnType<NonNullable<Parameters<typeof readCampaigns>[2]>>>[number];
type Report = Parameters<typeof shapePerformance>[0];

const NOW = new Date('2026-12-01T17:00:00Z'); // today = 2026-12-01 Eastern
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterAll(() => vi.useRealTimers());

function campaign(id: string, name: string, extra: Partial<UtmCampaign> = {}): UtmCampaign {
  return {
    id,
    name,
    slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    type: 'event',
    status: 'active',
    destinationKind: 'events',
    destinationValue: '',
    destinationUrl: 'https://pyresauna.com/events',
    startsAt: '',
    endsAt: '',
    notes: '',
    goals: [],
    createdAt: Date.parse('2026-11-01T12:00:00Z'),
    createdBy: 'owner@pyresauna.com',
    updatedAt: 0,
    ...extra,
  };
}

function link(id: string, campaignId: string, extra: Partial<UtmLink> = {}): UtmLink {
  return {
    id,
    campaignId,
    label: '',
    url: `https://pyresauna.com/events?utm_campaign=x&utm_content=${id}`,
    destination: 'https://pyresauna.com/events',
    source: 'instagram',
    medium: 'social',
    campaign: 'x',
    term: '',
    content: id,
    placementKey: 'instagram-bio',
    variant: '',
    shortCode: '',
    qrStyle: '',
    createdAt: Date.parse('2026-11-02T12:00:00Z'),
    createdBy: 'staffer@pyresauna.com',
    ...extra,
  };
}

const HOLIDAY = campaign('c-hol', 'Holiday Gift Cards', {
  type: 'sale',
  startsAt: '2026-11-15',
  endsAt: '2026-12-31',
  goals: [
    { metric: 'bookings', target: 40 },
    { metric: 'clicks', target: 500 },
  ],
  notes: 'Push gift cards before the holidays.',
});
const WINTER = campaign('c-win', 'Winter Solstice Event', {
  startsAt: '2026-12-10',
  endsAt: '2026-12-21',
  createdAt: Date.parse('2026-11-20T12:00:00Z'),
});
const FALL = campaign('c-fall', 'Fall Open House', {
  startsAt: '2026-10-01',
  endsAt: '2026-10-31',
  createdAt: Date.parse('2026-09-20T12:00:00Z'),
});
const OLD = campaign('c-old', 'Summer Pop-up', {
  status: 'archived',
  createdAt: Date.parse('2026-06-01T12:00:00Z'),
});

const row = (l: UtmLink, clicks: number, code = '') => ({
  ...l,
  shortCode: code,
  shortUrl: code ? `https://pyresauna.com/s/${code}` : null,
  clicks,
});

const DATA: CampaignData[] = [
  {
    campaign: HOLIDAY,
    links: [
      row(link('l-bio', 'c-hol'), 120, 'holbio'),
      row(
        link('l-gym', 'c-hol', {
          placementKey: 'poster-url',
          source: 'print',
          medium: 'print',
          content: 'poster',
          label: 'Gym flyer at Brooklyn Boulders',
        }),
        30,
        'gymfly'
      ),
      row(
        link('l-qr', 'c-hol', {
          placementKey: 'qr-print',
          source: 'print',
          medium: 'qr',
          content: 'qr',
          variant: 'door',
        }),
        55,
        'holqr'
      ),
    ],
    orphans: [
      {
        code: 'oldhol',
        shortUrl: 'https://pyresauna.com/s/oldhol',
        url: 'https://pyresauna.com/?utm_campaign=holiday-gift-cards',
        label: 'Old one',
        clicks: 5,
      },
    ],
  },
  { campaign: WINTER, links: [row(link('l-w', 'c-win'), 3, 'win')], orphans: [] },
  { campaign: FALL, links: [], orphans: [] },
  { campaign: OLD, links: [], orphans: [] },
];

const CAMPAIGNS_ONLY = {
  email: 'a@pyresauna.com',
  access: { isAdmin: false, pages: ['/admin/campaigns'], source: 'db' as const },
};
const JOURNEYS_ONLY = {
  email: 'j@pyresauna.com',
  access: { isAdmin: false, pages: ['/admin/journeys'], source: 'db' as const },
};
const load = async () => DATA;
const noStandalone = async () => [];

function noEmails(value: unknown) {
  expect(JSON.stringify(value)).not.toMatch(/@pyresauna\.com/);
}

describe('campaign grants', () => {
  it('follows the campaigns API: the campaigns page (or its legacy grant) or journeys', () => {
    for (const read of [campaignsRead, campaignPerformanceRead]) {
      expect(read.canRead({ isAdmin: false, pages: ['/admin/campaigns'] } as never)).toBe(true);
      expect(read.canRead({ isAdmin: false, pages: ['/admin/utm-assist'] } as never)).toBe(true);
      expect(read.canRead({ isAdmin: false, pages: ['/admin/journeys'] } as never)).toBe(true);
      expect(read.canRead({ isAdmin: true, pages: ['/admin/email'] } as never)).toBe(false);
      expect(read.canRead({ isAdmin: false, pages: [] } as never)).toBe(false);
    }
  });

  it('lets a journeys-only reader open one campaign by id or slug, and nothing more', async () => {
    const list = await readCampaigns(JOURNEYS_ONLY, {}, load, noStandalone);
    expect(list).toMatchObject({ status: 403 });
    const byWords = await readCampaigns(JOURNEYS_ONLY, { campaign: 'holiday' }, load, noStandalone);
    expect(byWords).toMatchObject({ status: 404 });
    const bySlug = await readCampaigns(
      JOURNEYS_ONLY,
      { campaign: 'holiday-gift-cards' },
      load,
      noStandalone
    );
    expect(bySlug).toMatchObject({ campaign: { name: 'Holiday Gift Cards' } });
  });
});

describe('campaign list', () => {
  it('defaults to every campaign not archived, newest first, one line each', async () => {
    const out = (await readCampaigns(CAMPAIGNS_ONLY, {}, load, noStandalone)) as never as {
      status: string;
      campaigns: Array<Record<string, unknown>>;
      truncated: boolean;
    };
    expect(out.status).toBe('active');
    expect(out.campaigns.map((c) => c.name)).toEqual([
      'Winter Solstice Event',
      'Holiday Gift Cards',
      'Fall Open House',
    ]);
    expect(out.campaigns[1]).toMatchObject({
      phase: 'live',
      type: 'Sale or offer',
      links: 3,
      clicks: 210,
      goals: 'Bookings 40, Link clicks 500',
      url: '/admin/campaigns/c-hol',
    });
    expect(out.campaigns[1]).not.toHaveProperty('notes');
    noEmails(out);
  });

  it('filters by phase and type, and limits', async () => {
    const read = (input: Record<string, unknown>) =>
      readCampaigns(CAMPAIGNS_ONLY, input, load, noStandalone) as Promise<{
        count: number;
        campaigns: Array<{ name: string }>;
        truncated: boolean;
      }>;
    expect((await read({ status: 'running' })).campaigns.map((c) => c.name)).toEqual([
      'Holiday Gift Cards',
    ]);
    expect((await read({ status: 'upcoming' })).campaigns.map((c) => c.name)).toEqual([
      'Winter Solstice Event',
    ]);
    expect((await read({ status: 'ended' })).campaigns.map((c) => c.name)).toEqual([
      'Fall Open House',
    ]);
    expect((await read({ status: 'archived' })).campaigns.map((c) => c.name)).toEqual([
      'Summer Pop-up',
    ]);
    expect((await read({ status: 'all' })).count).toBe(4);
    expect((await read({ status: 'nonsense' })).count).toBe(3);
    expect((await read({ type: 'sale' })).campaigns.map((c) => c.name)).toEqual([
      'Holiday Gift Cards',
    ]);
    const limited = await read({ status: 'all', limit: 2 });
    expect(limited.campaigns).toHaveLength(2);
    expect(limited.truncated).toBe(true);
    expect(parseCampaignsInput({ limit: 10_000 }).limit).toBe(150);
    expect(parseCampaignsInput({ limit: 'abc' }).limit).toBe(25);
    expect(parseCampaignsInput({ campaign: `  ${'x'.repeat(500)} ` }).campaign).toHaveLength(120);
  });
});

describe('one campaign', () => {
  it('matches by id, slug, exact name, or all the words', () => {
    const all = DATA.map((d) => d.campaign);
    expect(matchCampaigns(all, 'c-hol').map((c) => c.id)).toEqual(['c-hol']);
    expect(matchCampaigns(all, 'Holiday Gift Cards').map((c) => c.id)).toEqual(['c-hol']);
    expect(matchCampaigns(all, 'the holiday campaign').map((c) => c.id)).toEqual(['c-hol']);
    expect(matchCampaigns(all, 'nothing like it')).toEqual([]);
  });

  it('returns its run, goals and links, busiest first, with short links and QR targets', async () => {
    const out = (await readCampaigns(
      CAMPAIGNS_ONLY,
      { campaign: 'holiday' },
      load,
      noStandalone
    )) as never as {
      campaign: Record<string, unknown>;
      links: Array<Record<string, unknown>>;
      otherShortLinks: unknown[];
    };
    expect(out.campaign).toMatchObject({
      name: 'Holiday Gift Cards',
      phase: 'live',
      starts: '2026-11-15',
      ends: '2026-12-31',
      notes: 'Push gift cards before the holidays.',
      goals: [
        { metric: 'bookings', label: 'Bookings', target: 40 },
        { metric: 'clicks', label: 'Link clicks', target: 500 },
      ],
      clicks: 210,
    });
    expect(out.links.map((l) => l.placement)).toEqual([
      'Instagram bio',
      'QR code (door)',
      'Poster or flyer URL',
    ]);
    expect(out.links[1]).toMatchObject({
      shortUrl: 'https://pyresauna.com/s/holqr',
      qrTarget: 'https://pyresauna.com/s/holqr',
      group: 'Print',
      created: '2026-11-02',
    });
    expect(out.otherShortLinks).toHaveLength(1);
    noEmails(out);
  });

  it('narrows its links by placement and by words', async () => {
    const read = (input: Record<string, unknown>) =>
      readCampaigns(
        CAMPAIGNS_ONLY,
        { campaign: 'c-hol', ...input },
        load,
        noStandalone
      ) as Promise<{
        links: Array<{ placement: string; shortUrl: string }>;
        note?: string;
      }>;
    expect((await read({ placement: 'print' })).links.map((l) => l.placement)).toEqual([
      'QR code (door)',
      'Poster or flyer URL',
    ]);
    expect((await read({ placement: 'qr-print' })).links).toHaveLength(1);
    const gym = await read({ link: 'gym flyer' });
    expect(gym.links.map((l) => l.shortUrl)).toEqual(['https://pyresauna.com/s/gymfly']);
    expect(gym.note).toBeUndefined();
    const partial = await read({ link: 'gym banner' });
    expect(partial.links).toHaveLength(1);
    expect(partial.note).toMatch(/matched the most/);
  });

  it('lists the candidates when words match several campaigns', async () => {
    const out = (await readCampaigns(
      CAMPAIGNS_ONLY,
      { campaign: 'event' },
      load,
      noStandalone
    )) as {
      campaigns: Array<{ name: string }>;
      note: string;
    };
    expect(out.campaigns.length).toBeGreaterThan(1);
    expect(out.note).toMatch(/matches/);
  });
});

describe('link search', () => {
  it('finds a link across campaigns and the standalone short links', async () => {
    const standalone = async () => [
      {
        code: 'gymdoor',
        shortUrl: 'https://pyresauna.com/s/gymdoor',
        url: 'https://pyresauna.com/',
        label: 'Gym flyer (old)',
        clicks: 2,
        createdAt: Date.parse('2026-08-01T12:00:00Z'),
        createdBy: 'someone@pyresauna.com',
        campaign: null,
      },
    ];
    const out = (await readCampaigns(CAMPAIGNS_ONLY, { link: 'gym flyer' }, load, standalone)) as {
      links: Array<Record<string, unknown>>;
    };
    expect(out.links.map((l) => l.shortUrl)).toEqual([
      'https://pyresauna.com/s/gymfly',
      'https://pyresauna.com/s/gymdoor',
    ]);
    expect(out.links[0]).toMatchObject({ campaign: 'Holiday Gift Cards' });
    expect(out.links[1]).toMatchObject({
      placement: 'Standalone short link',
      created: '2026-08-01',
    });
    noEmails(out);

    const noLoose = (await readCampaigns(
      CAMPAIGNS_ONLY,
      { link: 'gym flyer', includeStandalone: false },
      load,
      standalone
    )) as { links: unknown[] };
    expect(noLoose.links).toHaveLength(1);
  });

  it('lists every link on a placement across live campaigns', async () => {
    const out = (await readCampaigns(
      CAMPAIGNS_ONLY,
      { placement: 'instagram-bio' },
      load,
      noStandalone
    )) as { links: Array<{ campaign: string }> };
    expect(out.links.map((l) => l.campaign)).toEqual([
      'Holiday Gift Cards',
      'Winter Solstice Event',
    ]);
  });

  it('joins short links without writing anything back', () => {
    const l = link('l-legacy', 'c-hol', {
      url: 'https://pyresauna.com/?utm_campaign=holiday-gift-cards',
    });
    const short = {
      code: 'abc',
      url: l.url,
      label: '',
      createdAt: 0,
      createdBy: 'x@y.co',
      clicks: 7,
    };
    const rows = joinLinks(HOLIDAY, [l], {
      byCode: new Map(),
      bySlug: new Map([['holiday-gift-cards', [short]]]),
    });
    expect(rows[0]).toMatchObject({
      shortCode: 'abc',
      clicks: 7,
      shortUrl: 'https://pyresauna.com/s/abc',
    });
  });
});

// --- performance ---

const counts = (n: Partial<Record<string, number>> = {}) => ({
  pageviews: 0,
  visitors: 0,
  mailingListSignups: 0,
  introOfferSignups: 0,
  bookings: 0,
  introPurchases: 0,
  creditPacks: 0,
  memberships: 0,
  ...n,
});

const REPORT: Report = {
  generatedAt: '2026-12-01T16:58:00Z',
  days: 30,
  campaigns: [
    {
      id: 'c-hol',
      name: 'Holiday Gift Cards',
      slug: 'holiday-gift-cards',
      shortlinkClicks: 210,
      ...counts({ pageviews: 400, visitors: 300, bookings: 12, introPurchases: 3 }),
      linkPerformance: [
        {
          id: 'l-bio',
          label: 'Instagram bio',
          clicks: 120,
          ...counts({ visitors: 150, bookings: 4 }),
        },
        {
          id: 'l-gym',
          label: 'Poster or flyer URL (Gym flyer)',
          clicks: 30,
          ...counts({ visitors: 40, bookings: 7 }),
        },
        {
          id: 'unknown',
          label: 'Unknown link',
          clicks: 60,
          ...counts({ visitors: 110, bookings: 1 }),
        },
      ],
    },
    {
      id: 'c-win',
      name: 'Winter Solstice Event',
      slug: 'winter-solstice-event',
      shortlinkClicks: 3,
      ...counts({ visitors: 20, bookings: 2 }),
      linkPerformance: [],
    },
    {
      id: 'c-fall',
      name: 'Fall Open House',
      slug: 'fall-open-house',
      shortlinkClicks: 0,
      ...counts(),
      linkPerformance: [],
    },
  ],
  sources: [
    { source: 'instagram', shortlinkClicks: 123, ...counts({ visitors: 170, bookings: 6 }) },
    { source: 'print', shortlinkClicks: 85, ...counts({ visitors: 40, bookings: 7 }) },
  ],
  posthog: { configured: true, missingEvents: [], error: null },
};
const ALL = [HOLIDAY, WINTER, FALL, OLD];

describe('performance input', () => {
  it('snaps the window to the report’s 7 / 30 / 90 days', () => {
    expect(reportDaysOf(1)).toEqual({ days: 7, clipped: false });
    expect(reportDaysOf('14')).toEqual({ days: 30, clipped: false });
    expect(reportDaysOf(60)).toEqual({ days: 90, clipped: false });
    expect(reportDaysOf(365)).toEqual({ days: 90, clipped: true });
    expect(reportDaysOf('soon')).toBeNull();
    expect(reportDaysOf(-3)).toBeNull();
  });

  it('reads metrics, aliases, group and sort defensively', () => {
    const def = parsePerformanceInput({});
    expect(def).toMatchObject({ groupBy: 'campaign', sortBy: 'visitors', limit: 20, days: null });
    expect(def.metrics).toHaveLength(9);
    const picked = parsePerformanceInput({
      metrics: ['bookings', 'visits', 'bogus'],
      sortBy: 'booking',
      groupBy: 'links',
      limit: 999,
    });
    expect(picked).toMatchObject({
      metrics: ['bookings', 'visitors'],
      sortBy: 'bookings',
      groupBy: 'placement',
      limit: 100,
    });
    expect(parsePerformanceInput({ metrics: 'clicks', sortBy: 'bookings' }).metrics).toEqual([
      'clicks',
      'bookings',
    ]);
    expect(parsePerformanceInput({ groupBy: 'channel' }).groupBy).toBe('source');
    expect(parsePerformanceInput({ groupBy: 42 }).groupBy).toBe('campaign');
  });
});

describe('performance shaping', () => {
  it('groups by campaign with goals read against pace, hiding the empty ones', () => {
    const out = shapePerformance(
      REPORT,
      ALL,
      parsePerformanceInput({ sortBy: 'bookings' }),
      '2026-12-01',
      null
    );
    expect(out.rows.map((r) => r.campaign)).toEqual([
      'Holiday Gift Cards',
      'Winter Solstice Event',
    ]);
    expect(out.emptyHidden).toBe(1);
    expect(out.from).toBe('2026-11-01');
    expect(out.to).toBe('2026-12-01');
    const goals = out.rows[0].goals as Array<Record<string, unknown>>;
    // 17 of 47 days gone: 40 × 17/47 ≈ 14 expected bookings by now.
    expect(goals[0]).toMatchObject({
      goal: 'Bookings',
      target: 40,
      value: 12,
      pct: 30,
      expectedByNow: 14,
      state: 'On pace',
    });
    expect(goals[1]).toMatchObject({ goal: 'Link clicks', value: 210 });
    expect(out.url).toBe('/admin/campaigns/performance');
  });

  it('groups by placement and finds the one that drove the most bookings', () => {
    const out = shapePerformance(
      REPORT,
      ALL,
      parsePerformanceInput({ groupBy: 'placement', metrics: ['bookings'], limit: 1 }),
      '2026-12-01',
      null
    );
    expect(out.sortBy).toBe('bookings');
    expect(out.rows).toEqual([
      { campaign: 'Holiday Gift Cards', placement: 'Poster or flyer URL (Gym flyer)', bookings: 7 },
    ]);
    expect(out.truncated).toBe(true);
  });

  it('groups by utm_source', () => {
    const out = shapePerformance(
      REPORT,
      ALL,
      parsePerformanceInput({ groupBy: 'source', metrics: ['clicks'] }),
      '2026-12-01',
      null
    );
    expect(out.rows).toEqual([
      { source: 'instagram', clicks: 123 },
      { source: 'print', clicks: 85 },
    ]);
  });

  it('filters by status, and always shows a named campaign', () => {
    const live = shapePerformance(
      REPORT,
      ALL,
      parsePerformanceInput({ status: 'live' }),
      '2026-12-01',
      null
    );
    expect(live.rows.map((r) => r.campaign)).toEqual(['Holiday Gift Cards']);
    const named = shapePerformance(REPORT, ALL, parsePerformanceInput({}), '2026-12-01', [FALL]);
    expect(named.rows.map((r) => r.campaign)).toEqual(['Fall Open House']);
    expect(named.url).toBe('/admin/campaigns/c-fall');
  });

  it('flags stale numbers and events PostHog never received as untracked', () => {
    const out = shapePerformance(
      { ...REPORT, stale: true, posthog: { missingEvents: ['booking_completed'] } },
      ALL,
      parsePerformanceInput({}),
      '2026-12-01',
      [HOLIDAY]
    );
    expect(out.notes.join(' ')).toMatch(/last good numbers/);
    expect(out.notes.join(' ')).toMatch(/booking_completed/);
    expect((out.rows[0].goals as Array<{ state: string }>)[0].state).toBe('Not measured yet');
  });

  it('falls back to short-link clicks alone when nothing is cached', () => {
    const report = clicksOnlyReport(DATA, 30);
    const out = shapePerformance(
      report,
      ALL,
      parsePerformanceInput({ metrics: ['bookings', 'clicks'] }),
      '2026-12-01',
      [HOLIDAY]
    );
    expect(out.metrics).toEqual(['clicks']);
    expect(out.rows[0]).toMatchObject({ campaign: 'Holiday Gift Cards', clicks: 210 });
    expect(out.rows[0]).not.toHaveProperty('bookings');
    expect(out.notes[0]).toMatch(/only short-link clicks/);
    noEmails(out);
  });
});

describe('performance read', () => {
  it('reads one campaign over the window that reaches back to its start', async () => {
    const asked: number[] = [];
    const deps = {
      listCampaigns: async () => ALL,
      report: async (days: number) => {
        asked.push(days);
        return { ...REPORT, days };
      },
      fallback: async () => {
        throw new Error('not used');
      },
    };
    const out = (await readCampaignPerformance(CAMPAIGNS_ONLY, { campaign: 'holiday' }, deps)) as {
      days: number;
      rows: Array<{ campaign: string }>;
    };
    expect(asked).toEqual([30]); // started 2026-11-15, 16 days ago
    expect(out.rows.map((r) => r.campaign)).toEqual(['Holiday Gift Cards']);

    await readCampaignPerformance(CAMPAIGNS_ONLY, { campaign: 'holiday', days: 7 }, deps);
    expect(asked.at(-1)).toBe(7);
    await readCampaignPerformance(CAMPAIGNS_ONLY, {}, deps);
    expect(asked.at(-1)).toBe(30);
    expect(await readCampaignPerformance(CAMPAIGNS_ONLY, { campaign: 'zzz' }, deps)).toMatchObject({
      status: 404,
    });
  });

  it('uses the clicks-only fallback when the cache is empty', async () => {
    const out = (await readCampaignPerformance(
      CAMPAIGNS_ONLY,
      {},
      {
        listCampaigns: async () => ALL,
        report: async () => null,
        fallback: async (days) => clicksOnlyReport(DATA, days),
      }
    )) as { metrics: string[] };
    expect(out.metrics).toEqual(['clicks']);
  });
});
