// Pyre Agent's read of Stripe, for financial reporting: what was charged,
// refunded and disputed, what it cost in fees, and what reached the bank.
// Momence takes payments through Stripe today and our own booking system will
// use it directly, so the history here carries over from one to the other;
// nothing in this file knows about Momence.
//
// pyre-agents holds no Stripe key (apps/agents/AGENTS.md): its query_stripe
// tool asks, and this read makes the call. Two kinds:
//   - summary { from, to, groupBy }: totals and per day, week or month, added
//     up here in whole cents (lib/stripe/summary). A model cannot be trusted
//     to add thousands of rows, so any total should come from this.
//   - path: GET on one of STRIPE_ENDPOINTS, for looking at single payments,
//     payouts, disputes, subscriptions and so on.
//
// What keeps it a read: lib/stripe/client can only GET, only the paths below
// are allowed, and the key should be a restricted read-only one. Admins only.
// Contact details, card and bank numbers, dispute evidence, links to receipts
// and invoices (they open without a login) and secrets are withheld.
//
// The agent's reference (apps/agents agent/lib/knowledge/stripe.ts) lists the
// same paths; stripe.test.ts here and tests/stripe.test.ts there pin both.
// Server-only.

import { addDays } from '@pyre/schedule-core';
import {
  isStripeTestMode,
  StripeApiError,
  type StripeList,
  StripeNotConfiguredError,
  stripeGet,
} from '@/lib/stripe/client';
import {
  createdBounds,
  fetchBalanceTransactions,
  type SummaryGroup,
  summarize,
} from '@/lib/stripe/summary';
import { fitResult, parseFields, project, withhold } from './api-result';
import type { AgentRead, ReadError } from './types';

/** Everything the agent may GET. `{id}` stands for a Stripe id (ch_..., po_...). */
export const STRIPE_ENDPOINTS: readonly string[] = [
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
];

export const DEFAULT_LIMIT = 25;
export const MAX_LIMIT = 100;
export const MAX_PAGES = 10;
export const MAX_SUMMARY_DAYS = 400;
export const MAX_DAILY_DAYS = 100;
/** Under the function's 60s maxDuration, with room for the last requests to finish. */
const SUMMARY_BUDGET_MS = 30_000;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9]+_[A-Za-z0-9_]{3,90}$/;
/** status, or created[gte]. */
const PARAM_RE = /^[a-z][a-z0-9_]{0,40}(\[[a-z0-9_]{1,40}\])?$/;
const EXPAND_RE = /^[a-z_]+(\.[a-z_]+){0,3}$/;

/** What Stripe sends beyond contact details and secrets (./api-result) that stays here. */
const STRIPE_WITHHELD =
  /url|pdf|last4|fingerprint|^evidence$|_ip$|account_number|routing|sort_code|^bic$|^iin$|exp_(month|year)|receipt_number|tax_ids$/i;

/** A real calendar day, not just the shape of one. */
function isDay(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    DATE_RE.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    addDays(value, 0) === value
  );
}

export interface StripeQuery {
  path: string;
  list: boolean;
  params: Array<[string, string]>;
  pages: number;
  fields: string[] | null;
}

export function matchEndpoint(path: string): string | null {
  if (STRIPE_ENDPOINTS.includes(path)) return path;
  const cut = path.lastIndexOf('/');
  const pattern = `${path.slice(0, cut)}/{id}`;
  return ID_RE.test(path.slice(cut + 1)) && STRIPE_ENDPOINTS.includes(pattern) ? pattern : null;
}

