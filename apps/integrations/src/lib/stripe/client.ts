// A read-only Stripe client: GET and nothing else, so no code built on it can
// charge, refund, pay out or edit anything. Stripe is where the card money
// actually moves, whichever booking system sent it there.
//
// The key is set by an admin in Pyre Agent's settings (lib/pyre-agent/api-keys;
// STRIPE_REPORTING_KEY is the fallback). It is a restricted key (rk_live_...)
// with Read on the resources in lib/pyre-agent/reads/stripe.ts and None on the
// rest, so the key itself cannot write either. When our own booking system
// starts taking payments, it gets its own key: this one stays read-only.
//
// Server-only.

import { createHash } from 'node:crypto';
import { getApiKey } from '@/lib/pyre-agent/api-keys';

/** The e2e suite points this at its mock (e2e/env.ts). */
const stripeApi = () => import.meta.env.STRIPE_API_BASE || 'https://api.stripe.com';

/**
 * Pinned per request, so response shapes match what the agent's reference
 * describes (apps/agents agent/lib/knowledge/stripe.ts) whatever version the
 * account defaults to. Moving it means checking that reference too.
 */
const STRIPE_VERSION = '2026-12-16.endive';

const REQUEST_TIMEOUT_MS = 10_000;
const RATE_LIMIT_RETRIES = 2;
const RATE_LIMIT_MAX_WAIT_MS = 3_000;

/** No Stripe key is set, in Pyre Agent's settings or the environment. */
export class StripeNotConfiguredError extends Error {
  constructor() {
    super('No Stripe key is set');
    this.name = 'StripeNotConfiguredError';
  }
}

/** Non-2xx from Stripe, with its own explanation (never the key). */
export class StripeApiError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'StripeApiError';
  }
}

/** A list endpoint's envelope. Pages follow on with starting_after = the last id. */
export interface StripeList<T> {
  data: T[];
  has_more: boolean;
}

async function reportingKey(): Promise<string> {
  const key = await getApiKey('stripe');
  if (!key) throw new StripeNotConfiguredError();
  return key;
}

/** Whether the key reads Stripe's test data rather than real money. */
export async function isStripeTestMode(): Promise<boolean> {
  return /^[a-z]+_test_/.test(await reportingKey());
}

/** Tells one key's answers from another's in a cache, without holding the key. */
export async function stripeKeyId(): Promise<string> {
  return createHash('sha256')
    .update(await reportingKey())
    .digest('hex')
    .slice(0, 16);
}

async function errorMessage(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    error?: { message?: unknown };
  } | null;
  const message = body?.error?.message;
  // Stripe quotes the key (redacted) in permission errors; drop even that.
  return typeof message === 'string'
    ? message.replace(/\b[rsp]k_(live|test)_\S+/g, '[key]').slice(0, 500)
    : `HTTP ${response.status}`;
}

/**
 * GET one Stripe path. `params` are pairs, since Stripe repeats keys (expand[]).
 * `candidate` is a key not saved yet, being checked (./check-key).
 */
export async function stripeGet<T>(
  path: string,
  params: ReadonlyArray<readonly [string, string]> = [],
  candidate?: string
): Promise<T> {
  const key = candidate ?? (await reportingKey());
  const query = new URLSearchParams(params.map(([name, value]) => [name, value]));
  const url = `${stripeApi()}${path}${params.length > 0 ? `?${query}` : ''}`;

  const send = () =>
    fetch(url, {
      headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': STRIPE_VERSION },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }).catch((error: unknown) => {
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new StripeApiError(`No answer within ${REQUEST_TIMEOUT_MS / 1000}s`, 504);
      }
      throw error;
    });

  let response = await send();
  for (let attempt = 0; response.status === 429 && attempt < RATE_LIMIT_RETRIES; attempt += 1) {
    const retryAfter = Number(response.headers.get('retry-after'));
    const waitMs = retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** attempt;
    await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, RATE_LIMIT_MAX_WAIT_MS)));
    response = await send();
  }
  if (!response.ok) throw new StripeApiError(await errorMessage(response), response.status);
  return (await response.json()) as T;
}
