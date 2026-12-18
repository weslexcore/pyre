// Pyre Agent on /admin/social: the reads are the page's grant and the
// store's shapes, a change sends only the file that changes against the
// revision read (a stale one comes back with the current revision), a new
// design can start from another, and the person is the editor of record.

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/social/designs', () => ({
  listDesigns: vi.fn(),
  readDesign: vi.fn(),
  saveDesign: vi.fn(),
  archiveDesign: vi.fn(),
  brandGuide: () => '# Pyre social and print designs',
  isStoreError: (value: unknown) =>
    Boolean(value && typeof value === 'object' && 'error' in value && 'status' in value),
}));

import { listDesigns, readDesign } from '@/lib/social/designs';
import { AGENT_READS } from './reads';
import { socialDesignRead, socialDesignsRead, socialGuideRead } from './reads/social';
import { archiveDesignForAgent, type SocialStore, saveDesignForAgent } from './social';

const ACCESS = { isAdmin: false, pages: ['/admin/social'], source: 'db' as const };
const READER = { email: 'me@pyresauna.com', access: ACCESS };
const DB = {} as never;

function design(overrides: Record<string, unknown> = {}) {
  return {
    id: 'd1',
    slug: 'winter-hours',
    kind: 'post',
    title: 'Winter hours',
    description: '',
    sizes: [{ size: 'square', format: 'png' }],
    pages: 1,
    revision: 3,
    templateSlug: null,
    updatedAt: '2026-12-18T00:00:00Z',
    updatedBy: 'me@pyresauna.com',
    archivedAt: null,
    previewPath: '/admin/social/winter-hours',
    files: { html: '<section class="page" data-page="1">Old</section>', css: '.a{}' },
    createdAt: '2026-12-01T00:00:00Z',
    createdBy: null,
    ...overrides,
  };
}

function store(found: Record<string, ReturnType<typeof design> | null> = {}) {
  const save = vi.fn(async (_access, _actor, input: Record<string, unknown>) => ({
    design: design({
      slug: (input.slug as string) ?? 'new-design',
      revision: ((input.baseRevision as number) ?? 0) + 1,
    }),
    previewPath: `/admin/social/${(input.slug as string) ?? 'new-design'}`,
    removed: [],
  }));
  const fake = {
    read: vi.fn(async (_access, slug: string) => found[slug] ?? null),
    save,
    archive: vi.fn(async () => design({ archivedAt: '2026-12-18T01:00:00Z', revision: 4 })),
  };
  return fake as unknown as SocialStore & typeof fake;
}

beforeEach(() => vi.clearAllMocks());

describe('social reads', () => {
  it('are registered and need the Social page', () => {
    expect(AGENT_READS.social_designs).toBe(socialDesignsRead);
    expect(AGENT_READS.social_design).toBe(socialDesignRead);
    expect(AGENT_READS.social_guide).toBe(socialGuideRead);
    expect(socialDesignsRead.canRead(ACCESS)).toBe(true);
    expect(socialDesignsRead.canRead({ ...ACCESS, pages: ['/admin/schedule'] })).toBe(false);
  });

  it('lists designs without their code, with sizes by name', async () => {
    vi.mocked(listDesigns).mockResolvedValue([design(), design({ slug: 'b' })] as never);
    const result = (await socialDesignsRead.read(DB, READER, { kind: 'post', limit: 1 })) as {
      designs: Record<string, unknown>[];
      more: number;
    };
    expect(listDesigns).toHaveBeenCalledWith(ACCESS, { kind: 'post', includeArchived: false });
    expect(result.designs).toHaveLength(1);
    expect(result.more).toBe(1);
    expect(result.designs[0]).toMatchObject({
      slug: 'winter-hours',
      sizes: ['square'],
      revision: 3,
    });
    expect(result.designs[0]).not.toHaveProperty('files');
  });

  it('reads one design with its files and revision', async () => {
    vi.mocked(readDesign).mockResolvedValue(design() as never);
    const result = (await socialDesignRead.read(DB, READER, { slug: 'winter-hours' })) as {
      design: Record<string, unknown>;
    };
    expect(result.design.files).toEqual(design().files);
    expect(result.design.revision).toBe(3);
  });

  it('says when there is no such design', async () => {
    vi.mocked(readDesign).mockResolvedValue(null);
    const result = await socialDesignRead.read(DB, READER, { slug: 'nope' });
    expect(result).toMatchObject({ status: 404 });
  });

  it('gives the guide with the kinds and sizes', async () => {
    const result = (await socialGuideRead.read(DB, READER, {})) as Record<string, unknown>;
    expect(result.guide).toContain('Pyre');
    expect(result.kinds).toContain('menu');
    expect(result.sizes).toContain('square');
  });
});

