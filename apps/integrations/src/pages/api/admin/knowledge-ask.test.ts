// The Ask route's controls for an answer being written: Stop (cancel), the
// stopped answer's text (stopped), and "Send now" (steer). What is pinned
// here: each needs the caller's own session token, a plain send into a
// running turn is still refused (the chat queues it instead), a steer only
// ever joins a running turn, and a stopped answer never overwrites a
// finished one.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const requirePage = vi.fn();
const readEveSessionTail = vi.fn();
const sendEveFollowUp = vi.fn();
const cancelEveTurn = vi.fn();
const update = vi.fn();

vi.mock('@/lib/auth/admin', () => ({
  requirePage: (c: unknown, page: unknown) => requirePage(c, page),
  assertSameOrigin: () => null,
}));
vi.mock('@/lib/agent/eve-config', () => ({
  agentsEveConfig: () => ({ baseUrl: 'https://agents.test', channelSecret: 'secret' }),
}));
vi.mock('@/lib/knowledge/ask-token', () => ({
  createAskSessionToken: (id: string) => `token-for-${id}`,
  verifyAskSessionToken: (token: string, id: string, email: string) =>
    token === `token-for-${id}` && email === 'sam@pyresauna.com',
}));
vi.mock('@/lib/knowledge/conversation', () => ({
  conversationOf: async (_db: unknown, _email: string, id: string) => id,
  conversationTurns: async () => [],
  linkSession: async () => undefined,
}));
vi.mock('@/lib/knowledge/scope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/knowledge/scope')>()),
  knowledgeScopeFor: async () => ({ email: 'sam@pyresauna.com', reads: [] }),
  knowledgeHeaders: () => ({}),
}));
vi.mock('@/lib/schedule/eve-session', () => ({
  readEveSessionTail: (...args: unknown[]) => readEveSessionTail(...args),
  sendEveFollowUp: (...args: unknown[]) => sendEveFollowUp(...args),
  cancelEveTurn: (...args: unknown[]) => cancelEveTurn(...args),
  countEveSessionEvents: async () => 10,
  openEveSessionStream: async () => null,
  startEveSession: async () => 'sess_new',
}));

/** A knowledge_queries update chain that records its filters. */
function fakeDb(rows: unknown[] = [{ id: 'row-1' }]) {
  const filters: Array<[string, unknown]> = [];
  const chain = {
    eq: (column: string, value: unknown) => {
      filters.push([column, value]);
      return chain;
    },
    in: (column: string, value: unknown) => {
      filters.push([column, value]);
      return chain;
    },
    select: async () => ({ data: rows, error: null }),
  };
  update.mockImplementation(() => chain);
  // Reads (who owns the conversation, who sent the running turn) find nothing:
  // the caller's own conversation, not shared.
  const read = {
    eq: () => read,
    order: () => read,
    limit: () => read,
    maybeSingle: async () => ({ data: null, error: null }),
  };
  return { db: { from: () => ({ update, select: () => read }) }, filters };
}

let db: ReturnType<typeof fakeDb>;
vi.mock('@/lib/db', () => ({ getDb: () => db.db }));

const { POST } = await import('./knowledge-ask');

const SESSION = { id: 'sess_1', token: 'token-for-sess_1' };

