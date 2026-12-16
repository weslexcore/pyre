// Customer-email suggestions (journeys, newsletters, campaigns) go to
// /api/agent/pyre as op 'suggest' like SOP and message ones, but only for a
// person whose scope has the page's read: anyone else is refused here, before
// the network, and the integrations app checks the live grant again.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const postAgentApi = vi.fn(async (_path: string, _body: Record<string, unknown>) => ({
  status: 200,
  body: { suggestion: { id: 's1' }, reviewer: 'you' } as Record<string, unknown>,
}));
vi.mock('../agent/lib/api', () => ({ postAgentApi }));

const { suggest } = await import('../agent/lib/knowledge/suggest');
const { DEFAULT_KNOWLEDGE_SCOPE } = await import('../agent/lib/role');

const scope = (reads: string[]) => ({ ...DEFAULT_KNOWLEDGE_SCOPE, email: 'lead@pyresauna.com', reads });

beforeEach(() => postAgentApi.mockClear());

describe('email suggestions', () => {
  it('are refused before the network without the page', async () => {
    const result = await suggest(scope(['email_stats']), 'sess-1', 'journey.edit', {
      journeyId: 'welcome',
      rationale: 'Shorter subject',
    });
    expect(result).toHaveProperty('error');
    expect(postAgentApi).not.toHaveBeenCalled();
  });

  it('are filed as the person with the page', async () => {
    const result = await suggest(scope(['journeys', 'journey']), 'sess-1', 'journey.edit', {
      journeyId: 'welcome',
      baseRevision: 3,
      rationale: 'Shorter subject',
    });
    expect(postAgentApi).toHaveBeenCalledWith(
      '/api/agent/pyre',
      expect.objectContaining({
        op: 'suggest',
        sessionId: 'sess-1',
        input: {
          kind: 'journey.edit',
          payload: { journeyId: 'welcome', baseRevision: 3 },
          rationale: 'Shorter subject',
        },
      }),
      undefined
    );
    expect(result).toMatchObject({ reviewer: 'you' });
  });

  it('file a template edit only for a person with the Email Templates page', async () => {
    const refused = await suggest(scope(['journeys']), 'sess-1', 'email_template.edit', {
      key: 'partner-verified',
      rationale: 'Warmer',
    });
    expect(refused).toHaveProperty('error');
    expect(postAgentApi).not.toHaveBeenCalled();

    await suggest(scope(['email_templates']), 'sess-1', 'email_template.edit', {
      key: 'partner-verified',
      baseRevision: 2,
      doc: { subject: 'Hi' },
      rationale: 'Warmer',
    });
    expect(postAgentApi).toHaveBeenCalledWith(
      '/api/agent/pyre',
      expect.objectContaining({
        input: expect.objectContaining({
          kind: 'email_template.edit',
          payload: { key: 'partner-verified', baseRevision: 2, doc: { subject: 'Hi' } },
        }),
      }),
      undefined
    );
  });
});
