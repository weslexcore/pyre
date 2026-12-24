// Pyre Agent's newsletter reads: the /admin/newsletters grant, the issue list
// with list reach, one draft with its problems and text, one sent issue with
// the send job's counts and its reception from the send log, and finding an
// issue by campaign slug.

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/email/newsletter/admin', () => ({
  audienceCounts: async () => ({}),
  getIssue: async () => null,
  listIssues: async () => [],
}));
vi.mock('@/lib/email/newsletter/render', () => ({ renderNewsletter: async () => ({}) }));
vi.mock('../../email/resend-sync', () => ({ loadSuppressedEmails: async () => new Set() }));

const { issueState, newslettersRead, readNewsletter, readNewsletterList } = await import(
  './newsletters'
);

type Deps = NonNullable<Parameters<typeof readNewsletter>[3]>;
type Issue = Awaited<ReturnType<Deps['list']>>[number];

const READER = {
  email: 'me@pyresauna.com',
  access: { isAdmin: false, pages: ['/admin/newsletters'], source: 'db' as const },
};
const DB = {} as never;

function issue(extra: Partial<Issue>): Issue {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    campaign: 'newsletter-2026-12',
    list: 'newsletter',
    segmentId: null,
    content: {
      type: 'blocks',
      subject: 'December at Pyre',
      preview: '',
      background: 'clouds',
      blocks: [{ type: 'heading', text: 'Hi {{firstName|there}},' }],
    } as Issue['content'],
    status: 'draft',
    sendAfter: null,
    sentCount: 0,
    suppressedCount: 0,
    failedCount: 0,
    lastError: null,
    startedAt: null,
    finishedAt: null,
    sectionId: null,
    sortOrder: 0,
    createdBy: 'wes@pyresauna.com',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-02T00:00:00Z',
    ...extra,
  };
}

const DRAFT = issue({});
const SENT = issue({
  id: '22222222-2222-4222-8222-222222222222',
  campaign: 'newsletter-2026-11',
  status: 'sent',
  sentCount: 400,
  suppressedCount: 12,
  failedCount: 2,
  startedAt: '2026-11-05T15:00:00Z',
  finishedAt: '2026-11-05T15:01:00Z',
  content: { ...DRAFT.content, subject: 'November at Pyre' },
});

function deps(extra: Partial<Deps> = {}): Deps {
  return {
    list: async () => [DRAFT, SENT],
    sections: async () => [{ id: 's1', name: 'Monthly', sort_order: 0 }],
    get: async (_db, id) => [DRAFT, SENT].find((i) => i.id === id) ?? null,
    audience: async () => ({
      newsletter: { subscribers: 500, reachable: 470 },
      volunteer: { subscribers: 40, reachable: 39 },
    }),
    render: async (i) => ({ subject: i.content.subject, text: 'Hi there, news from the sauna.' }),
    segments: async () => [
      {
        id: 'g1',
        name: 'Locals',
        rules: { list: 'volunteer' },
        addedByHand: 0,
        subscribers: 60,
        reachable: 55,
      },
    ],
    reception: async () => ({ delivered: 390, clicked: 40, bounced: 3 }),
    ...extra,
  };
}

describe('newsletter reads grant', () => {
  it('is the /admin/newsletters page', () => {
    expect(newslettersRead.canRead(READER.access)).toBe(true);
    expect(newslettersRead.canRead({ isAdmin: true, pages: [], source: 'db' })).toBe(false);
  });
});

describe('issue state', () => {
  it('tells scheduled, starting and sending apart', () => {
    expect(issueState(issue({ status: 'sending', sendAfter: '2026-12-05T14:00:00Z' }))).toMatch(
      /scheduled/
    );
    expect(issueState(issue({ status: 'sending' }))).toMatch(/starting/);
    expect(issueState(issue({ status: 'sending', startedAt: '2026-12-05T14:00:00Z' }))).toBe(
      'sending now'
    );
  });
});