/** Validate what the model sent. Pure, so the test pins it. */
export function parseStripeInput(input: Record<string, unknown>): StripeQuery | ReadError {
  if (typeof input.path !== 'string') {
    return { error: `Give a summary or a path. Paths: ${STRIPE_ENDPOINTS.join(', ')}.` };
  }
  const path = input.path.trim().replace(/\/+$/, '');
  const endpoint = matchEndpoint(path);
  if (!endpoint) {
    return {
      error: `${path.slice(0, 120)} is not something Pyre Agent may read. Paths: ${STRIPE_ENDPOINTS.join(', ')}. Filters go in query.`,
    };
  }
  const list = !endpoint.endsWith('{id}') && endpoint !== '/v1/balance';

  const query = input.query ?? {};
  if (typeof query !== 'object' || Array.isArray(query)) {
    return { error: 'query is an object of parameter names to values.' };
  }
  const params: Array<[string, string]> = [];
  let limit = DEFAULT_LIMIT;
  for (const [name, value] of Object.entries(query as Record<string, unknown>)) {
    if (!PARAM_RE.test(name)) return { error: `${name} is not a query parameter name.` };
    if (!['string', 'number', 'boolean'].includes(typeof value) || String(value).length > 200) {
      return { error: `Query parameter ${name} needs a short text, number or true/false.` };
    }
    if (name === 'limit') limit = Number(value);
    else params.push([name, String(value)]);
  }

  let pages = 1;
  if (list) {
    if (!Number.isInteger(limit) || limit < 1) return { error: 'limit is a whole number from 1.' };
    params.push(['limit', String(Math.min(limit, MAX_LIMIT))]);
    pages = input.pages === undefined ? 1 : Number(input.pages);
    if (!Number.isInteger(pages) || pages < 1 || pages > MAX_PAGES) {
      return { error: `pages is 1 to ${MAX_PAGES}.` };
    }
  }

  const from = input.from ?? null;
  const to = input.to ?? null;
  if (from !== null || to !== null) {
    if (!list) return { error: 'from and to apply to lists only.' };
    if ((from !== null && !isDay(from)) || (to !== null && !isDay(to))) {
      return { error: 'from and to are days, YYYY-MM-DD.' };
    }
    if (from !== null && to !== null && from > to) return { error: 'from is after to.' };
    if (params.some(([name]) => name.startsWith('created'))) {
      return { error: 'Give from/to or created in query, not both.' };
    }
    params.push(...createdBounds(from, to));
  }

  if (input.expand !== undefined) {
    const expand = input.expand;
    if (
      !Array.isArray(expand) ||
      expand.length > 4 ||
      !expand.every((item) => typeof item === 'string' && EXPAND_RE.test(item))
    ) {
      return { error: 'expand is up to 4 field paths, e.g. ["data.source"].' };
    }
    for (const item of expand) params.push(['expand[]', item]);
  }

  const fields = parseFields(input.fields);
  if (fields && 'error' in fields) return fields;
  return { path, list, params, pages, fields };
}

export interface SummaryInput {
  from: string;
  to: string;
  groupBy: SummaryGroup | null;
}

export function parseSummaryInput(value: unknown): SummaryInput | ReadError {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'summary is { from, to, groupBy? }.' };
  }
  const { from, to, groupBy } = value as Record<string, unknown>;
  if (!isDay(from) || !isDay(to)) return { error: 'summary needs from and to, YYYY-MM-DD.' };
  if (from > to) return { error: 'summary.from is after summary.to.' };
  if (groupBy !== undefined && groupBy !== 'day' && groupBy !== 'week' && groupBy !== 'month') {
    return { error: 'groupBy is day, week or month.' };
  }
  if (addDays(from, MAX_SUMMARY_DAYS) <= to) {
    return {
      error: `A summary covers at most ${MAX_SUMMARY_DAYS} days; ask for one year at a time.`,
    };
  }
  if (groupBy === 'day' && addDays(from, MAX_DAILY_DAYS) <= to) {
    return { error: `By day covers at most ${MAX_DAILY_DAYS} days; group by week or month.` };
  }
  return { from, to, groupBy: groupBy ?? null };
}

/** Without nulls and empty objects, which are most of a Stripe object. */
export function compact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compact);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const kept = compact(item);
    if (kept === null || (typeof kept === 'object' && Object.keys(kept as object).length === 0)) {
      continue;
    }
    out[key] = kept;
  }
  return out;
}

function clean(value: unknown, fields: string[] | null): unknown {
  return project(compact(withhold(value, STRIPE_WITHHELD)), fields);
}

