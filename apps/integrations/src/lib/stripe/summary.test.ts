// The arithmetic behind Pyre Agent's Stripe totals: a worked month, the two
// sums that must hold for any rows, Eastern days, and reading a long range in
// slices without losing, repeating or silently dropping anything.

import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const stripeGet = vi.hoisted(() => vi.fn());
vi.mock('./client', () => ({ stripeGet }));

import {
  type BalanceTransaction,
  createdBounds,
  fetchBalanceTransactions,
  periodOf,
  summarize,
} from './summary';

let id = 0;
function row(
  reporting_category: string,
  amount: number,
  fee = 0,
  extra: Partial<BalanceTransaction> = {}
): BalanceTransaction {
  id += 1;
  return {
    id: `txn_${id}`,
    amount,
    fee,
    net: amount - fee,
    currency: 'usd',
    created: Date.parse('2026-11-10T17:00:00Z') / 1000,
    reporting_category,
    ...extra,
  };
}

beforeEach(() => {
  stripeGet.mockReset();
});

describe('summarize', () => {
  it('adds up a month: sales, fees by whose they are, and what went to the bank', () => {
    const { totals } = summarize(
      [
        row('charge', 4000, 246, {
          fee_details: [
            { type: 'stripe_fee', amount: 146 },
            { type: 'application_fee', amount: 100 },
          ],
        }),
        row('charge', 2500, 103, { fee_details: [{ type: 'stripe_fee', amount: 103 }] }),
        row('refund', -2500),
        row('dispute', -1000, 1500, { fee_details: [{ type: 'stripe_fee', amount: 1500 }] }),
        row('fee', -200),
        row('risk_reserved_funds', -300),
        row('payout', -900),
      ],
      null
    );
    expect(totals).toEqual([
      {
        currency: 'usd',
        charges: { count: 2, amount: 65 },
        refunds: { count: 1, amount: -25 },
        disputes: { count: 1, amount: -10 },
        fees: -20.49,
        net: 9.51,
        other: -3,
        payouts: -9,
        balanceChange: -2.49,
        feesByType: { stripe_fee: -17.49, application_fee: -1, billed_separately: -2 },
        byCategory: {
          charge: { count: 2, amount: 65 },
          refund: { count: 1, amount: -25 },
          dispute: { count: 1, amount: -10 },
          fee: { count: 1, amount: -2 },
          risk_reserved_funds: { count: 1, amount: -3 },
          payout: { count: 1, amount: -9 },
        },
      },
    ]);
  });

  it('keeps currencies apart, and does not divide yen by a hundred', () => {
    const { totals } = summarize(
      [row('charge', 1000), row('charge', 1000, 0, { currency: 'jpy' })],
      null
    );
    expect(totals.map((t) => [t.currency, t.charges.amount])).toEqual([
      ['jpy', 1000],
      ['usd', 10],
    ]);
  });

  it('files a late-evening payment under its Eastern day', () => {
    // 03:30 UTC on Dec 1 is 22:30 on Nov 30 at the studio.
    const late = row('charge', 100, 0, { created: Date.parse('2026-12-01T03:30:00Z') / 1000 });
    expect(summarize([late], 'day').periods[0].period).toBe('2026-11-30');
    expect(summarize([late], 'month').periods[0].period).toBe('2026-11');
    expect(periodOf('2026-11-29', 'week')).toBe('2026-11-23');
  });

  const cents = (dollars: number) => Math.round(dollars * 100);
  const anyRow = fc
    .record({
      category: fc.constantFrom(
        'charge',
        'refund',
        'refund_failure',
        'dispute',
        'dispute_reversal',
        'fee',
        'payout',
        'payout_reversal',
        'transfer',
        'something_new'
      ),
      amount: fc.integer({ min: -500_000, max: 500_000 }),
      fee: fc.integer({ min: -2_000, max: 20_000 }),
      details: fc.array(
        fc.record({
          type: fc.constantFrom('stripe_fee', 'application_fee', 'tax'),
          amount: fc.integer({ min: 0, max: 5_000 }),
        }),
        { maxLength: 3 }
      ),
      dayOffset: fc.integer({ min: 0, max: 300 }),
    })
    .map((r) =>
      row(r.category, r.amount, r.fee, {
        fee_details: r.details,
        created: Date.parse('2026-01-01T12:00:00Z') / 1000 + r.dayOffset * 86_400,
      })
    );

  it('accounts for every cent of any rows, and the periods add up to the total', () => {
    fc.assert(
      fc.property(
        fc.array(anyRow, { minLength: 1, maxLength: 60 }),
        fc.constantFrom('day' as const, 'week' as const, 'month' as const),
        (rows, group) => {
          const { totals, periods } = summarize(rows, group);
          const [total] = totals;
          expect(cents(total.balanceChange)).toBe(rows.reduce((sum, r) => sum + r.net, 0));
          expect(cents(total.net)).toBe(
            cents(total.charges.amount) +
              cents(total.refunds.amount) +
              cents(total.disputes.amount) +
              cents(total.fees)
          );
          expect(Object.values(total.feesByType).reduce((sum, f) => sum + cents(f), 0)).toBe(
            cents(total.fees)
          );
          for (const figure of ['fees', 'net', 'other', 'payouts', 'balanceChange'] as const) {
            expect(periods.reduce((sum, p) => sum + cents(p[figure]), 0)).toBe(
              cents(total[figure])
            );
          }
        }
      )
    );
  });
});

