// Pyre Agent's template proposals: a new one, a change to one the team made,
// and the description on any card. What each is refused for, and the calls it stores.

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ getDb: () => null }));
vi.mock('@/lib/email/templates/list', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email/templates/list')>()),
  loadArrangement: vi.fn(),
}));

const { listTemplates, loadArrangement } = await import('@/lib/email/templates/list');
const { checkTemplateChange, checkTemplateCreate } = await import('./email-templates');
const { readRequest } = await import('./actions');

const HOLDER = { isAdmin: false, pages: ['/admin/email-templates'] };
const OTHER = { isAdmin: false, pages: ['/admin/newsletters'] };
const db = {} as never;
const content = {
  type: 'blocks' as const,
  subject: 'Join us',
  preview: '',
  background: 'clouds' as const,
  blocks: [
    { type: 'heading' as const, text: 'Hi {{firstName|there}},' },
    { type: 'paragraph' as const, text: 'Come along.' },
  ],
};
const starter = {
  id: '7b0c0a52-0000-4000-8000-000000000001',
  name: 'Event announcement',
  content,
  updatedBy: null,
  updatedAt: '2026-12-22T00:00:00Z',
};

beforeEach(() => {
  vi.mocked(loadArrangement).mockResolvedValue({
    sections: [],
    starters: [starter],
    templates: listTemplates(
      { isAdmin: false, pages: [] },
      { isLive: () => false, overrides: {} },
      [starter],
      []
    ),
  });
});

const change = (input: Record<string, unknown>) => checkTemplateChange(db, HOLDER, input);

describe('a new template', () => {
  it('is stored as one call, and shows its words', async () => {
    const result = await checkTemplateCreate(db, HOLDER, {
      name: 'Holiday hours',
      description: 'When we close early',
      content,
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.proposal.details).toEqual(
      expect.arrayContaining([
        'Description: When we close early',
        'Subject: Join us',
        'Come along.',
      ])
    );
    expect(readRequest({ request: { steps: result.proposal.steps } })?.steps).toHaveLength(1);
  });

  it('can be custom HTML, shown by what it says', async () => {
    const page = { ...content, blocks: [], format: 'html' };
    const good = { name: 'Flyer', content: { ...page, html: '<h2>Hi {{firstName|there}}</h2>' } };
    const result = await checkTemplateCreate(db, HOLDER, good);
    if (!result.ok) throw new Error(result.error);
    expect(result.proposal.details.join('\n')).toMatch(/Custom HTML[\s\S]*Hi \{\{firstName/i);
    expect(result.proposal.steps[0].body).toMatchObject({ content: { html: good.content.html } });
    for (const html of [undefined, ' ', '<script>x</script>', '<p>{{creditsLeft}}</p>']) {
      const bad = { ...good, content: { ...page, html } };
      expect((await checkTemplateCreate(db, HOLDER, bad)).ok, html).toBe(false);
    }
  });

  it('is refused without the page, a name, or words it can send', async () => {
    const good = { name: 'Holiday hours', content };
    expect((await checkTemplateCreate(db, OTHER, good)).ok).toBe(false);
    for (const bad of [
      { content },
      { name: 'Holiday hours' },
      { ...good, description: 'x'.repeat(301) },
      { ...good, content: { ...content, subject: 'You have {{creditsLeft|no}} credits' } },
    ]) {
      expect(await checkTemplateCreate(db, HOLDER, bad), JSON.stringify(bad)).toMatchObject({
        ok: false,
      });
    }
  });
});

describe('a change', () => {
  it('shows what a rewrite takes out and puts in, and saves against the version read', async () => {
    const result = await change({
      template: starter.id,
      content: { ...content, subject: 'Save the date' },
      baseUpdatedAt: starter.updatedAt,
      description: 'For big events',
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.proposal.details).toEqual([
      'Remove: Subject: Join us',
      'Add: Subject: Save the date',
      'Description: For big events',
    ]);
    expect(result.proposal.steps).toMatchObject([
      { query: { id: starter.id }, body: { baseUpdatedAt: starter.updatedAt } },
      { body: { id: starter.id, description: 'For big events' } },
    ]);
    expect(readRequest({ request: { steps: result.proposal.steps } })).not.toBeNull();
  });

  it('describes an email the app sends, but leaves its words to a suggestion', async () => {
    expect(await change({ template: 'confirmation', description: 'On booking' })).toMatchObject({
      ok: true,
      proposal: { steps: [{ method: 'PATCH', path: '/api/admin/email-templates' }] },
    });
    expect(await change({ template: 'confirmation', name: 'Booked' })).toMatchObject({
      ok: false,
      error: expect.stringContaining('suggest_template_edit'),
    });
  });

  it('is refused on an old copy, for nothing, and without the page', async () => {
    const rewrite = { template: starter.id, content: { ...content, subject: 'New' } };
    for (const bad of [
      rewrite,
      { ...rewrite, baseUpdatedAt: '2026-12-01T00:00:00Z' },
      { template: 'nope', description: 'x' },
      { template: starter.id },
      { template: starter.id, name: starter.name },
    ]) {
      expect(await change(bad), JSON.stringify(bad)).toMatchObject({ ok: false });
    }
    expect(
      await checkTemplateChange(db, OTHER, { template: 'confirmation', description: 'x' })
    ).toMatchObject({ ok: false });
  });
});
