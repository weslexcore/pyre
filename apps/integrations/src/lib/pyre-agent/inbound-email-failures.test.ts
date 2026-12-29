import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// What happens to an email to Pyre Agent when something it needs is down:
// a verified sender always hears back, and nothing is lost for good.

const { state } = vi.hoisted(() => ({
  state: {
    db: null as unknown,
    canView: true,
    receive: null as unknown as () => Promise<unknown>,
    send: null as unknown as (args: Record<string, unknown>) => Promise<unknown>,
    start: null as unknown as () => Promise<string | null>,
  },
}));

vi.mock('@/lib/db', () => ({ getDb: () => state.db }));
vi.mock('@/lib/auth/access', () => ({
  listStaff: async () => [{ email: 'wes@pyresauna.com', active: true }],
  getAccess: async () => ({}),
}));
vi.mock('@/components/admin/adminTools', () => ({ canViewPage: () => state.canView }));
vi.mock('@/lib/agent/eve-config', () => ({ agentsEveConfig: () => ({}) }));
vi.mock('@/lib/email/resend', () => ({
  getResend: () => ({ emails: { receiving: { get: () => state.receive() } } }),
}));
vi.mock('@/lib/email/send', () => ({
  sendTemplate: (args: Record<string, unknown>) => state.send(args),
}));
vi.mock('@/lib/knowledge/conversation', () => ({
  conversationTurns: async () => [],
  linkSession: async () => {},
  sessionsOf: async (_db: unknown, _email: string, id: string) => [id],
}));
vi.mock('@/lib/knowledge/scope', () => ({
  EMAIL_BODY_MAX: 4000,
  buildEmailMessage: () => 'message',
  knowledgeHeaders: () => ({}),
  knowledgeScopeForAccess: async () => ({}),
}));
vi.mock('@/lib/origins', () => ({ appOrigin: () => 'https://app.test' }));
vi.mock('@/lib/schedule/eve-session', () => ({
  readEveSessionTail: async () => ({ state: 'gone' }),
  sendEveFollowUp: async () => ({ ok: true }),
  startEveSession: () => state.start(),
}));

import {
  finishEmailRun,
  INBOUND_TABLE,
  type InboundEmailRow,
  MAX_PER_HOUR,
  processInboundEmail,
  settleStaleEmailRuns,
  THREADS_TABLE,
} from './inbound-email';
import { mailboxFrom } from './mailbox';

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

/** The few PostgREST calls this module makes, over arrays. */
function memoryDb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    if (!tables[table]) tables[table] = [];
    const filters: Filter[] = [];
    let change: Row | null = null;
    let inserted: Row | null = null;
    const run = () => {
      if (inserted) {
        tables[table].push(inserted);
        return [inserted];
      }
      const rows = tables[table].filter((row) => filters.every((f) => f(row)));
      if (change) for (const row of rows) Object.assign(row, change);
      return rows;
    };
    const where = (filter: Filter) => {
      filters.push(filter);
      return query;
    };
    const one = async () => {
      const row = run()[0];
      return { data: row ? { ...row } : null, error: null };
    };
    const query = {
      select: () => query,
      order: () => query,
      limit: () => query,
      insert: (row: Row) => {
        inserted = { id: `${table}-${tables[table].length + 1}`, message_ids: [], ...row };
        return query;
      },
      update: (row: Row) => {
        change = row;
        return query;
      },
      eq: (key: string, value: unknown) => where((row) => row[key] === value),
      is: (key: string, value: unknown) => where((row) => (row[key] ?? null) === value),
      gte: (key: string, value: string) => where((row) => !!row[key] && String(row[key]) >= value),
      gt: (key: string, value: string) => where((row) => !!row[key] && String(row[key]) > value),
      lt: (key: string, value: string) => where((row) => !!row[key] && String(row[key]) < value),
      or: (expression: string) => {
        const any = [...expression.matchAll(/(\w+)\.(?:in\.\(([^)]*)\)|eq\.([^,]+))/g)];
        return where((row) =>
          any.some(([, key, list, value]) =>
            (list?.split(',') ?? [value]).includes(String(row[key]))
          )
        );
      },
      maybeSingle: one,
      single: one,
      // biome-ignore lint/suspicious/noThenProperty: PostgREST's builder is awaited as it is
      then: (resolve: (result: unknown) => void) => {
        const rows = run().map((row) => ({ ...row }));
        resolve({ data: rows, count: rows.length, error: null });
      },
    };
    return query;
  };
  return { from } as unknown as SupabaseClient;
}

