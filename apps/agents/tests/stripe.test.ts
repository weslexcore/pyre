// query_stripe: the reference is answered here without a network call, a read
// goes to /api/agent/pyre as the person (op `stripe`) only when their scope
// lists it, the prompt names the tool only for those who have it, and the
// path list matches the integrations app's allowlist
// (lib/pyre-agent/reads/stripe.test.ts there).

import { beforeEach, describe, expect, it, vi } from 'vitest';

const postAgentApi = vi.fn(
  async (_path: string, _body: Record<string, unknown>, _signal?: AbortSignal) => ({
    status: 200,
    body: { totals: [] } as Record<string, unknown>,
  })
);
vi.mock('../agent/lib/api', () => ({ postAgentApi }));

const { STRIPE_ENDPOINTS, queryStripe, stripeInputSchema, stripeToolDescription } = await import(
  '../agent/lib/knowledge/stripe'
);
const { areaReadsLine } = await import('../agent/lib/prompts/knowledge');
const { DEFAULT_KNOWLEDGE_SCOPE } = await import('../agent/lib/role');

const ADMIN = { ...DEFAULT_KNOWLEDGE_SCOPE, email: 'wes@pyresauna.com', reads: ['stripe'] };
const STAFF = { ...DEFAULT_KNOWLEDGE_SCOPE, email: 'sam@pyresauna.com', reads: ['momence'] };

beforeEach(() => postAgentApi.mockClear());

describe('the path reference', () => {
  it('lists the paths the integrations app allows, in its order', () => {
    expect(STRIPE_ENDPOINTS.map((e) => e.path)).toEqual([
      '/v1/balance',
      '/v1/balance_transactions',
      '/v1/balance_transactions/{id}',
      '/v1/charges',
      '/v1/charges/{id}',
      '/v1/payment_intents',
      '/v1/payment_intents/{id}',
      '/v1/refunds',
      '/v1/refunds/{id}',
      '/v1/disputes',
      '/v1/disputes/{id}',
      '/v1/payouts',
      '/v1/payouts/{id}',
      '/v1/customers',
      '/v1/customers/{id}',
      '/v1/invoices',
      '/v1/invoices/{id}',
      '/v1/subscriptions',
      '/v1/subscriptions/{id}',
      '/v1/products',
      '/v1/products/{id}',
      '/v1/prices',
      '/v1/prices/{id}',
    ]);
  });

  it('names every list in the tool description', () => {
    for (const { path } of STRIPE_ENDPOINTS.filter((e) => !e.path.endsWith('{id}'))) {
      expect(stripeToolDescription()).toContain(path);
    }
  });

  it('answers reference: true locally', async () => {
    expect(await queryStripe(ADMIN, { reference: true })).toHaveProperty('endpoints');
    expect(postAgentApi).not.toHaveBeenCalled();
  });
});

describe('queryStripe', () => {
  it('sends the summary as the person in the scope', async () => {
    const signal = new AbortController().signal;
    const input = stripeInputSchema.parse({
      summary: { from: '2026-11-01', to: '2026-11-30', groupBy: 'week' },
    });
    await queryStripe(ADMIN, input, signal);
    expect(postAgentApi).toHaveBeenCalledWith(
      '/api/agent/pyre',
      {
        email: 'wes@pyresauna.com',
        sessionId: null,
        op: 'stripe',
        input: { summary: { from: '2026-11-01', to: '2026-11-30', groupBy: 'week' } },
      },
      signal
    );
  });

  it('refuses someone whose scope lacks it, before the network', async () => {
    const result = await queryStripe(STAFF, { path: '/v1/payouts' });
    expect(result.error).toContain('admin');
    expect(postAgentApi).not.toHaveBeenCalled();
  });

  it('asks for a summary or a path', async () => {
    expect((await queryStripe(ADMIN, {})).error).toContain('summary');
    expect(postAgentApi).not.toHaveBeenCalled();
  });

  it('is named in the prompt only for people who have it', () => {
    expect(areaReadsLine(['stripe'])).toContain('`query_stripe`');
    expect(areaReadsLine(['momence'])).not.toContain('query_stripe');
  });
});
