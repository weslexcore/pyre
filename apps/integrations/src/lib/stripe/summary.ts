// Money through Stripe over a range of days, added up from balance
// transactions: the ledger Stripe itself reports from, one row for every
// charge, refund, dispute, fee and payout, whichever system created it.
//
// Rows are grouped by Stripe's reporting_category, the field Stripe says to
// use for accounting. Everything is summed in whole cents and turned into
// dollars only at the end. Two things always hold, and summary.test.ts checks
// them for any set of rows:
//   net = charges + refunds + disputes + fees
//   balanceChange = net + other + payouts = the sum of every row's own net
// so nothing is lost: a category this file does not know lands in `other`,
// listed by name.
//
// Server-only (fetchBalanceTransactions); the arithmetic is pure.

import { addDays, easternDate, easternToUtc, weekStartOf } from '@pyre/schedule-core';
import { type StripeList, stripeGet } from './client';

export type SummaryGroup = 'day' | 'week' | 'month';

export interface BalanceTransaction {
  id: string;
  /** Whole cents, negative when money leaves. */
  amount: number;
  /** Whole cents, positive when charged. */
  fee: number;
  /** amount - fee. */
  net: number;
  currency: string;
  /** Unix seconds. */
  created: number;
  reporting_category: string;
  fee_details?: Array<{ type: string; amount: number }>;
}

const REFUND_CATEGORIES = new Set([
  'refund',
  'refund_failure',
  'partial_capture_reversal',
  'charge_failure',
]);
const DISPUTE_CATEGORIES = new Set(['dispute', 'dispute_reversal']);
/** Fees billed as rows of their own rather than taken out of a charge. */
const FEE_CATEGORIES = new Set(['fee', 'network_cost']);
const PAYOUT_CATEGORIES = new Set(['payout', 'payout_reversal']);

interface Counted {
  count: number;
  amount: number;
}

interface Tally {
  charges: Counted;
  refunds: Counted;
  disputes: Counted;
  /** Negative: what was taken. */
  fees: number;
  other: number;
  payouts: number;
  feesByType: Map<string, number>;
  byCategory: Map<string, Counted>;
}

function emptyTally(): Tally {
  return {
    charges: { count: 0, amount: 0 },
    refunds: { count: 0, amount: 0 },
    disputes: { count: 0, amount: 0 },
    fees: 0,
    other: 0,
    payouts: 0,
    feesByType: new Map(),
    byCategory: new Map(),
  };
}

function count(into: Counted, amount: number): void {
  into.count += 1;
  into.amount += amount;
}

function addFee(tally: Tally, type: string, amount: number): void {
  if (amount === 0) return;
  tally.fees += amount;
  tally.feesByType.set(type, (tally.feesByType.get(type) ?? 0) + amount);
}

function add(tally: Tally, row: BalanceTransaction): void {
  const category = row.reporting_category;
  const seen = tally.byCategory.get(category) ?? { count: 0, amount: 0 };
  count(seen, row.amount);
  tally.byCategory.set(category, seen);

  if (category === 'charge') count(tally.charges, row.amount);
  else if (REFUND_CATEGORIES.has(category)) count(tally.refunds, row.amount);
  else if (DISPUTE_CATEGORIES.has(category)) count(tally.disputes, row.amount);
  else if (FEE_CATEGORIES.has(category)) addFee(tally, 'billed_separately', row.amount);
  else if (PAYOUT_CATEGORIES.has(category)) tally.payouts += row.amount;
  else tally.other += row.amount;

  // The row's own fee, split the way Stripe splits it. Should the split not
  // add up to the fee, the fee is what was taken.
  let unexplained = row.fee;
  for (const detail of row.fee_details ?? []) {
    addFee(tally, detail.type, -detail.amount);
    unexplained -= detail.amount;
  }
  addFee(tally, 'unspecified', -unexplained);
}

/** Smallest units to whole ones: cents to dollars, and yen left alone. */
function toMajor(amount: number, currency: string): number {
  const digits =
    new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency.toUpperCase(),
    }).resolvedOptions().maximumFractionDigits ?? 2;
  // `|| 0` turns -0 into 0.
  return amount / 10 ** digits || 0;
}

function render(tally: Tally, currency: string) {
  const money = (amount: number) => toMajor(amount, currency);
  const counted = (value: Counted) => ({ count: value.count, amount: money(value.amount) });
  const net = tally.charges.amount + tally.refunds.amount + tally.disputes.amount + tally.fees;
  return {
    charges: counted(tally.charges),
    refunds: counted(tally.refunds),
    disputes: counted(tally.disputes),
    fees: money(tally.fees),
    net: money(net),
    other: money(tally.other),
    payouts: money(tally.payouts),
    balanceChange: money(net + tally.other + tally.payouts),
  };
}

export type SummaryFigures = ReturnType<typeof render>;

