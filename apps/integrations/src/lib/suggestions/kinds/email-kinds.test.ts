// The customer-email suggestion handlers against stand-in stores: a journey
// edit made on an old revision is refused, one that changes nothing is
// refused, applying it saves against that revision and a retry finds it
// saved; a new journey can't take an id in use; a newsletter edit needs a
// draft at the version it was made on and never sends; a campaign edit is
// made against the campaign's updatedAt; and none applies without the page
// it lands on.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { definitionSchema } from '@/lib/email/journeys/schema';

const store = vi.hoisted(() => ({
  rows: new Map<string, Record<string, unknown>>(),
  saveJourney: vi.fn(),
  createJourney: vi.fn(),
}));
vi.mock('@/lib/email/journeys/store', async () => {
  const actual = await vi.importActual<typeof import('@/lib/email/journeys/store')>(
    '@/lib/email/journeys/store'
  );
  return {
    definitionProblems: actual.definitionProblems,
    toRecord: actual.toRecord,
    getJourneyRow: async (id: string) => store.rows.get(id) ?? null,
    saveJourney: store.saveJourney,
    createJourney: store.createJourney,
  };
});
vi.mock('@/lib/email/journeys/engine', () => ({ rescheduleWaiting: vi.fn(async () => 0) }));
vi.mock('@/lib/email/journeys/campaign', () => ({
  ensureJourneyCampaign: vi.fn(async () => ({ ok: true, campaign: { slug: 'lapsed' } })),
}));

const access = vi.hoisted(() => ({ pages: ['/admin/journeys', '/admin/newsletters'] }));
vi.mock('@/lib/auth/access', () => ({
  getAccess: async () => ({ isAdmin: false, pages: access.pages, source: 'db' }),
}));

const newsletters = vi.hoisted(() => ({
  issue: null as Record<string, unknown> | null,
  saveDraft: vi.fn(),
}));
vi.mock('@/lib/email/newsletter/admin', () => ({
  getIssue: async () => newsletters.issue,
  saveDraft: newsletters.saveDraft,
  createIssue: vi.fn(),
}));
const ensureNewsletterCampaign = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/lib/email/newsletter/campaign', () => ({ ensureNewsletterCampaign }));

const campaigns = vi.hoisted(() => ({
  campaign: null as Record<string, unknown> | null,
  updateCampaign: vi.fn(),
}));
vi.mock('@pyre/webhook-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pyre/webhook-core')>()),
  getCampaign: async () => campaigns.campaign,
  updateCampaign: campaigns.updateCampaign,
  createCampaign: vi.fn(),
  getCampaignBySlug: vi.fn(),
  getCampaignWithLinks: vi.fn(),
}));
vi.mock('@/lib/campaigns/server', () => ({ LANDING_ORIGIN: 'https://pyresauna.com' }));
vi.mock('@/lib/campaigns/create-link', () => ({ createCampaignLink: vi.fn() }));

const { journeyEdit } = await import('./journey-edit');
const { journeyCreate } = await import('./journey-create');
const { newsletterCreate } = await import('./newsletter-create');
const { newsletterEdit } = await import('./newsletter-edit');
const { campaignEdit } = await import('./campaign-edit');

const DB = {} as never;
const ACTOR = 'lead@pyresauna.com';
const context = (id = 'sug-1') => ({ suggestion: { id } as never, actor: ACTOR, origin: null });

const content = (subject: string) => ({
  type: 'blocks' as const,
  subject,
  preview: '',
  background: 'clouds',
  blocks: [{ type: 'paragraph' as const, text: 'Hi {{firstName|there}}' }],
});
const def = (subject: string) =>
  definitionSchema.parse({
    trigger: { type: 'manual' },
    steps: [
      {
        key: 'hello',
        name: 'Hello',
        timing: { anchor: 'trigger', offsetHours: 0 },
        content: content(subject),
      },
    ],
  });

function journeyRow(revision: number, subject: string) {
  return {
    id: 'welcome',
    name: 'Welcome',
    enabled: true,
    test_mode: false,
    archived: false,
    revision,
    definition: def(subject),
    updated_by: 'someone@pyresauna.com',
    updated_at: '2026-12-01T00:00:00Z',
  };
}

const edit = (baseRevision: number, subject: string) => ({
  journeyId: 'welcome',
  baseRevision,
  name: '',
  definition: def(subject),
  note: 'Shorter subject',
  previousName: '',
  previousDefinition: null,
});