describe('the issue list', () => {
  it('shows the page top to bottom, whatever the filter', async () => {
    const filed = { ...SENT, sectionId: 's1', sortOrder: 10 };
    const out = (await readNewsletterList(
      DB,
      READER,
      { status: 'sent' },
      deps({ list: async () => [DRAFT, filed] })
    )) as Record<string, unknown>;
    expect(out.issues).toMatchObject([{ id: SENT.id, section: 'Monthly' }]);
    expect(out.arrangement).toEqual([
      { section: null, newsletters: [{ id: DRAFT.id, subject: 'December at Pyre' }] },
      { section: 'Monthly', newsletters: [{ id: SENT.id, subject: 'November at Pyre' }] },
    ]);
  });

  it('lists issues with counts once sent, and who each list reaches', async () => {
    const out = (await readNewsletterList(DB, READER, {}, deps())) as {
      issues: Array<Record<string, unknown>>;
      audience: unknown;
    };
    expect(out.issues[0]).toMatchObject({ subject: 'December at Pyre', status: 'draft' });
    expect(out.issues[0]).not.toHaveProperty('sent');
    expect(out.issues[1]).toMatchObject({ sent: 400, suppressed: 12, failed: 2 });
    expect(out.audience).toMatchObject({ newsletter: { reachable: 470 } });
    expect(JSON.stringify(out)).not.toMatch(/wes@pyresauna\.com/);

    const sentOnly = (await readNewsletterList(DB, READER, { status: 'sent' }, deps())) as {
      count: number;
    };
    expect(sentOnly.count).toBe(1);
  });
});

describe('an issue for a segment', () => {
  const toLocals = issue({ list: 'segment', segmentId: 'g1' });

  it('says which segment, and who that reaches', async () => {
    const extra = deps({ list: async () => [toLocals], get: async () => toLocals });
    const list = (await readNewsletterList(DB, READER, {}, extra)) as Record<string, unknown>;
    expect(list.issues).toMatchObject([{ list: 'segment', segment: 'Locals' }]);
    expect(list.segments).toEqual([{ name: 'Locals', subscribers: 60, reachable: 55 }]);
    expect(await readNewsletter(DB, READER, { id: toLocals.id }, extra)).toMatchObject({
      segment: 'Locals',
      audience: { subscribers: 60, reachable: 55 },
    });
  });
});

describe('one issue', () => {
  it('reads a draft with its text, content, updatedAt and reach', async () => {
    const out = (await readNewsletter(DB, READER, { id: DRAFT.id }, deps())) as Record<
      string,
      unknown
    >;
    expect(out).toMatchObject({
      status: 'draft',
      updatedAt: '2026-12-02T00:00:00Z',
      readyToSend: true,
      text: 'Hi there, news from the sauna.',
      audience: { reachable: 470 },
    });
    expect(out).not.toHaveProperty('reception');
  });

  it('lists what would stop a draft being sent', async () => {
    const empty = issue({ content: { ...DRAFT.content, subject: '', blocks: [] } });
    const out = await readNewsletter(
      DB,
      READER,
      { id: DRAFT.id },
      deps({ get: async () => empty })
    );
    expect(out).toMatchObject({ readyToSend: false, problems: expect.arrayContaining([]) });
    expect((out as { problems: string[] }).problems.join(' ')).toMatch(/subject/);
  });

  it('reads a sent issue by campaign slug, with its reception', async () => {
    const out = await readNewsletter(DB, READER, { campaign: 'newsletter-2026-11' }, deps());
    expect(out).toMatchObject({
      subject: 'November at Pyre',
      sent: 400,
      reception: { delivered: 390, clicked: 40, deliveryRate: 97.5, clickRate: 10 },
    });
  });

  it('reports a render error and an unknown issue', async () => {
    expect(
      await readNewsletter(
        DB,
        READER,
        { id: DRAFT.id },
        deps({ render: async () => ({ error: 'boom' }) })
      )
    ).toMatchObject({ renderError: 'boom' });
    expect(await readNewsletter(DB, READER, { campaign: 'nope' }, deps())).toMatchObject({
      status: 404,
    });
    expect(await readNewsletter(DB, READER, {}, deps())).toMatchObject({
      error: expect.stringMatching(/Which issue/),
    });
  });
});