describe('createdBounds', () => {
  it('runs from Eastern midnight to the next, summer and winter', () => {
    const iso = (bounds: Array<[string, string]>) =>
      bounds.map(([name, value]) => [name, new Date(Number(value) * 1000).toISOString()]);
    // Nov 1 2026 is the day the clocks go back: 25 hours long.
    expect(iso(createdBounds('2026-11-01', '2026-11-01'))).toEqual([
      ['created[gte]', '2026-11-01T04:00:00.000Z'],
      ['created[lt]', '2026-11-02T05:00:00.000Z'],
    ]);
  });
});

describe('fetchBalanceTransactions', () => {
  /** A Stripe with `ledger` in it, newest first, answering two rows a page. */
  function serve(ledger: BalanceTransaction[]) {
    stripeGet.mockImplementation(async (_path: string, params: Array<[string, string]>) => {
      const query = Object.fromEntries(params);
      const inRange = ledger
        .filter(
          (r) =>
            r.created >= Number(query['created[gte]']) && r.created < Number(query['created[lt]'])
        )
        .sort((a, b) => b.created - a.created);
      const start = query.starting_after
        ? inRange.findIndex((r) => r.id === query.starting_after) + 1
        : 0;
      return { data: inRange.slice(start, start + 2), has_more: start + 2 < inRange.length };
    });
  }

  it('reads every row in the range once, across slices and pages', async () => {
    const at = (iso: string) => ({ created: Date.parse(iso) / 1000 });
    const inside = Array.from({ length: 45 }, (_, i) =>
      row('charge', 100, 0, { created: Date.parse('2026-10-20T04:00:00Z') / 1000 + i * 40_000 })
    );
    const outside = [
      row('charge', 100, 0, at('2026-10-20T03:59:59Z')),
      row('charge', 100, 0, at('2026-11-20T05:00:00Z')),
    ];
    serve([...outside, ...inside]);
    const { rows, coveredThrough } = await fetchBalanceTransactions(
      '2026-10-20',
      '2026-11-19',
      10_000
    );
    expect(coveredThrough).toBe('2026-11-19');
    expect(rows.map((r) => r.id).sort()).toEqual(inside.map((r) => r.id).sort());
  });

  it('says how far it got when time runs out, with whole days only', async () => {
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const early = row('charge', 100, 0, { created: Date.parse('2026-01-02T12:00:00Z') / 1000 });
      serve([early]);
      const answer = stripeGet.getMockImplementation();
      stripeGet.mockImplementation(async (...args) => {
        // Time is up once the first slices have been asked for.
        await Promise.resolve();
        now = 1_000;
        return answer?.(...args);
      });
      const { rows, coveredThrough } = await fetchBalanceTransactions(
        '2026-01-01',
        '2026-06-30',
        500
      );
      expect(rows).toEqual([early]);
      // Six slices of a week each, from Jan 1.
      expect(coveredThrough).toBe('2026-02-11');
    } finally {
      clock.mockRestore();
    }
  });

  it('fails rather than totalling what it managed to read', async () => {
    stripeGet.mockRejectedValue(new Error('down'));
    await expect(fetchBalanceTransactions('2026-01-01', '2026-06-30', 10_000)).rejects.toThrow(
      'down'
    );
  });
});