const post = (body: Record<string, unknown>) =>
  POST({
    cookies: {},
    request: new Request('https://x.test/api/admin/knowledge-ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    // biome-ignore lint/suspicious/noExplicitAny: only the two fields the route reads matter
  } as any);

beforeEach(() => {
  requirePage.mockReset().mockResolvedValue({
    user: { email: 'sam@pyresauna.com' },
    access: { isAdmin: false, pages: ['/admin/ask'] },
  });
  readEveSessionTail.mockReset().mockResolvedValue({ state: 'running' });
  sendEveFollowUp.mockReset().mockResolvedValue({ ok: true });
  cancelEveTurn.mockReset().mockResolvedValue({ ok: true, status: 'accepted' });
  update.mockReset();
  db = fakeDb();
});

describe('POST /api/admin/knowledge-ask — Stop', () => {
  it('cancels the turn the caller saw, in their own session', async () => {
    const res = await post({ action: 'cancel', session: SESSION, turnId: 'turn-3' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: 'accepted' });
    expect(cancelEveTurn).toHaveBeenCalledWith(expect.anything(), 'sess_1', 'turn-3');
  });

  it('treats no turn to stop as success', async () => {
    cancelEveTurn.mockResolvedValue({ ok: true, status: 'no_active_turn' });
    const res = await post({ action: 'cancel', session: SESSION });
    expect(await res.json()).toEqual({ ok: true, status: 'no_active_turn' });
    expect(cancelEveTurn).toHaveBeenCalledWith(expect.anything(), 'sess_1', null);
  });

  it('refuses someone else’s session', async () => {
    const res = await post({ action: 'cancel', session: { id: 'sess_1', token: 'forged' } });
    expect(res.status).toBe(403);
    expect(cancelEveTurn).not.toHaveBeenCalled();
  });

  it('says so when the agent refuses the cancel', async () => {
    cancelEveTurn.mockResolvedValue({ ok: false, detail: 'HTTP 500: boom' });
    const res = await post({ action: 'cancel', session: SESSION, turnId: 'turn-3' });
    expect(res.status).toBe(502);
  });
});

describe('POST /api/admin/knowledge-ask — the stopped answer', () => {
  it('saves the streamed text onto the caller’s unfinished turn only', async () => {
    const res = await post({
      action: 'stopped',
      session: SESSION,
      turnId: 'turn-3',
      partial: '  Half an answer  ',
    });
    expect(await res.json()).toEqual({ ok: true, recorded: true });
    expect(update).toHaveBeenCalledWith({ answer: 'Half an answer', status: 'cancelled' });
    expect(db.filters).toEqual([
      ['session_id', 'sess_1'],
      ['turn_id', 'turn-3'],
      ['asked_by', 'sam@pyresauna.com'],
      // A finished (answered) turn is never overwritten.
      ['status', ['pending', 'cancelled']],
    ]);
  });

  it('writes nothing without text, and needs the turn', async () => {
    expect(
      await (await post({ action: 'stopped', session: SESSION, turnId: 't', partial: ' ' })).json()
    ).toEqual({ ok: true, recorded: false });
    expect((await post({ action: 'stopped', session: SESSION, partial: 'x' })).status).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });
});

describe('POST /api/admin/knowledge-ask — Send now and plain sends', () => {
  it('still refuses a plain send while a turn is running', async () => {
    const res = await post({ question: 'And the bucket?', session: SESSION });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('busy');
    expect(sendEveFollowUp).not.toHaveBeenCalled();
  });

  it('steers a message into the running turn', async () => {
    const res = await post({
      question: 'Only the upstairs one',
      session: SESSION,
      turnPolicy: 'steer',
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ ok: true, sessionId: 'sess_1', steered: true });
    const [, sessionId, message, options] = sendEveFollowUp.mock.calls[0];
    expect(sessionId).toBe('sess_1');
    expect(message).toContain('<staff-question>\nOnly the upstairs one\n</staff-question>');
    expect(message).toContain('While you were answering');
    expect(options).toEqual({ turnPolicy: 'steer' });
  });

  it('does not steer when no turn is running, so the chat sends it as the next turn', async () => {
    readEveSessionTail.mockResolvedValue({ state: 'waiting' });
    const res = await post({ question: 'x', session: SESSION, turnPolicy: 'steer' });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('not_running');
    expect(sendEveFollowUp).not.toHaveBeenCalled();
  });

  it('does not steer into someone else’s session', async () => {
    const res = await post({
      question: 'x',
      session: { id: 'sess_1', token: 'forged' },
      turnPolicy: 'steer',
    });
    expect(res.status).toBe(409);
    expect(readEveSessionTail).not.toHaveBeenCalled();
  });
});
