// Pyre Agent's journey reads: the /admin/journeys grant, finding a journey by
// id or name words, the list's flags and 30-day numbers, one journey with its
// revision, definition, funnel and a rendered step, the mailing-list trigger
// described for the model, and that no address ever leaves.

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/email/journeys/admin', () => ({
  journeyStats: async () => ({}),
  missingTags: async () => [],
  renderStep: async () => ({ error: 'unused' }),
  tagsIn: () => [],
}));
vi.mock('@/lib/email/journeys/store', () => ({ listJourneyRows: async () => [] }));
vi.mock('@/lib/email/journeys/performance', () => ({
  journeyPerformance: async () => null,
  performanceDays: (raw: unknown) => ([7, 30, 90].includes(Number(raw)) ? Number(raw) : 30),
}));

const { definitionSchema } = await import('@/lib/email/journeys/schema');
const { describeTrigger, findJourneys, journeysRead, readJourney, readJourneyList } = await import(
  './journeys'
);

type Deps = NonNullable<Parameters<typeof readJourney>[3]>;
type Entry = Awaited<ReturnType<Deps['rows']>>[number];

const READER = {
  email: 'me@pyresauna.com',
  access: { isAdmin: false, pages: ['/admin/journeys'], source: 'db' as const },
};
const DB = {} as never;

const step = (key: string, subject: string, extra: Record<string, unknown> = {}) => ({
  key,
  name: `Step ${key}`,
  timing: { anchor: 'previous', offsetHours: 48 },
  content: {
    type: 'blocks',
    subject,
    preview: '',
    blocks: [{ type: 'paragraph', text: 'Hi {{firstName|there}}' }],
  },
  ...extra,
});

function entry(
  id: string,
  name: string,
  def: Record<string, unknown>,
  row: Record<string, unknown> = {}
): Entry {
  const definition = definitionSchema.parse(def);
  const r = {
    id,
    name,
    enabled: true,
    test_mode: false,
    archived: false,
    revision: 4,
    definition,
    updated_by: 'someone@pyresauna.com',
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    section_id: null,
    sort_order: 0,
    ...row,
  };
  return {
    row: r as never,
    record: {
      id,
      name,
      enabled: r.enabled as boolean,
      testMode: r.test_mode as boolean,
      archived: r.archived as boolean,
      revision: r.revision as number,
      updatedAt: r.updated_at,
      updatedBy: r.updated_by,
      definition,
    },
    error: null,
  };
}

const WELCOME = entry('welcome', 'Welcome series', {
  trigger: { type: 'mailing-list-joined', list: 'newsletter', sources: ['promo_popup'] },
  campaign: 'welcome-series',
  steps: [step('hello', 'Welcome to Pyre'), step('week-one', 'Your first week')],
});
const WIN_BACK = entry(
  'win-back',
  'Win back lapsed guests',
  {
    trigger: { type: 'sweep', inactiveDays: 30, withTags: [] },
    steps: [step('miss-you', 'We miss you')],
  },
  { enabled: false }
);
const OLD = entry(
  'old-promo',
  'Old promo',
  { trigger: { type: 'manual' }, steps: [] },
  { archived: true }
);
const BROKEN: Entry = {
  row: { ...WIN_BACK.row, id: 'broken', name: 'Broken one' } as never,
  record: null,
  error: 'steps: Required',
};

function deps(extra: Partial<Deps> = {}): Deps {
  return {
    rows: async () => [WELCOME, WIN_BACK, OLD, BROKEN],
    sections: async () => [{ id: 's1', name: 'Lifecycle', sort_order: 0 }],
    stats: async () => ({
      welcome: {
        active: 12,
        completed: 3,
        exited: 1,
        sent30d: 40,
        delivered30d: 39,
        opened30d: 20,
        clicked30d: 6,
      },
    }),
    performance: async (_db, id, days) => ({
      days,
      entered: 15,
      finished: 3,
      left: 1,
      active: 12,
      leaveReasons: [{ reason: 'Unsubscribed', count: 1 }],
      turnedAway: 2,
      turnedAwayReasons: [{ reason: 'A check failed', count: 2 }],
      totals: { sent: 40, delivered: 39, opened: 20, clicked: 6, bounced: 1 },
      steps: [
        {
          key: id === 'welcome' ? 'hello' : 'miss-you',
          name: 'Step',
          archived: false,
          sent: 30,
          delivered: 29,
          opened: 15,
          clicked: 5,
          bounced: 1,
          skipped: 0,
          skipReasons: [],
        },
      ],
      stepLogSince: '2026-10-13T00:00:00Z',
    }),
    missingTags: async () => [],
    renderStep: async (_campaign, s) => ({
      subject: s.content.type === 'blocks' ? s.content.subject : '',
      text: 'Hi Jane, welcome to Pyre. Unsubscribe: https://example.com/u',
      missing: [],
    }),
    ...extra,
  };
}

function noAddresses(value: unknown) {
  expect(JSON.stringify(value)).not.toMatch(/@pyresauna\.com|@gmail\.com/);
}

describe('journey reads grant', () => {
  it('is the /admin/journeys page', () => {
    expect(journeysRead.canRead(READER.access)).toBe(true);
    expect(journeysRead.canRead({ isAdmin: false, pages: ['/admin/email'], source: 'db' })).toBe(
      false
    );
  });
});

