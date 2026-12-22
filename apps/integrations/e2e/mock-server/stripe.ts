// Stripe for the mock server (STRIPE_API_BASE points here): the reads Pyre
// Agent makes for financial reporting, for two restricted keys. Any other key
// is a 401, as Stripe answers one that was mistyped or rolled.

import type { MockRequest, MockResponse, MockRoute } from '@pyre/e2e-utils/server';

export const STRIPE_KEYS = {
  /** Reads everything asked for. */
  full: 'rk_live_e2eReadsEverything0001',
  /** Was not given Read on Disputes. */
  noDisputes: 'rk_live_e2eCannotReadDisputes02',
} as const;

const LISTS = [
  'charges',
  'payment_intents',
  'disputes',
  'payouts',
  'customers',
  'invoices',
  'subscriptions',
  'products',
  'prices',
];

const error = (status: number, message: string): MockResponse => ({
  status,
  json: { error: { type: 'invalid_request_error', message } },
});

/** One $100 charge a week, each costing $3.20. */
const ledger = (query: URLSearchParams) => {
  const created = Number(query.get('created[gte]') ?? 0) + 3600;
  return [
    {
      id: `txn_${created}`,
      object: 'balance_transaction',
      amount: 10_000,
      fee: 320,
      net: 9_680,
      currency: 'usd',
      created,
      reporting_category: 'charge',
      fee_details: [{ type: 'stripe_fee', amount: 320 }],
    },
  ];
};

export function stripeRoutes(): MockRoute[] {
  const keyed =
    (handler: (request: MockRequest) => unknown, resource?: string) =>
    (request: MockRequest): MockResponse => {
      const key = String(request.headers.authorization ?? '').replace('Bearer ', '');
      if (!(Object.values(STRIPE_KEYS) as string[]).includes(key)) {
        return error(401, 'Invalid API Key provided: rk_live_****');
      }
      if (!request.headers['stripe-version']) return error(400, 'No Stripe-Version');
      if (resource === 'disputes' && key === STRIPE_KEYS.noDisputes) {
        return error(403, 'The provided key does not have the required permissions.');
      }
      return { json: handler(request) };
    };

  return [
    {
      path: '/stripe/v1/balance',
      handler: keyed(() => ({ object: 'balance', available: [], pending: [] })),
    },
    {
      path: '/stripe/v1/balance_transactions',
      handler: keyed(({ query }) => ({ object: 'list', data: ledger(query), has_more: false })),
    },
    ...LISTS.map((resource) => ({
      path: `/stripe/v1/${resource}`,
      handler: keyed(
        () => ({
          object: 'list',
          data: resource === 'payouts' ? [{ id: 'po_e2e1', amount: 9_680, status: 'paid' }] : [],
          has_more: false,
        }),
        resource
      ),
    })),
  ];
}
