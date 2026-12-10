// The area reads (checklist runs, guests, lost & found, …) go to
// /api/agent/pyre as the person, which owns their filters and visibility.
// What the agent side owns: a read outside the scope's `reads` is refused
// before the network, the email always comes from the scope, the model's
// filters pass through untouched, and the prompt names only the tools this
// person has.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const postAgentApi = vi.fn(
  async (_path: string, _body: Record<string, unknown>, _signal?: AbortSignal) => ({
  status: 200,
  body: { ok: true } as Record<string, unknown>,
})
);
vi.mock('../agent/lib/api', () => ({ postAgentApi }));

const { AREA_READS, readArea } = await import('../agent/lib/knowledge/area-reads');
const { areaReadsLine, knowledgeInstructionsFor } = await import('../agent/lib/prompts/knowledge');
const { DEFAULT_KNOWLEDGE_SCOPE } = await import('../agent/lib/role');

const SCOPE = {
  ...DEFAULT_KNOWLEDGE_SCOPE,
  email: 'sam@pyresauna.com',
  reads: ['checklist_runs', 'guest_checkins'],
};

beforeEach(() => postAgentApi.mockClear());

describe('readArea', () => {
  it('refuses a read the scope does not list, before the network', async () => {
    const result = await readArea(SCOPE, 'lost_found', { query: 'bottle' });
    expect(result.error).toContain('Lost & Found');
    expect(postAgentApi).not.toHaveBeenCalled();
  });

  it('sends the filters as the person in the scope, abortable by Stop', async () => {
    const signal = new AbortController().signal;
    await readArea(
      SCOPE,
      'checklist_runs',
      { sop: 'closing', from: '2026-11-30', gaps: true },
      signal
    );
    expect(postAgentApi).toHaveBeenCalledWith(
      '/api/agent/pyre',
      {
        email: 'sam@pyresauna.com',
        sessionId: null,
        op: 'checklist_runs',
        input: { sop: 'closing', from: '2026-11-30', gaps: true },
      },
      signal
    );
  });

  it('passes the integrations app’s refusal through as an error', async () => {
    postAgentApi.mockResolvedValueOnce({ status: 403, body: { error: 'Guest profiles are off' } });
    expect(await readArea(SCOPE, 'guest_checkins', {})).toEqual({ error: 'Guest profiles are off' });
  });

  it('needs an asker email', async () => {
    expect(await readArea({ ...SCOPE, email: '' }, 'checklist_runs', {})).toHaveProperty('error');
    expect(postAgentApi).not.toHaveBeenCalled();
  });
});

describe('areaReadsLine', () => {
  it('names only the tools this person has', () => {
    const line = areaReadsLine(SCOPE.reads);
    expect(line).toContain('`get_checklist_runs`');
    expect(line).toContain('`get_guest_checkins`');
    expect(line).not.toContain('get_lost_found');
    expect(areaReadsLine([])).toContain('None of the');
  });

  it('has a tool name for every area read', () => {
    const line = areaReadsLine(Object.keys(AREA_READS));
    expect(line.match(/`/g)?.length).toBe(Object.keys(AREA_READS).length * 2);
  });

  it('lands in the knowledge prompt', () => {
    const prompt = knowledgeInstructionsFor('2026-12-01', SCOPE);
    expect(prompt).toContain('## Around the studio');
    expect(prompt).toContain(areaReadsLine(SCOPE.reads));
  });
});
