// The API keys Pyre Agent's reads use, for admins, on /admin/ask/settings
// (lib/pyre-agent/api-keys). A key goes in and never comes out: every answer
// here is what is set, by whom, and a hint, and nothing logs a value.
//
//   GET                  → { keys: ApiKeyView[], people }
//   PUT { name, value }  → { keys, people, warning }: saved once the service
//                          it is for accepts it; warning says what it may not
//                          read
//   DELETE ?name=…       → { keys, people }: back to the environment
//                          variable, or to not set

import type { APIRoute } from 'astro';
import { canViewPage } from '@/components/admin/adminTools';
import { requireAccess } from '@/lib/auth/admin';
import {
  beginDelete,
  beginMutation,
  beginRead,
  type Db,
  type GateFn,
  json,
  storeError,
} from '@/lib/http/route';
import {
  type ApiKeyName,
  deleteApiKey,
  isApiKeyName,
  listApiKeys,
  saveApiKey,
} from '@/lib/pyre-agent/api-keys';
import { PYRE_AGENT_HREF } from '@/lib/pyre-agent/types';
import { getPeopleNames } from '@/lib/sops/people';
import { checkStripeKey, type KeyCheck } from '@/lib/stripe/check-key';

export const prerender = false;

const API_KEY_CHECKS: Record<ApiKeyName, (value: string) => Promise<KeyCheck>> = {
  stripe: checkStripeKey,
};

/** Admins who hold the Pyre Agent page the section is on. */
const gate: GateFn = (cookies) =>
  requireAccess(cookies, (access) => access.isAdmin && canViewPage(access, PYRE_AGENT_HREF));

async function answer(db: Db, extra: Record<string, unknown> = {}): Promise<Response> {
  try {
    const keys = await listApiKeys(db);
    const people = await getPeopleNames(
      keys.map((key) => key.updatedBy).filter((email): email is string => email !== null)
    );
    return json({ keys, people, ...extra });
  } catch (error) {
    return storeError('api-keys', error);
  }
}

export const GET: APIRoute = async ({ cookies }) => {
  const ready = await beginRead(cookies, gate);
  if (ready instanceof Response) return ready;
  return answer(ready.db);
};

export const PUT: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, gate);
  if (ready instanceof Response) return ready;
  const { db, email, body } = ready;
  if (!isApiKeyName(body.name)) return json({ error: 'Unknown key' }, 400);
  const value = typeof body.value === 'string' ? body.value.trim() : '';
  if (!value) return json({ error: 'Paste a key first' }, 400);

  const check = await API_KEY_CHECKS[body.name](value);
  if (!check.ok) return json({ error: check.error }, 422);
  const { error } = await saveApiKey(db, body.name, value, email);
  if (error) {
    console.error(`[api-keys] saving ${body.name} failed:`, error);
    return json({ error: 'The key could not be saved' }, 500);
  }
  console.info(`[api-keys] ${email} set ${body.name}`);
  return answer(db, { warning: check.warning });
};

export const DELETE: APIRoute = async ({ cookies, request, url }) => {
  const ready = await beginDelete(cookies, request, gate);
  if (ready instanceof Response) return ready;
  const { db, email } = ready;
  const name = url.searchParams.get('name');
  if (!isApiKeyName(name)) return json({ error: 'Unknown key' }, 400);
  const { error } = await deleteApiKey(db, name);
  if (error) {
    console.error(`[api-keys] removing ${name} failed:`, error);
    return json({ error: 'The key could not be removed' }, 500);
  }
  console.info(`[api-keys] ${email} removed ${name}`);
  return answer(db);
};