const mailbox = mailboxFrom('agent@agent.pyresauna.com')!;
const FROM = 'wes@pyresauna.com';
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

let tables: Record<string, Row[]>;
let db: SupabaseClient;
let sent: Record<string, unknown>[];

const row = () => tables[INBOUND_TABLE][0] as unknown as InboundEmailRow;
const bodies = () => sent.map((args) => (args.props as { bodyMd: string }).bodyMd);
const tick = () =>
  settleStaleEmailRuns({ dryRun: false, timeRemainingMs: () => 60_000 } as Parameters<
    typeof settleStaleEmailRuns
  >[0]);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.stubEnv('AGENT_EMAIL_ADDRESS', mailbox.address);
  vi.stubEnv('AGENT_EMAIL_AUTHSERV_IDS', 'amazonses.com');
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(
        'Authentication-Results: amazonses.com; dmarc=pass header.from=pyresauna.com\r\n\r\nHi'
      )
  );
  tables = {
    [INBOUND_TABLE]: [
      {
        id: 'run-1',
        resend_email_id: 'rcv-1',
        subject: 'Towels',
        message_id: '<a@mail.test>',
        thread_id: null,
        thread_token: null,
        status: 'received',
        received_at: minutesAgo(0),
      },
    ],
    [THREADS_TABLE]: [],
  };
  db = memoryDb(tables);
  sent = [];
  state.db = db;
  state.canView = true;
  state.start = async () => 'session-1';
  state.receive = async () => ({
    data: {
      from: FROM,
      subject: 'Towels',
      text: 'How many?',
      html: null,
      headers: {},
      raw: { download_url: 'https://raw.test/1' },
      attachments: [],
    },
    error: null,
  });
  state.send = async (args) => {
    sent.push(args);
    return { status: 'sent', id: `sent-${sent.length}` };
  };
  return () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
});

describe('processInboundEmail', () => {
  it('tells a verified sender when the agent cannot be started', async () => {
    state.start = async () => {
      throw new Error('Agent session failed (HTTP 503)');
    };
    await processInboundEmail(db, mailbox, 'run-1');
    expect(row()).toMatchObject({
      status: 'failed',
      reply_due_at: null,
      reply_resend_id: 'sent-1',
    });
    expect(bodies()).toEqual([expect.stringContaining('could not finish an answer')]);
    expect(sent[0].to).toBe(FROM);
  });

  it('leaves an email it could not fetch for the tick, which processes it', async () => {
    const receive = state.receive;
    state.receive = async () => ({ data: null, error: { message: 'timeout' } });
    await processInboundEmail(db, mailbox, 'run-1');
    expect(row()).toMatchObject({ status: 'received', error: expect.stringContaining('timeout') });
    expect(sent).toEqual([]);

    // Too soon: the webhook may still be on it.
    state.receive = receive;
    expect(await tick()).toMatchObject({ unprocessed: 0 });
    tables[INBOUND_TABLE][0].received_at = minutesAgo(30);
    expect(await tick()).toMatchObject({ processed: 1 });
    expect(row()).toMatchObject({ status: 'running', session_id: 'session-1', error: null });
  });

  it('continues the thread it was sent to when the tick processes it', async () => {
    tables[THREADS_TABLE].push({
      id: 'thread-1',
      token: 'a'.repeat(36),
      owner_email: FROM,
      subject: 'Towels',
      message_ids: [],
      session_id: null,
    });
    Object.assign(tables[INBOUND_TABLE][0], {
      thread_token: 'a'.repeat(36),
      received_at: minutesAgo(30),
    });
    await tick();
    expect(row().thread_id).toBe('thread-1');
    expect(tables[THREADS_TABLE]).toHaveLength(1);
  });

  it('gives up on an email a day old', async () => {
    tables[INBOUND_TABLE][0].received_at = minutesAgo(25 * 60);
    await tick();
    expect(row().status).toBe('failed');
    expect(sent).toEqual([]);
  });

  it('vouches for nobody without the raw message', async () => {
    const receive = state.receive;
    state.receive = async () => {
      const result = (await receive()) as { data: Row };
      return {
        ...result,
        data: {
          ...result.data,
          raw: null,
          headers: { 'authentication-results': 'amazonses.com; dmarc=pass' },
        },
      };
    };
    await processInboundEmail(db, mailbox, 'run-1');
    expect(row()).toMatchObject({ status: 'rejected', reason: 'unverified: no raw message' });
    expect(sent).toEqual([]);
  });

  it('stops answering someone without access after the hourly limit', async () => {
    state.canView = false;
    await processInboundEmail(db, mailbox, 'run-1');
    expect(bodies()).toEqual([expect.stringContaining("isn't on your dashboard")]);

    for (let i = 1; i < MAX_PER_HOUR; i++) {
      tables[INBOUND_TABLE].push({ ...tables[INBOUND_TABLE][0], id: `earlier-${i}` });
    }
    tables[INBOUND_TABLE].push({
      ...tables[INBOUND_TABLE][0],
      id: 'one-more',
      status: 'received',
      reason: null,
      asker_email: null,
    });
    await processInboundEmail(db, mailbox, 'one-more');
    expect(tables[INBOUND_TABLE].at(-1)).toMatchObject({ reason: 'rate-limited' });
    expect(sent).toHaveLength(1);
  });
});

