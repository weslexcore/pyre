// The API keys Pyre Agent's reads use, set by an admin on
// /admin/ask/settings (/api/admin/agent-api-keys) rather than in an
// environment variable. A key saved there wins; without one, the environment
// variable it used to live in still works.
//
// The key itself is in Supabase Vault, reached only through three
// service-role functions (migration pyre_agent_api_keys). It goes one way:
// getApiKey is for the client that makes the call, and nothing that answers a
// browser or pyre-agents may return it. They get ApiKeyView: a hint.
//
// Adding a key: an entry in API_KEYS, its env variable in ENV_READERS, a
// check in the route (API_KEY_CHECKS), and getApiKey where it is used.
// Server-only.

import { cachedQuery } from '@/lib/cached-query';
import { getDb } from '@/lib/db';

export const API_KEYS = {
  stripe: {
    label: 'Stripe',
    description:
      'Lets Pyre Agent report on card payments, refunds, disputes, fees and payouts, for admins. It can only read.',
    help: 'In Stripe, open Developers → API keys and create a restricted key. Give it Read on Balance, Balance transactions, Charges and refunds, PaymentIntents, Disputes, Payouts, Customers, Invoices, Subscriptions, Products and Prices, and None on the rest.',
    link: { label: 'Stripe API keys', href: 'https://dashboard.stripe.com/apikeys' },
    placeholder: 'rk_live_…',
  },
} as const;

export type ApiKeyName = keyof typeof API_KEYS;
export const API_KEY_NAMES = Object.keys(API_KEYS) as ApiKeyName[];

export function isApiKeyName(value: unknown): value is ApiKeyName {
  return typeof value === 'string' && (API_KEY_NAMES as string[]).includes(value);
}

/** Read by name, so the bundler can see each one (as lib/settings/store does). */
const ENV_READERS: Record<ApiKeyName, () => string | undefined> = {
  stripe: () => import.meta.env.STRIPE_REPORTING_KEY,
};

const envKey = (name: ApiKeyName): string | null => ENV_READERS[name]()?.trim() || null;

/** What the settings page may know about a key. */
export interface ApiKeyView {
  name: ApiKeyName;
  label: string;
  description: string;
  help: string;
  link: { label: string; href: string };
  placeholder: string;
  /** saved: set on the page. env: from the environment variable. none: not set. */
  source: 'saved' | 'env' | 'none';
  /** Enough to recognize it, e.g. rk_live_…x7Qa. */
  hint: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

/** The kind of key and its last four characters. */
export function maskKey(key: string): string {
  const kind = /^[a-z]{2,4}_(live|test)_/.exec(key)?.[0] ?? '';
  return `${kind}…${key.slice(-4)}`;
}

/** Saved keys, briefly, so a summary's many calls are not each a database read. */
const cache = new Map(
  API_KEY_NAMES.map((name) => [
    name,
    cachedQuery<{ value: string | null }>(async () => {
      const db = getDb();
      if (!db) return { value: null };
      const { data, error } = await db.rpc('read_pyre_agent_api_key', { p_name: name });
      if (error) {
        console.error(`[api-keys] reading ${name} failed:`, error.message);
        return null;
      }
      return { value: typeof data === 'string' && data ? data : null };
    }),
  ])
);

/**
 * The key to call with, or null when none is set. Throws when it cannot be
 * told: falling back to the environment then could quietly read another
 * account's data than the one an admin chose.
 */
export async function getApiKey(name: ApiKeyName): Promise<string | null> {
  const saved = await cache.get(name)?.get();
  if (!saved) throw new Error('The saved API keys could not be read');
  return saved.value ?? envKey(name);
}

interface KeyRow {
  name: string;
  hint: string;
  updated_by: string;
  updated_at: string;
}

type Db = NonNullable<ReturnType<typeof getDb>>;

/** Every key, set or not, for the settings page. Never the keys themselves. */
export async function listApiKeys(db: Db): Promise<ApiKeyView[]> {
  const { data, error } = await db
    .from('pyre_agent_api_keys')
    .select('name, hint, updated_by, updated_at');
  if (error) throw new Error(error.message);
  const rows = new Map(((data ?? []) as KeyRow[]).map((row) => [row.name, row]));
  return API_KEY_NAMES.map((name) => {
    const row = rows.get(name);
    const env = envKey(name);
    return {
      name,
      ...API_KEYS[name],
      source: row ? 'saved' : env ? 'env' : 'none',
      hint: row?.hint ?? (env ? maskKey(env) : null),
      updatedBy: row?.updated_by ?? null,
      updatedAt: row?.updated_at ?? null,
    };
  });
}

/** Save a key the route has already checked works. */
export async function saveApiKey(
  db: Db,
  name: ApiKeyName,
  value: string,
  updatedBy: string
): Promise<{ error: string | null }> {
  const { error } = await db.rpc('save_pyre_agent_api_key', {
    p_name: name,
    p_value: value,
    p_hint: maskKey(value),
    p_updated_by: updatedBy,
  });
  cache.get(name)?.invalidate();
  return { error: error?.message ?? null };
}

export async function deleteApiKey(db: Db, name: ApiKeyName): Promise<{ error: string | null }> {
  const { error } = await db.rpc('delete_pyre_agent_api_key', { p_name: name });
  cache.get(name)?.invalidate();
  return { error: error?.message ?? null };
}
