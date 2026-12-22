// Pyre Agent's Stripe read: admins only, GET on the listed paths alone,
// Eastern days, paging that never skips, nothing private in what comes back,
// and errors the model can act on. fetch is mocked, so the client is real.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  matchEndpoint,
  parseStripeInput,
  parseSummaryInput,
  STRIPE_ENDPOINTS,
  stripeRead,
} from './stripe';

const ADMIN = { email: 'wes@pyresauna.com', access: { isAdmin: true, pages: [] } } as never;
const db = {} as never;
const fetchMock = vi.fn();

const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const asked = (call = 0) => new URL(String(fetchMock.mock.calls[call][0]));

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('STRIPE_REPORTING_KEY', 'rk_live_abc');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('what may be read', () => {
  it('is the list the agent’s reference documents (tests/stripe.test.ts there)', () => {
    expect(STRIPE_ENDPOINTS).toEqual([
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

  it('takes ids, and nothing off the list', () => {
    expect(matchEndpoint('/v1/charges/ch_3Nabc123')).toBe('/v1/charges/{id}');
    for (const path of [
      '/v1/charges/search',
      '/v1/charges/ch_3Nabc123/refund',
      '/v1/charges/../accounts',
      '/v1/charges/ch_3Nabc123?expand=x',
      '/v1/accounts',
      '/v1/payment_methods',
      '/v1/balance/{id}',
    ]) {
      expect(matchEndpoint(path), path).toBeNull();
    }
  });

  it('is for admins only', () => {
    expect(stripeRead.canRead({ isAdmin: true, pages: [] } as never)).toBe(true);
    expect(stripeRead.canRead({ isAdmin: false, pages: ['/admin/business'] } as never)).toBe(false);
  });
});

describe('input', () => {
  it('turns Eastern days into created bounds and caps the page', () => {
    const q = parseStripeInput({
      path: '/v1/charges/',
      query: { limit: 500, customer: 'cus_1' },
      from: '2026-12-01',
      to: '2026-12-01',
      expand: ['data.customer'],
    });
    expect(q).toMatchObject({
      path: '/v1/charges',
      params: [
        ['customer', 'cus_1'],
        ['limit', '100'],
        ['created[gte]', String(Date.parse('2026-12-01T05:00:00Z') / 1000)],
        ['created[lt]', String(Date.parse('2026-12-02T05:00:00Z') / 1000)],
        ['expand[]', 'data.customer'],
      ],
    });
  });

  it.each([
    [{ path: '/v1/charges', from: '2026-02-30' }],
    [{ path: '/v1/charges', from: '2026-02-02', to: '2026-02-01' }],
    [{ path: '/v1/charges', from: '2026-02-01', query: { 'created[lt]': 5 } }],
    [{ path: '/v1/charges/ch_123', from: '2026-02-01' }],
    [{ path: '/v1/charges', pages: 11 }],
    [{ path: '/v1/charges', query: { 'a&b': 1 } }],
    [{ path: '/v1/charges', expand: ['data.*'] }],
    [{}],
  ])('refuses %j', (input) => {
    expect(parseStripeInput(input)).toHaveProperty('error');
  });

  it('bounds a summary, by day more tightly', () => {
    const range = (from: string, to: string, groupBy?: string) =>
      parseSummaryInput({ from, to, groupBy });
    expect(range('2026-01-01', '2026-12-31')).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
      groupBy: null,
    });
    expect(range('2025-01-01', '2026-12-31')).toHaveProperty('error');
    expect(range('2026-01-01', '2026-04-10', 'day')).not.toHaveProperty('error');
    expect(range('2026-01-01', '2026-04-11', 'day')).toHaveProperty('error');
    expect(range('2026-01-01', '2026-01-31', 'year')).toHaveProperty('error');
  });
});

describe('reading a path', () => {
  it('sends a GET with the key, and withholds what is private', async () => {
    fetchMock.mockResolvedValueOnce(
      answer({
        data: [
          {
            id: 'ch_1',
            amount: 4000,
            description: 'Drop-in for maria@example.com',
            receipt_url: 'https://pay.stripe.com/receipts/x',
            receipt_email: 'maria@example.com',
            failure_code: null,
            billing_details: { name: 'Maria', email: 'maria@example.com', phone: '555' },
            payment_method_details: {
              type: 'card',
              card: { brand: 'visa', last4: '4242', fingerprint: 'fp', exp_year: 2030 },
            },
            metadata: { customerEmail: 'maria@example.com', session: '88' },
          },
        ],
        has_more: false,
      })
    );
    const result = await stripeRead.read(db, ADMIN, { path: '/v1/charges' });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.method ?? 'GET').toBe('GET');
    expect(init.headers.Authorization).toBe('Bearer rk_live_abc');
    expect(result).toMatchObject({
      hasMore: false,
      items: [
        {
          id: 'ch_1',
          amount: 4000,
          description: 'Drop-in for [withheld]',
          billing_details: { name: 'Maria' },
          payment_method_details: { type: 'card', card: { brand: 'visa' } },
          metadata: { session: '88' },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/maria@|4242|receipt|555|exp_year|failure_code/);
  });

  it('follows pages from the last id, and says where to go on', async () => {
    fetchMock
      .mockResolvedValueOnce(answer({ data: [{ id: 'po_1' }, { id: 'po_2' }], has_more: true }))
      .mockResolvedValueOnce(answer({ data: [{ id: 'po_3' }], has_more: true }));
    const result = await stripeRead.read(db, ADMIN, {
      path: '/v1/payouts',
      query: { starting_after: 'po_0' },
      pages: 2,
    });
    expect(asked(0).searchParams.getAll('starting_after')).toEqual(['po_0']);
    expect(asked(1).searchParams.getAll('starting_after')).toEqual(['po_2']);
    expect(result).toMatchObject({ hasMore: true, nextCursor: 'po_3' });
  });

  it('goes on from the last item kept when a long answer is cut', async () => {
    const data = Array.from({ length: 100 }, (_, i) => ({
      id: `ch_${i}`,
      description: 'x'.repeat(1_500),
    }));
    fetchMock.mockResolvedValueOnce(answer({ data, has_more: false }));
    const result = (await stripeRead.read(db, ADMIN, {
      path: '/v1/charges',
      fields: ['description'],
    })) as { items: unknown[]; hasMore: boolean; nextCursor: string };
    expect(result.items.length).toBeLessThan(100);
    expect(result.hasMore).toBe(true);
    expect(result.nextCursor).toBe(`ch_${result.items.length - 1}`);
  });
});

describe('a summary', () => {
  it('totals the range in dollars', async () => {
    fetchMock.mockImplementation(async () =>
      answer({
        data: [
          {
            id: 'txn_1',
            amount: 4000,
            fee: 146,
            net: 3854,
            currency: 'usd',
            created: Date.parse('2026-12-02T17:00:00Z') / 1000,
            reporting_category: 'charge',
          },
        ],
        has_more: false,
      })
    );
    const result = await stripeRead.read(db, ADMIN, {
      summary: { from: '2026-12-01', to: '2026-12-05', groupBy: 'month' },
    });
    expect(asked().pathname).toBe('/v1/balance_transactions');
    expect(result).toMatchObject({
      to: '2026-12-05',
      transactions: 1,
      totals: [{ currency: 'usd', charges: { count: 1, amount: 40 }, fees: -1.46, net: 38.54 }],
      periods: [{ period: '2026-12', net: 38.54 }],
    });
    expect(result).not.toHaveProperty('incomplete');
    expect(result).not.toHaveProperty('testMode');
  });

  it('says when the money is not real', async () => {
    vi.stubEnv('STRIPE_REPORTING_KEY', 'rk_test_abc');
    fetchMock.mockResolvedValueOnce(answer({ data: [], has_more: false }));
    expect(
      await stripeRead.read(db, ADMIN, { summary: { from: '2026-12-01', to: '2026-12-02' } })
    ).toHaveProperty('testMode');
  });
});

describe('when Stripe cannot answer', () => {
  it('says it is not connected without a key', async () => {
    vi.stubEnv('STRIPE_REPORTING_KEY', '');
    const result = await stripeRead.read(db, ADMIN, { path: '/v1/balance' });
    expect(result).toMatchObject({ status: 503 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes on what a missing permission is, but not the key', async () => {
    fetchMock.mockResolvedValueOnce(
      answer(
        {
          error: {
            message: "The provided key 'rk_live_***abc' lacks 'rak_payout_read'.",
          },
        },
        403
      )
    );
    const result = (await stripeRead.read(db, ADMIN, { path: '/v1/payouts' })) as {
      error: string;
    };
    expect(result.error).toContain('rak_payout_read');
    expect(result.error).not.toContain('rk_live');
  });

  it('waits out a rate limit and tries again', async () => {
    vi.useFakeTimers();
    try {
      fetchMock
        .mockResolvedValueOnce(answer({}, 429, { 'retry-after': '1' }))
        .mockResolvedValueOnce(answer({ available: [{ amount: 5, currency: 'usd' }] }));
      const pending = stripeRead.read(db, ADMIN, { path: '/v1/balance' });
      await vi.runAllTimersAsync();
      expect(await pending).toMatchObject({ data: { available: [{ amount: 5 }] } });
    } finally {
      vi.useRealTimers();
    }
  });
});
