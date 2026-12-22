// Whether a Stripe key an admin is about to save will do: the right kind, one
// Stripe accepts, and which of the reads Pyre Agent makes it may not make.
// Server-only.

import { StripeApiError, stripeGet } from './client';

/** Each permission the key needs, by the name Stripe's form gives it, and a read that needs it. */
const PERMISSIONS: ReadonlyArray<readonly [name: string, path: string]> = [
  ['Balance', '/v1/balance'],
  ['Balance transactions', '/v1/balance_transactions'],
  ['Charges and refunds', '/v1/charges'],
  ['PaymentIntents', '/v1/payment_intents'],
  ['Disputes', '/v1/disputes'],
  ['Payouts', '/v1/payouts'],
  ['Customers', '/v1/customers'],
  ['Invoices', '/v1/invoices'],
  ['Subscriptions', '/v1/subscriptions'],
  ['Products', '/v1/products'],
  ['Prices', '/v1/prices'],
];

export type KeyCheck = { ok: true; warning: string | null } | { ok: false; error: string };

/** The wrong kind of key, in words; null when it is a restricted one. */
export function stripeKeyProblem(key: string): string | null {
  if (/^sk_/.test(key)) {
    return 'That is a secret key: it can charge and refund. Create a restricted key (rk_live_…) with Read permissions and use that.';
  }
  if (/^pk_/.test(key)) {
    return 'That is a publishable key, which cannot read payments. Create a restricted key (rk_live_…).';
  }
  if (!/^rk_(live|test)_[A-Za-z0-9_]{8,250}$/.test(key)) {
    return 'That does not look like a Stripe restricted key, which starts with rk_live_. Check it was copied whole.';
  }
  return null;
}

export async function checkStripeKey(key: string): Promise<KeyCheck> {
  const problem = stripeKeyProblem(key);
  if (problem) return { ok: false, error: problem };

  const refused = await Promise.all(
    PERMISSIONS.map(async ([name, path]) => {
      try {
        await stripeGet(path, path === '/v1/balance' ? [] : [['limit', '1']], key);
        return null;
      } catch (error) {
        if (error instanceof StripeApiError && error.status === 403) return name;
        return error instanceof StripeApiError && error.status === 401
          ? ({ invalid: true } as const)
          : ({ invalid: false } as const);
      }
    })
  );
  if (refused.some((item) => typeof item === 'object' && item?.invalid)) {
    return {
      ok: false,
      error: 'Stripe does not accept that key. Check it was copied whole and has not been rolled.',
    };
  }
  if (refused.some((item) => typeof item === 'object' && item !== null)) {
    return { ok: false, error: 'Stripe could not be reached to check the key. Try again.' };
  }
  const missing = refused.filter((item): item is string => typeof item === 'string');
  if (missing.length === PERMISSIONS.length) {
    return { ok: false, error: 'That key may not read anything Pyre Agent needs.' };
  }
  const warnings = [
    missing.length > 0
      ? `This key may not read ${missing.join(', ')}. Add Read on ${missing.length === 1 ? 'it' : 'them'} in Stripe; the key stays the same.`
      : null,
    key.startsWith('rk_test_')
      ? "This is a test key: Pyre Agent will report Stripe's test data, not real money."
      : null,
  ].filter((item): item is string => item !== null);
  return { ok: true, warning: warnings.join(' ') || null };
}