beforeEach(() => {
  store.rows.clear();
  store.saveJourney.mockReset();
  store.createJourney.mockReset();
  newsletters.saveDraft.mockReset();
  campaigns.updateCampaign.mockReset();
  access.pages = ['/admin/journeys', '/admin/newsletters'];
});

describe('journey.edit', () => {
  it('is checked against the revision it was made on', async () => {
    store.rows.set('welcome', journeyRow(5, 'Welcome to Pyre, friend'));
    expect(await journeyEdit.validate(DB, edit(4, 'Welcome'))).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(await journeyEdit.validate(DB, edit(5, 'Welcome to Pyre, friend'))).toMatchObject({
      ok: false,
      status: 422,
      error: 'The edit changes nothing',
    });
    const ok = await journeyEdit.validate(DB, edit(5, 'Welcome'));
    expect(ok).toMatchObject({
      ok: true,
      payload: { name: 'Welcome', previousName: 'Welcome' },
      target: { type: 'journey', id: 'welcome' },
    });
  });

  it('refuses an unknown merge field', async () => {
    store.rows.set('welcome', journeyRow(5, 'Hi'));
    const bad = edit(5, 'Your {{nope}} credits');
    expect(await journeyEdit.validate(DB, bad)).toMatchObject({ ok: false, status: 422 });
  });

  it('saves against the revision, and a retry finds it saved', async () => {
    store.rows.set('welcome', journeyRow(5, 'Welcome to Pyre, friend'));
    store.saveJourney.mockResolvedValue({
      ok: true,
      row: journeyRow(6, 'Welcome'),
      timingChanged: [],
    });
    const applied = await journeyEdit.apply(DB, edit(5, 'Welcome'), context());
    expect(store.saveJourney).toHaveBeenCalledWith(
      'welcome',
      expect.objectContaining({ baseRevision: 5, note: 'Pyre Agent suggestion: Shorter subject' }),
      ACTOR
    );
    expect(applied).toMatchObject({
      resultType: 'journey',
      resultId: 'welcome',
      href: '/admin/journeys/welcome',
    });

    store.saveJourney.mockClear();
    store.rows.set('welcome', journeyRow(6, 'Welcome'));
    await journeyEdit.apply(DB, edit(5, 'Welcome'), context());
    expect(store.saveJourney).not.toHaveBeenCalled();
  });

  it('needs the Journeys page to apply', async () => {
    access.pages = ['/admin/suggestions'];
    store.rows.set('welcome', journeyRow(5, 'Hi'));
    await expect(journeyEdit.apply(DB, edit(5, 'Welcome'), context())).rejects.toThrow(
      /Journeys page/
    );
    expect(store.saveJourney).not.toHaveBeenCalled();
  });
});

describe('journey.create', () => {
  it('cannot take an id already in use', async () => {
    store.rows.set('welcome', journeyRow(1, 'Hi'));
    expect(
      await journeyCreate.validate(DB, { id: 'welcome', name: 'Welcome', definition: def('Hi') })
    ).toMatchObject({ ok: false, status: 409 });
  });

  it('creates it linked to a campaign of its own', async () => {
    store.createJourney.mockResolvedValue({ ok: true, row: journeyRow(1, 'Hi') });
    await journeyCreate.apply(
      DB,
      { id: 'lapsed', name: 'Lapsed', definition: def('Hi') },
      context()
    );
    expect(store.createJourney).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'lapsed',
        definition: expect.objectContaining({ campaign: 'lapsed' }),
      }),
      ACTOR
    );
  });
});

describe('a newsletter from Pyre Agent', () => {
  it('gets a campaign for the slug it names', async () => {
    const saved = { id: 'n1', campaign: 'full-moon' };
    newsletters.saveDraft.mockResolvedValue({ ok: true, issue: saved });
    ensureNewsletterCampaign.mockClear();
    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: { id: 'n1' } }) }),
        }),
      }),
    } as never;
    await newsletterCreate.apply(
      db,
      { campaign: 'full-moon', list: 'newsletter', content: content('Full moon') },
      context()
    );
    expect(ensureNewsletterCampaign).toHaveBeenCalledExactlyOnceWith(saved, ACTOR);
  });
});

