// The Social page's design tools. The reads are area reads (area-reads.test
// covers their plumbing); this pins the writes: they need the Social page
// (carried as the social_designs read), they go out as the person with the
// session id and no abort signal, the model's input passes through, mistakes
// the model can fix come back before the network, and a refusal (a stale
// revision) comes back with the current revision so it can read again.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const postAgentApi = vi.fn(
  async (_path: string, _body: Record<string, unknown>, _signal?: AbortSignal) => ({
    status: 200,
    body: {
      design: { slug: 'winter-hours', previewPath: '/admin/social/winter-hours' },
      previewPath: '/admin/social/winter-hours',
    } as Record<
      string,
      unknown
    >,
  })
);
vi.mock('../agent/lib/api', () => ({ postAgentApi }));

const { archiveSocialDesign, checkDesignFiles, saveSocialDesign, withPreviewUrls } = await import(
  '../agent/lib/knowledge/social'
);
const { areaReadsLine, knowledgeInstructionsFor } = await import('../agent/lib/prompts/knowledge');
const { DEFAULT_KNOWLEDGE_SCOPE } = await import('../agent/lib/role');

const SCOPE = {
  ...DEFAULT_KNOWLEDGE_SCOPE,
  email: 'wes@pyresauna.com',
  reads: ['social_designs', 'social_design', 'social_guide'],
};
const FILES = { html: '<section class="page" data-page="1"></section>', css: '' };

beforeEach(() => postAgentApi.mockClear());

describe('saveSocialDesign', () => {
  it('saves as the person, with the session, and no abort signal', async () => {
    const input = { title: 'Winter hours', kind: 'post', sizes: ['square'], files: FILES };
    const result = await saveSocialDesign(SCOPE, 'sess_1', input);
    expect(result.previewUrl).toBe('https://integrations.pyresauna.com/admin/social/winter-hours');
    expect(result.design).toEqual({
      slug: 'winter-hours',
      previewUrl: 'https://integrations.pyresauna.com/admin/social/winter-hours',
    });
    expect(postAgentApi).toHaveBeenCalledWith('/api/agent/pyre', {
      email: 'wes@pyresauna.com',
      sessionId: 'sess_1',
      op: 'social_design_save',
      input,
    });
  });

  it('needs the Social page', async () => {
    const result = await saveSocialDesign({ ...SCOPE, reads: ['social_guide'] }, 'sess_1', {
      title: 'x',
      files: FILES,
    });
    expect(result.error).toContain('Social & Print');
    expect(postAgentApi).not.toHaveBeenCalled();
  });

  it('needs a session to save from', async () => {
    expect(await saveSocialDesign(SCOPE, null, { title: 'x', files: FILES })).toHaveProperty('error');
    expect(postAgentApi).not.toHaveBeenCalled();
  });

  it('passes a stale-revision refusal back with the current revision', async () => {
    postAgentApi.mockResolvedValueOnce({
      status: 409,
      body: { error: 'The design moved on', revision: 4 },
    });
    const result = await saveSocialDesign(SCOPE, 'sess_1', {
      slug: 'winter-hours',
      baseRevision: 3,
      files: { css: 'h1 { color: red; }' },
    });
    expect(result).toEqual({ error: 'The design moved on', revision: 4 });
  });
});

describe('checkDesignFiles', () => {
  it('keeps fromSlug for new designs', () => {
    expect(checkDesignFiles({ slug: 'a', baseRevision: 1, fromSlug: 'b' })).toContain('new design only');
  });

  it('needs files or a design to start from, for a new one', () => {
    expect(checkDesignFiles({ title: 'x' })).toContain('needs its html');
    expect(checkDesignFiles({ title: 'x', fromSlug: 'gift-card' })).toBeNull();
  });

  it('needs the revision read, for a change', () => {
    expect(checkDesignFiles({ slug: 'a', files: FILES })).toContain('baseRevision');
    expect(checkDesignFiles({ slug: 'a', baseRevision: 0, files: FILES })).toBeNull();
  });

  it('caps the size', () => {
    expect(checkDesignFiles({ title: 'x', files: { html: 'x'.repeat(400_001) } })).toContain(
      'KB'
    );
  });
});

describe('archiveSocialDesign', () => {
  it('sends the archive op as the person', async () => {
    await archiveSocialDesign(SCOPE, 'sess_1', { slug: 'old-menu', baseRevision: 2 });
    expect(postAgentApi).toHaveBeenCalledWith('/api/agent/pyre', {
      email: 'wes@pyresauna.com',
      sessionId: 'sess_1',
      op: 'social_design_archive',
      input: { slug: 'old-menu', baseRevision: 2 },
    });
  });
});

describe('the prompt', () => {
  it('names the design reads only for people with the page', () => {
    expect(areaReadsLine(SCOPE.reads)).toContain('`get_social_designs`');
    expect(areaReadsLine(['checklist_runs'])).not.toContain('get_social_designs');
  });

  it('explains how to make and link a design', () => {
    const prompt = knowledgeInstructionsFor('2026-12-18', SCOPE);
    expect(prompt).toContain('save_social_design');
    expect(prompt).toContain('previewUrl');
  });
});

describe('withPreviewUrls', () => {
  it('turns every previewPath in a read into a link on the dashboard', () => {
    const out = withPreviewUrls({
      designs: [{ slug: 'a', previewPath: '/admin/social/a' }],
      url: '/admin/social',
    });
    expect(out).toEqual({
      designs: [{ slug: 'a', previewUrl: 'https://integrations.pyresauna.com/admin/social/a' }],
      url: 'https://integrations.pyresauna.com/admin/social',
    });
  });
});