const CENTS = 'Amounts are in cents (1234 is $12.34); times are Unix seconds, UTC.';

async function readPath(q: StripeQuery): Promise<Record<string, unknown>> {
  if (!q.list) {
    return fitResult({
      path: q.path,
      units: CENTS,
      data: clean(await stripeGet(q.path, q.params), q.fields),
    });
  }
  const items: Array<{ id: string }> = [];
  let more = true;
  let params = q.params;
  for (let page = 0; more && page < q.pages; page += 1) {
    const answer: StripeList<{ id: string }> = await stripeGet(q.path, params);
    items.push(...answer.data);
    more = answer.has_more && answer.data.length > 0;
    params = [
      ...q.params.filter(([name]) => name !== 'starting_after'),
      ['starting_after', items[items.length - 1]?.id ?? ''],
    ];
  }
  const fitted = fitResult({
    path: q.path,
    units: CENTS,
    hasMore: more,
    items: clean(items, q.fields),
  });
  // Continue after the last item that came back, not the last one read: a
  // cut result would otherwise skip what was cut.
  const kept = (fitted.items as unknown[]).length;
  if (kept > 0 && (more || kept < items.length)) {
    fitted.hasMore = true;
    fitted.nextCursor = items[kept - 1].id;
  }
  return fitted;
}

async function readSummary(input: SummaryInput): Promise<Record<string, unknown> | ReadError> {
  const { rows, coveredThrough } = await fetchBalanceTransactions(
    input.from,
    input.to,
    SUMMARY_BUDGET_MS
  );
  if (!coveredThrough) {
    return { error: 'Stripe took too long. Ask for a shorter range.', status: 504 };
  }
  const { totals, periods } = summarize(rows, input.groupBy);
  return {
    from: input.from,
    to: coveredThrough,
    ...(coveredThrough < input.to
      ? {
          incomplete: `Stripe took too long to read the whole range. These figures stop at ${coveredThrough}: ask again from ${addDays(coveredThrough, 1)} for the rest, and add the two.`,
        }
      : {}),
    timeZone: 'America/New_York',
    units: 'Dollars (major units of each currency). Money out is negative.',
    transactions: rows.length,
    totals,
    ...(input.groupBy ? { groupBy: input.groupBy, periods } : {}),
  };
}

function stripeError(error: unknown): ReadError {
  if (error instanceof StripeNotConfiguredError) {
    return {
      error:
        'Stripe is not connected. An admin adds its key under API keys in Pyre Agent settings: /admin/ask/settings#api-keys',
      status: 503,
    };
  }
  if (error instanceof StripeApiError) {
    const hint =
      error.status === 401 || error.status === 403
        ? ' The Stripe key may not read this. An admin can add the permission to it in Stripe, or replace the key: /admin/ask/settings#api-keys'
        : error.status === 429
          ? ' Stripe is rate limiting; wait before asking again.'
          : '';
    return {
      error: `Stripe answered ${error.status}: ${withhold(error.message)}.${hint}`,
      status: 502,
    };
  }
  throw error;
}

export const stripeRead: AgentRead = {
  canRead: (access) => access.isAdmin,
  noAccess:
    'Querying Stripe is for admins only: it returns every payment, payout and customer. Revenue and costs are in the business numbers, for people who have been given those.',
  async read(_db, _reader, input) {
    try {
      let result: Record<string, unknown> | ReadError;
      if (input.summary !== undefined) {
        if (input.path !== undefined) return { error: 'Give either summary or path, not both.' };
        const summary = parseSummaryInput(input.summary);
        if ('error' in summary) return summary;
        result = await readSummary(summary);
      } else {
        const query = parseStripeInput(input);
        if ('error' in query) return query;
        result = await readPath(query);
      }
      if ('error' in result) return result;
      return (await isStripeTestMode())
        ? { ...result, testMode: "This is Stripe's test data, not real money. Say so." }
        : result;
    } catch (error) {
      return stripeError(error);
    }
  },
};