describe('finding journeys', () => {
  it('matches an exact id or name first, else all the words', () => {
    const all = [WELCOME, WIN_BACK, OLD];
    expect(findJourneys(all, 'win-back').map((e) => e.row.id)).toEqual(['win-back']);
    expect(findJourneys(all, 'welcome series').map((e) => e.row.id)).toEqual(['welcome']);
    expect(findJourneys(all, 'the lapsed journey').map((e) => e.row.id)).toEqual(['win-back']);
    expect(findJourneys(all, 'nothing like it')).toEqual([]);
  });
});

describe('describing a trigger', () => {
  it('says mailing-list people may not be customers', () => {
    const out = describeTrigger({
      type: 'mailing-list-joined',
      list: 'newsletter',
      sources: ['promo_popup'],
    });
    expect(out).toMatch(/^Joins the mailing list \(Newsletter; sources: promo_popup\)/);
    expect(out).toMatch(/not Momence customers/);
  });

  it('spells out a sweep audience', () => {
    expect(
      describeTrigger({
        type: 'sweep',
        inactiveDays: 30,
        withTags: [],
        withoutTags: ['staff'],
        withActivePurchase: false,
      })
    ).toBe('Matches an audience: not seen for 30+ days, not tagged staff');
  });
});

describe('the journey list', () => {
  it('lists live and off journeys with their numbers, archived ones only when asked', async () => {
    const out = (await readJourneyList(DB, READER, {}, deps())) as {
      journeys: Array<Record<string, unknown>>;
    };
    expect(out.journeys.map((j) => j.id)).toEqual(['welcome', 'win-back', 'broken']);
    expect(out.journeys[0]).toMatchObject({
      status: 'live',
      revision: 4,
      steps: 2,
      campaign: 'welcome-series',
      people: { active: 12 },
      last30Days: { sent: 40, delivered: 39, clicked: 6 },
      url: '/admin/journeys/welcome',
    });
    expect(out.journeys[1]).toMatchObject({ status: 'off', campaign: 'win-back' });
    expect(out.journeys[2]).toMatchObject({ invalid: 'steps: Required' });
    noAddresses(out);

    const all = (await readJourneyList(DB, READER, { includeArchived: true }, deps())) as {
      journeys: Array<{ id: string; status: string }>;
    };
    expect(all.journeys.find((j) => j.id === 'old-promo')?.status).toBe('archived');
  });

  it('shows the page top to bottom, whatever the filter', async () => {
    const filed = { ...WIN_BACK, row: { ...WIN_BACK.row, section_id: 's1' } as never };
    const out = (await readJourneyList(
      DB,
      READER,
      { query: 'win back' },
      deps({ rows: async () => [WELCOME, filed, OLD] })
    )) as Record<string, unknown>;
    expect(out.journeys).toMatchObject([{ id: 'win-back', section: 'Lifecycle' }]);
    expect(out.arrangement).toEqual([
      {
        section: null,
        journeys: [
          { id: 'old-promo', name: 'Old promo', archived: true },
          { id: 'welcome', name: 'Welcome series' },
        ],
      },
      { section: 'Lifecycle', journeys: [{ id: 'win-back', name: 'Win back lapsed guests' }] },
    ]);
  });
});

describe('one journey', () => {
  it('returns the revision, definition, funnel and outline, without addresses', async () => {
    const out = (await readJourney(
      DB,
      READER,
      { id: 'welcome series', days: 7 },
      deps()
    )) as Record<string, unknown>;
    expect(out).toMatchObject({
      id: 'welcome',
      revision: 4,
      campaign: 'welcome-series',
      performance: { days: 7, entered: 15, turnedAway: 2 },
      outline: [
        { key: 'hello', subject: 'Welcome to Pyre', timing: '2 days after previous email' },
        { key: 'week-one' },
      ],
    });
    expect((out.definition as { steps: unknown[] }).steps).toHaveLength(2);
    expect(out).not.toHaveProperty('step');
    noAddresses(out);
  });

  it('renders one step as subject and plain text', async () => {
    const out = (await readJourney(DB, READER, { id: 'welcome', stepKey: 'hello' }, deps())) as {
      step: Record<string, unknown>;
    };
    expect(out.step).toMatchObject({ key: 'hello', subject: 'Welcome to Pyre' });
    expect(String(out.step.text)).toMatch(/welcome to Pyre/);
  });

  it('asks which journey when the words match several, and lists steps for a wrong key', async () => {
    expect(await readJourney(DB, READER, { id: 'e' }, deps())).toMatchObject({
      error: expect.stringMatching(/matches \d journeys/),
    });
    expect(await readJourney(DB, READER, { id: 'welcome', stepKey: 'nope' }, deps())).toMatchObject(
      { error: expect.stringMatching(/hello, week-one/) }
    );
    expect(await readJourney(DB, READER, { id: 'missing thing' }, deps())).toMatchObject({
      status: 404,
    });
    expect(await readJourney(DB, READER, {}, deps())).toMatchObject({
      error: expect.stringMatching(/Which journey/),
    });
  });

  it('shows an unparseable journey as it is stored', async () => {
    expect(await readJourney(DB, READER, { id: 'broken' }, deps())).toMatchObject({
      id: 'broken',
      invalid: 'steps: Required',
    });
  });

  it('says so when Momence could not be asked about tags, and lists missing ones', async () => {
    const unknown = (await readJourney(
      DB,
      READER,
      { id: 'welcome' },
      deps({ missingTags: async () => null })
    )) as { notes: string[] };
    expect(unknown.notes.join(' ')).toMatch(/could not be asked/);
    const missing = await readJourney(
      DB,
      READER,
      { id: 'welcome' },
      deps({ missingTags: async () => ['vip'] })
    );
    expect(missing).toMatchObject({ missingTags: ['vip'] });
  });
});