describe('a reply to everyone on the email', () => {
  beforeEach(() => {
    const receive = state.receive;
    state.receive = async () => {
      const result = (await receive()) as { data: Row };
      return {
        ...result,
        data: { ...result.data, to: [mailbox.address, FROM], cc: ['Vendor <v@towels.test>'] },
      };
    };
  });

  it('copies them on the answer', async () => {
    await processInboundEmail(db, mailbox, 'run-1');
    tables.knowledge_queries = [
      { session_id: 'session-1', turn_id: 'turn-1', answer: 'You have 38.' },
    ];
    await finishEmailRun(db, 'run-1', { ok: true }, 'session-1', 'turn-1');
    expect(sent).toMatchObject([{ to: FROM, cc: ['v@towels.test'] }]);
    // Not on the team, so the conversation is not shared with them.
    expect(tables.pyre_agent_conversation_shares ?? []).toEqual([]);
  });

  it('tells only the sender when there is no answer', async () => {
    await processInboundEmail(db, mailbox, 'run-1');
    await finishEmailRun(db, 'run-1', { ok: false, error: 'x' }, 'session-1');
    expect(bodies()).toEqual([expect.stringContaining('could not finish an answer')]);
    expect(sent[0]).not.toHaveProperty('cc');
  });
});

describe('a reply that could not be sent', () => {
  it('is sent by the tick, with the answer of its own turn, once', async () => {
    await processInboundEmail(db, mailbox, 'run-1');
    tables.knowledge_queries = [
      { session_id: 'session-1', turn_id: 'turn-1', answer: 'Another answer' },
      { session_id: 'session-1', turn_id: 'turn-2', answer: 'You have 38.' },
    ];
    const send = state.send;
    state.send = async () => {
      throw new Error('429');
    };
    expect(await finishEmailRun(db, 'run-1', { ok: true }, 'session-1', 'turn-2')).toBe(true);
    expect(row()).toMatchObject({ status: 'answered', error: 'Reply not sent: 429' });
    expect(row().reply_due_at).toBeTruthy();

    state.send = send;
    tables[INBOUND_TABLE][0].reply_due_at = minutesAgo(30);
    expect(await tick()).toMatchObject({ owed: 1, resent: 1 });
    expect(bodies()).toEqual(['You have 38.']);
    expect(row()).toMatchObject({ reply_due_at: null, reply_resend_id: 'sent-1' });
    expect(await tick()).toMatchObject({ owed: 0 });
  });
});
