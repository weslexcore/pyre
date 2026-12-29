// The groups of tools a person switches off, for a chat or on a routine, are
// refused before anything is asked of the integrations app, and the refusal
// says they were switched off rather than that the person lacks the page.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const postAgentApi = vi.fn(async (..._args: unknown[]) => ({ status: 200, body: { ok: true } }));
vi.mock('../agent/lib/api', () => ({ postAgentApi: (...args: unknown[]) => postAgentApi(...args) }));

const { callPyre } = await import('../agent/lib/knowledge/boards');
const { DEFAULT_KNOWLEDGE_SCOPE, parseKnowledgeScope } = await import('../agent/lib/role');

const PERSON = { ...DEFAULT_KNOWLEDGE_SCOPE, email: 'sam@pyresauna.com', boards: true };

beforeEach(() => postAgentApi.mockClear());

describe('a group switched off', () => {
  it('stops emails and alerts, which no page gates', async () => {
    const off = { ...PERSON, toolsOff: ['send' as const] };
    for (const op of ['email', 'push'] as const) {
      const result = await callPyre(off, 'session-1', op, {});
      expect(String(result.error)).toContain('Send emails & alerts is switched off');
    }
    expect(postAgentApi).not.toHaveBeenCalled();
    await callPyre(PERSON, 'session-1', 'push', {});
    expect(postAgentApi).toHaveBeenCalledTimes(1);
  });

  it("stops an artifact's read of the same records, and no other", async () => {
    const off = { ...PERSON, toolsOff: ['business' as const, 'shift_notes' as const] };
    for (const source of ['stripe', 'shift_notes']) {
      expect(await callPyre(off, 'session-1', 'artifact_data', { source })).toHaveProperty('error');
    }
    expect(postAgentApi).not.toHaveBeenCalled();
    await callPyre(off, 'session-1', 'artifact_data', { source: 'cards' });
    expect(postAgentApi).toHaveBeenCalledTimes(1);
  });
});

describe('the routine run in a scope', () => {
  it('is kept when it is an id, and dropped otherwise', () => {
    const id = '2f1c8f0e-6d0b-4a53-9f0e-0d6a5f0c1b2a';
    expect(parseKnowledgeScope({ routineRunId: id }).routineRunId).toBe(id);
    expect(parseKnowledgeScope({ routineRunId: 'latest' })).not.toHaveProperty('routineRunId');
  });
});