describe('saving a design', () => {
  it('changes only the file sent, against the revision read, as the person', async () => {
    const fake = store({ 'winter-hours': design() });
    const result = await saveDesignForAgent(
      ACCESS,
      'me@pyresauna.com',
      {
        slug: 'winter-hours',
        baseRevision: 3,
        files: { css: '.b{}' },
        note: 'Bigger headline',
      },
      fake
    );
    expect(result.status).toBe(200);
    const [, actor, input] = fake.save.mock.calls[0] as [unknown, string, Record<string, unknown>];
    expect(actor).toBe('me@pyresauna.com');
    expect(input).toMatchObject({
      slug: 'winter-hours',
      baseRevision: 3,
      title: 'Winter hours',
      kind: 'post',
      files: { html: design().files.html, css: '.b{}' },
      note: 'Pyre Agent: Bigger headline',
    });
    expect(result.body.previewPath).toBe('/admin/social/winter-hours');
  });

  it('needs baseRevision to change a design, and says what it is', async () => {
    const fake = store({ 'winter-hours': design() });
    const result = await saveDesignForAgent(
      ACCESS,
      'me@pyresauna.com',
      { slug: 'winter-hours', files: { css: '' } },
      fake
    );
    expect(result.status).toBe(400);
    expect(result.body.revision).toBe(3);
    expect(fake.save).not.toHaveBeenCalled();
  });

  it('passes back the current revision when the design moved on', async () => {
    const fake = store({ 'winter-hours': design({ revision: 5 }) });
    fake.save.mockResolvedValueOnce({
      error: 'Someone else saved this design',
      status: 409,
    } as never);
    const result = await saveDesignForAgent(
      ACCESS,
      'me@pyresauna.com',
      {
        slug: 'winter-hours',
        baseRevision: 3,
        files: { css: '.b{}' },
      },
      fake
    );
    expect(result).toEqual({
      status: 409,
      body: { error: 'Someone else saved this design', revision: 5 },
    });
  });

  it('starts a new design from a template, copying its files and sizes', async () => {
    const template = design({ slug: 'event-template', kind: 'template', title: 'Event' });
    const fake = store({ 'event-template': template });
    const result = await saveDesignForAgent(
      ACCESS,
      'me@pyresauna.com',
      {
        fromSlug: 'event-template',
        title: 'Full moon soak',
        kind: 'post',
        sizes: ['square', 'story'],
      },
      fake
    );
    expect(result.status).toBe(200);
    const input = fake.save.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(input).toMatchObject({
      title: 'Full moon soak',
      kind: 'post',
      templateSlug: 'event-template',
      files: template.files,
      sizes: [
        { size: 'square', format: 'png' },
        { size: 'story', format: 'png' },
      ],
    });
    expect(input).not.toHaveProperty('slug');
  });

  it('needs html or a starting point for a new design', async () => {
    const result = await saveDesignForAgent(
      ACCESS,
      'me@pyresauna.com',
      { title: 'Empty', kind: 'post' },
      store()
    );
    expect(result.status).toBe(400);
  });

  it('refuses fromSlug together with a slug', async () => {
    const result = await saveDesignForAgent(
      ACCESS,
      'me@pyresauna.com',
      { slug: 'a', fromSlug: 'b', baseRevision: 1 },
      store()
    );
    expect(result.status).toBe(400);
  });

  it('passes the store issues back so the agent can fix them', async () => {
    const fake = store();
    fake.save.mockResolvedValueOnce({
      error: 'The design is not valid',
      status: 400,
      issues: ['kind: Invalid option'],
    } as never);
    const result = await saveDesignForAgent(
      ACCESS,
      'me@pyresauna.com',
      { title: 'X', html: '', files: { html: '<p>x</p>' } },
      fake
    );
    expect(result).toEqual({
      status: 400,
      body: { error: 'The design is not valid', issues: ['kind: Invalid option'] },
    });
  });
});

describe('archiving a design', () => {
  it('archives against the revision, or restores', async () => {
    const fake = store();
    const result = await archiveDesignForAgent(
      ACCESS,
      'me@pyresauna.com',
      { slug: 'winter-hours', baseRevision: 3 },
      fake
    );
    expect(result.status).toBe(200);
    expect(fake.archive).toHaveBeenCalledWith(ACCESS, 'me@pyresauna.com', 'winter-hours', 3, true);
    await archiveDesignForAgent(
      ACCESS,
      'me@pyresauna.com',
      { slug: 'winter-hours', baseRevision: 4, restore: true },
      fake
    );
    expect(fake.archive).toHaveBeenLastCalledWith(
      ACCESS,
      'me@pyresauna.com',
      'winter-hours',
      4,
      false
    );
  });

  it('needs the revision', async () => {
    const result = await archiveDesignForAgent(
      ACCESS,
      'me@pyresauna.com',
      { slug: 'winter-hours' },
      store()
    );
    expect(result.status).toBe(400);
  });
});