export interface StripeSummary {
  totals: Array<
    { currency: string } & SummaryFigures & {
        feesByType: Record<string, number>;
        byCategory: Record<string, { count: number; amount: number }>;
      }
  >;
  periods: Array<{ period: string; currency: string } & SummaryFigures>;
}

/** The period an Eastern day falls in: itself, its Monday, or its YYYY-MM. */
export function periodOf(day: string, group: SummaryGroup): string {
  if (group === 'month') return day.slice(0, 7);
  return group === 'week' ? weekStartOf(day) : day;
}

/** Add rows up, in total and by period, currencies kept apart. Pure. */
export function summarize(
  rows: readonly BalanceTransaction[],
  group: SummaryGroup | null
): StripeSummary {
  const totals = new Map<string, Tally>();
  const periods = new Map<string, { period: string; currency: string; tally: Tally }>();
  for (const row of rows) {
    const total = totals.get(row.currency) ?? emptyTally();
    add(total, row);
    totals.set(row.currency, total);
    if (!group) continue;
    const period = periodOf(easternDate(new Date(row.created * 1000)), group);
    const key = `${period} ${row.currency}`;
    const entry = periods.get(key) ?? { period, currency: row.currency, tally: emptyTally() };
    add(entry.tally, row);
    periods.set(key, entry);
  }
  return {
    totals: [...totals]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, tally]) => ({
        currency,
        ...render(tally, currency),
        feesByType: Object.fromEntries(
          [...tally.feesByType].map(([type, amount]) => [type, toMajor(amount, currency)])
        ),
        byCategory: Object.fromEntries(
          [...tally.byCategory].map(([category, value]) => [
            category,
            { count: value.count, amount: toMajor(value.amount, currency) },
          ])
        ),
      })),
    periods: [...periods]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, { period, currency, tally }]) => ({ period, currency, ...render(tally, currency) })),
  };
}

/** Eastern days, both included, as Stripe's `created` bounds. */
export function createdBounds(from: string | null, to: string | null): Array<[string, string]> {
  const seconds = (day: string) => String(Date.parse(easternToUtc(day, '00:00')) / 1000);
  const bounds: Array<[string, string]> = [];
  if (from) bounds.push(['created[gte]', seconds(from)]);
  if (to) bounds.push(['created[lt]', seconds(addDays(to, 1))]);
  return bounds;
}

const SLICE_DAYS = 7;
const CONCURRENT_SLICES = 6;

/** The range cut into runs of up to a week, in order. */
function slices(from: string, to: string): Array<{ from: string; to: string }> {
  const out: Array<{ from: string; to: string }> = [];
  for (let start = from; start <= to; start = addDays(start, SLICE_DAYS)) {
    const end = addDays(start, SLICE_DAYS - 1);
    out.push({ from: start, to: end < to ? end : to });
  }
  return out;
}

/** Every balance transaction of one slice, or null when time runs out part way. */
async function fetchSlice(
  slice: { from: string; to: string },
  deadline: number
): Promise<BalanceTransaction[] | null> {
  const rows: BalanceTransaction[] = [];
  let after: string | null = null;
  while (true) {
    if (Date.now() >= deadline) return null;
    const params: Array<[string, string]> = [
      ['limit', '100'],
      ...createdBounds(slice.from, slice.to),
    ];
    if (after) params.push(['starting_after', after]);
    const page: StripeList<BalanceTransaction> = await stripeGet(
      '/v1/balance_transactions',
      params
    );
    rows.push(...page.data);
    if (!page.has_more || page.data.length === 0) return rows;
    after = page.data[page.data.length - 1].id;
  }
}

/**
 * Every balance transaction from `from` to `to` (Eastern days), a few weeks
 * at a time. When the budget runs out, what comes back is whole days from
 * the start, and `coveredThrough` says how far they reach (null: not even
 * the first slice), so a caller never mistakes part of a range for all of it.
 */
export async function fetchBalanceTransactions(
  from: string,
  to: string,
  budgetMs: number
): Promise<{ rows: BalanceTransaction[]; coveredThrough: string | null }> {
  const deadline = Date.now() + budgetMs;
  const parts = slices(from, to);
  const fetched: Array<BalanceTransaction[] | null> = parts.map(() => null);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENT_SLICES, parts.length) }, async () => {
      while (next < parts.length) {
        const index = next;
        next += 1;
        try {
          fetched[index] = await fetchSlice(parts[index], deadline);
        } catch (error) {
          // The read has failed: stop the others taking further slices.
          next = parts.length;
          throw error;
        }
        if (fetched[index] === null) return;
      }
    })
  );
  const missing = fetched.indexOf(null);
  const whole = missing === -1 ? fetched : fetched.slice(0, missing);
  return {
    rows: whole.flatMap((rows) => rows ?? []),
    coveredThrough: whole.length > 0 ? parts[whole.length - 1].to : null,
  };
}
