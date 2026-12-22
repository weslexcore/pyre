// Pyre Agent's read of Stripe, for admins: what was charged, refunded and
// disputed, what it cost in fees, and what was paid out to the bank.
//
// This app holds no Stripe key (AGENTS.md). The tool asks for a summary or
// names a path, and the integrations app's `stripe` read
// (lib/pyre-agent/reads/stripe.ts there) checks the person is an admin,
// allows GET on the paths below alone, makes the call with a restricted key,
// withholds contact details, card and bank numbers, and caps what comes back.
//
// Totals come from `summary`, added up there: a model must not add rows.
//
// STRIPE_ENDPOINTS must match STRIPE_ENDPOINTS there; tests/stripe.test.ts
// here and stripe.test.ts there pin both. The field names below are those of
// the API version pinned in lib/stripe/client.ts there.

import { z } from 'zod';
import type { KnowledgeScope } from '../role';
import { readArea } from './area-reads';

export const STRIPE_ENDPOINTS: ReadonlyArray<{ path: string; doc: string }> = [
  {
    path: '/v1/balance',
    doc: 'What is in the Stripe balance right now: available (can be paid out) and pending, each [{ amount, currency }].',
  },
  {
    path: '/v1/balance_transactions',
    doc: 'The ledger: one row per charge, refund, dispute, fee and payout. Query: type (charge | payment | refund | payout | adjustment | stripe_fee …), payout (po_…: only what one automatic payout was made of), source, currency. Items: id, amount, fee, net (amount - fee), fee_details [{ type, amount }], reporting_category, description, created, available_on, source (id of the charge, refund or payout; expand data.source for the thing itself).',
  },
  { path: '/v1/balance_transactions/{id}', doc: 'One ledger row (txn_…).' },
  {
    path: '/v1/charges',
    doc: 'Card and bank payments, tries that failed included. Query: customer, payment_intent. Items: id, amount, amount_refunded, status (succeeded | pending | failed), paid, refunded, disputed, description, customer, billing_details.name, payment_method_details (type; card.brand, card.wallet), failure_code, failure_message, outcome, application_fee_amount, metadata, created. Count status succeeded only for money taken.',
  },
  { path: '/v1/charges/{id}', doc: 'One charge (ch_… or py_…).' },
  {
    path: '/v1/payment_intents',
    doc: 'Attempts to collect a payment, one per checkout however many tries it took. Query: customer. Items: id, amount, amount_received, status (succeeded | requires_payment_method | canceled …), description, customer, latest_charge, metadata, created.',
  },
  { path: '/v1/payment_intents/{id}', doc: 'One payment intent (pi_…).' },
  {
    path: '/v1/refunds',
    doc: 'Refunds. Query: charge, payment_intent. Items: id, amount, status, reason, charge, created.',
  },
  { path: '/v1/refunds/{id}', doc: 'One refund (re_…).' },
  {
    path: '/v1/disputes',
    doc: 'Chargebacks. Query: charge. Items: id, amount, reason, status (needs_response | under_review | won | lost | warning_…), evidence_details.due_by (when a reply is due), charge, created.',
  },
  { path: '/v1/disputes/{id}', doc: 'One dispute (du_… or dp_…).' },
  {
    path: '/v1/payouts',
    doc: 'Transfers from Stripe to the bank account. Query: status (paid | pending | in_transit | canceled | failed), arrival_date[gte] and arrival_date[lt] (Unix seconds). Items: id, amount, status, arrival_date (when it reaches the bank), automatic, created. from/to go by created; use arrival_date to match a bank statement.',
  },
  { path: '/v1/payouts/{id}', doc: 'One payout (po_…).' },
  {
    path: '/v1/customers',
    doc: 'Customers as Stripe has them. Items: id, name, balance, delinquent, metadata, created. For who a guest is, use Momence.',
  },
  { path: '/v1/customers/{id}', doc: 'One customer (cus_…).' },
  {
    path: '/v1/invoices',
    doc: 'Stripe Billing invoices, if a booking system bills through it (empty otherwise). Query: customer, subscription, status (draft | open | paid | uncollectible | void). Items: id, number, status, total, amount_paid, amount_remaining, billing_reason, customer, lines.data [{ description, amount, quantity }], created.',
  },
  { path: '/v1/invoices/{id}', doc: 'One invoice (in_…).' },
  {
    path: '/v1/subscriptions',
    doc: 'Stripe Billing subscriptions, if a booking system bills through it (empty otherwise: Momence keeps memberships itself). Query: customer, price, status (active | past_due | canceled | all …; canceled ones are left out unless asked for). Items: id, status, customer, cancel_at_period_end, start_date, canceled_at, items.data [{ price { unit_amount, recurring, product }, quantity, current_period_end }].',
  },
  { path: '/v1/subscriptions/{id}', doc: 'One subscription (sub_…).' },
  { path: '/v1/products', doc: 'What is sold through Stripe. Query: active. Items: id, name, active.' },
  { path: '/v1/products/{id}', doc: 'One product (prod_…).' },
  {
    path: '/v1/prices',
    doc: 'Prices of those products. Query: product, active, type (one_time | recurring). Items: id, product, unit_amount, currency, recurring { interval }, nickname.',
  },
  { path: '/v1/prices/{id}', doc: 'One price (price_…).' },
];

