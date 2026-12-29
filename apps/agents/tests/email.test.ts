// send_email routes through /api/agent/pyre as the person, which resolves the
// recipients against the staff roster and sends. What the agent side owns:
// anyone with Pyre Agent may call it (no page gate), the sender's email comes
// from the scope and the routine run from the session — never from the model —
// and a dry run sends nothing.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const postAgentApi = vi.fn(
  async (_path: string, _body: Record<string, unknown>, _signal?: AbortSignal) => ({
  status: 200,
  body: { subject: 's', sentTo: ['Wes'], alreadySent: [], notSent: [] } as Record<string, unknown>,
})
);
vi.mock('../agent/lib/api', () => ({ postAgentApi }));

const { areaOf } = await import('../agent/lib/knowledge/boards');
const { sendEmail } = await import('../agent/lib/knowledge/email');
const { DEFAULT_KNOWLEDGE_SCOPE } = await import('../agent/lib/role');

const STAFF = { ...DEFAULT_KNOWLEDGE_SCOPE, email: 'sam@pyresauna.com' };
const RUN = '0b6c2f0e-3f1e-4a52-9d55-6f3c8a1b2c3d';
const EMAIL = { to: ['me', 'shift leads'], subject: 'Re-order list', bodyMd: '- towels' };

beforeEach(() => postAgentApi.mockClear());
afterEach(() => vi.unstubAllEnvs());

describe('send_email', () => {
  it('needs no page beyond Pyre Agent', () => {
    expect(areaOf('email')).toBe('any');
  });

  it('sends as the scope email, with the routine run from the session', async () => {
    const result = await sendEmail(STAFF, 'session-1', RUN, EMAIL);
    expect(result).toMatchObject({ sentTo: ['Wes'] });
    // No abort signal: Stop in the chat never cuts a send off halfway.
    expect(postAgentApi).toHaveBeenCalledWith(
      '/api/agent/pyre',
      {
        email: 'sam@pyresauna.com',
        sessionId: 'session-1',
        op: 'email',
        input: { ...EMAIL, routineRunId: RUN },
      },
      undefined
    );
  });

  it('leaves the routine out of a live conversation', async () => {
    await sendEmail(STAFF, 'session-1', null, EMAIL);
    expect(postAgentApi.mock.calls[0][1].input).toEqual(EMAIL);
  });

  it('passes shareChat through only when asked for', async () => {
    await sendEmail(STAFF, 'session-1', null, { ...EMAIL, shareChat: true });
    expect(postAgentApi.mock.calls[0][1].input).toEqual({ ...EMAIL, shareChat: true });
    await sendEmail(STAFF, 'session-1', null, { ...EMAIL, shareChat: false });
    expect(postAgentApi.mock.calls[1][1].input).toEqual(EMAIL);
  });

  it('refuses without an asker email or a session', async () => {
    expect(await sendEmail(DEFAULT_KNOWLEDGE_SCOPE, 'session-1', null, EMAIL)).toHaveProperty('error');
    expect(await sendEmail(STAFF, null, null, EMAIL)).toHaveProperty('error');
    expect(postAgentApi).not.toHaveBeenCalled();
  });

  it('sends nothing in a dry run', async () => {
    vi.stubEnv('AGENT_FORCE_DRY_RUN', '1');
    expect(await sendEmail(STAFF, 'session-1', null, EMAIL)).toMatchObject({ dryRun: true });
    expect(postAgentApi).not.toHaveBeenCalled();
  });
});