describe('newsletter.edit', () => {
  const ID = '11111111-1111-4111-8111-111111111111';
  const issue = (status: string, subject = 'December') => ({
    id: ID,
    campaign: 'newsletter-2026-12',
    list: 'newsletter',
    content: content(subject),
    status,
    updatedAt: '2026-12-02T00:00:00Z',
  });
  const payload = {
    newsletterId: ID,
    baseUpdatedAt: '2026-12-02T00:00:00Z',
    campaign: 'newsletter-2026-12',
    list: 'newsletter' as const,
    content: content('December at Pyre'),
    previousCampaign: '',
    previousList: 'newsletter' as const,
    previousContent: null,
  };

  it('needs a draft at the version it was made on', async () => {
    newsletters.issue = issue('sending');
    expect(await newsletterEdit.validate(DB, payload)).toMatchObject({ ok: false, status: 409 });
    newsletters.issue = issue('draft');
    expect(
      await newsletterEdit.validate(DB, { ...payload, baseUpdatedAt: '2026-11-30T00:00:00Z' })
    ).toMatchObject({ ok: false, status: 409 });
    expect(await newsletterEdit.validate(DB, payload)).toMatchObject({
      ok: true,
      payload: { previousContent: { subject: 'December' } },
      target: { type: 'newsletter', id: ID },
    });
  });

  it('saves the draft and never sends it', async () => {
    newsletters.issue = issue('draft');
    newsletters.saveDraft.mockResolvedValue({
      ok: true,
      issue: issue('draft', 'December at Pyre'),
    });
    const applied = await newsletterEdit.apply(DB, payload, context());
    expect(newsletters.saveDraft).toHaveBeenCalledWith(DB, ID, {
      campaign: 'newsletter-2026-12',
      audience: { list: 'newsletter', segmentId: null },
      content: content('December at Pyre'),
    });
    expect(applied).toMatchObject({ resultType: 'newsletter', href: `/admin/newsletters/${ID}` });
  });

  it('never moves a draft for a segment onto a whole list', async () => {
    newsletters.issue = { ...issue('draft'), list: 'segment' };
    newsletters.saveDraft.mockResolvedValue({ ok: true, issue: issue('draft') });
    expect(await newsletterEdit.validate(DB, payload)).toMatchObject({
      ok: true,
      payload: { list: 'segment', previousList: 'segment' },
    });
    await newsletterEdit.apply(DB, payload, context());
    expect(newsletters.saveDraft).toHaveBeenCalledWith(DB, ID, {
      campaign: 'newsletter-2026-12',
      content: content('December at Pyre'),
    });
  });

  it('needs the Newsletters page to apply', async () => {
    access.pages = ['/admin/journeys'];
    newsletters.issue = issue('draft');
    await expect(newsletterEdit.apply(DB, payload, context())).rejects.toThrow(/Newsletters page/);
  });
});

describe('campaign.edit', () => {
  const campaign = {
    id: 'c1',
    name: 'Holiday',
    slug: 'holiday',
    type: 'sale',
    status: 'active',
    destinationKind: 'home',
    destinationValue: '',
    destinationUrl: 'https://pyresauna.com/',
    startsAt: '2026-12-01',
    endsAt: '2026-12-24',
    notes: '',
    goals: [],
    updatedAt: 1000,
  };
  const payload = {
    campaignId: 'c1',
    baseUpdatedAt: 1000,
    changes: { endsAt: '2026-12-31' },
    addLinks: [],
    previous: {},
  };

  it('is made against the campaign’s updatedAt and checks the form', async () => {
    campaigns.campaign = { ...campaign, updatedAt: 2000 };
    expect(await campaignEdit.validate(DB, payload)).toMatchObject({ ok: false, status: 409 });
    campaigns.campaign = campaign;
    expect(
      await campaignEdit.validate(DB, { ...payload, changes: { endsAt: '2026-11-01' } })
    ).toMatchObject({ ok: false, status: 422 });
    expect(await campaignEdit.validate(DB, payload)).toMatchObject({
      ok: true,
      payload: { previous: { slug: 'holiday', endsAt: '2026-12-24' } },
      target: { type: 'utm_campaign', id: 'c1' },
    });
  });

  it('needs the Campaigns page to apply', async () => {
    campaigns.campaign = campaign;
    await expect(campaignEdit.apply(DB, payload, context())).rejects.toThrow(/Campaigns page/);
    access.pages = ['/admin/campaigns'];
    campaigns.updateCampaign.mockResolvedValue({ ...campaign, endsAt: '2026-12-31' });
    await campaignEdit.apply(DB, payload, context());
    expect(campaigns.updateCampaign).toHaveBeenCalledWith('c1', { endsAt: '2026-12-31' });
  });
});