/** Returned by `reference: true` without calling Stripe. */
export const STRIPE_REFERENCE = {
  summary: {
    input: 'summary: { from, to, groupBy? } Eastern days, both included, at most 400 days (100 by day). groupBy: day, week (named by its Monday) or month.',
    figures: {
      charges: 'Card payments taken, tax and tips included, before anything is taken off.',
      refunds: 'Money given back (negative), counted on the day of the refund, not of the sale.',
      disputes: 'Chargebacks taken (negative), less those won back.',
      fees: 'What processing cost (negative). feesByType splits it: stripe_fee is Stripe\'s, application_fee is what the booking platform takes on each payment, tax is tax on the fees, billed_separately is fees Stripe charged on their own.',
      net: 'charges + refunds + disputes + fees: what was kept.',
      other: 'Movements that are neither sales nor payouts (reserves held, adjustments, top-ups); byCategory names them.',
      payouts: 'Sent to the bank (negative).',
      balanceChange: 'net + other + payouts: how much the Stripe balance moved.',
    },
    notes: 'totals has one entry per currency; periods with nothing in them are left out.',
  },
  conventions: [
    'Paths give amounts in cents and times in Unix seconds (UTC). The summary gives dollars.',
    'Lists come newest first. from/to (YYYY-MM-DD, Eastern) filter by when the thing was created. query.limit is 1 to 100 (default 25); pages reads up to 10 pages in one call. When hasMore is true, pass nextCursor as query.starting_after with everything else the same.',
    'Pass fields to keep only what the question needs, dots for nested ones ("billing_details.name"). A field that holds a list comes whole ("items.data"). Empty fields are left out.',
    'expand turns an id into the thing it names: ["data.source"] on a list, ["source"] on one item.',
    'Contact details, card and bank numbers, dispute evidence and links to receipts and invoices never come back.',
    'Nothing here can charge, refund, pay out or change anything.',
  ],
  endpoints: STRIPE_ENDPOINTS,
  recipes: [
    'Taken in a month: summary; charges.amount is gross, net is after refunds, disputes and fees. Trend: groupBy month. Year on year: one summary per year.',
    'Cost of taking cards: fees / charges.amount, with feesByType for whose fee it is.',
    'What a bank deposit was made of: /v1/payouts to find it, then /v1/balance_transactions with payout set to its id (automatic payouts only).',
    'Open disputes: /v1/disputes, statuses needs_response and under_review, with evidence_details.due_by.',
    'Failed payments: /v1/charges with from/to and fields [id, amount, status, failure_message, billing_details.name, created], keeping status failed; a failed try may have been paid on a later one.',
  ],
} as const;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

/** query_stripe's input, shared by the agent's tool and the delegate helpers' copy. */
export const stripeInputSchema = z.object({
  reference: z
    .boolean()
    .optional()
    .describe('true: what each figure means, the paths with their filters and fields, and recipes; calls nothing.'),
  summary: z
    .object({ from: day, to: day, groupBy: z.enum(['day', 'week', 'month']).optional() })
    .optional()
    .describe('Totals over these Eastern days, exactly added up: use it for any amount over a period.'),
  path: z
    .string()
    .max(140)
    .optional()
    .describe('Instead of a summary: a path from the list, ids filled in, e.g. /v1/payouts.'),
  query: z
    .record(z.string().max(60), z.union([z.string().max(200), z.number(), z.boolean()]))
    .optional()
    .describe('Filters for the path, e.g. { status: "paid", limit: 50 }.'),
  from: day.optional().describe('Lists only: first Eastern day.'),
  to: day.optional().describe('Lists only: last Eastern day.'),
  pages: z.number().int().min(1).max(10).optional().describe('Read this many pages in one call (default 1).'),
  fields: z
    .array(z.string().max(80))
    .min(1)
    .max(40)
    .optional()
    .describe('Keep only these fields of each item; dots for nested ones.'),
  expand: z.array(z.string().max(80)).min(1).max(4).optional().describe('Ids to expand, e.g. ["data.source"].'),
});

export type StripeToolInput = z.infer<typeof stripeInputSchema>;

/** The tool's description: when to use it, and the paths. */
export function stripeToolDescription(): string {
  const paths = STRIPE_ENDPOINTS.map((e) => e.path)
    .filter((path) => !path.endsWith('{id}'))
    .join(', ');
  return `Query Stripe, the payment processor (read only, admins only), for financial reporting: money charged, refunded and disputed, fees, net, and payouts to the bank. summary { from, to, groupBy } gives exact totals over a period: use it for every total and trend, and never add up listed rows. For single payments, payouts, disputes, subscriptions: path, one of ${paths} (each but /v1/balance also with /{id}). Paths answer in cents, the summary in dollars. Call with reference: true first when unsure what a figure means or which filters and fields a path has. For what was sold or booked, use query_momence.`;
}

/** One Stripe read as the person, through the integrations app; or the reference, locally. */
export async function queryStripe(
  scope: KnowledgeScope,
  input: StripeToolInput,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const { reference, ...call } = input;
  if (reference) return { ...STRIPE_REFERENCE };
  if (!call.path && !call.summary) {
    return { error: 'Give a summary or a path, or reference: true for the notes.' };
  }
  return readArea(scope, 'stripe', call, signal);
}
