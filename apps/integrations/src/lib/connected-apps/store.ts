// The records behind connected apps (migration connected_apps): apps that
// registered, the codes and tokens they hold (hashed), each person's
// connections, and the log of every tool call. Rules are in ./oauth.
// Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { isUuid } from '@/lib/http/json';
import {
  ACCESS_TTL_MS,
  CODE_TTL_MS,
  type ConnectRequest,
  hashSecret,
  newSecret,
  REFRESH_GRACE_MS,
  REFRESH_TTL_MS,
  type Registration,
  redirectMatches,
  SCOPE,
  verifierMatches,
} from './oauth';

export interface ConnectedAppClientRow {
  id: string;
  name: string;
  redirect_uris: string[];
}

export interface ConnectedAppRow {
  id: string;
  client_id: string;
  name: string;
  owner_email: string;
  last_used_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  created_at: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** An app nobody connected this long after it registered is cleared out. */
const UNUSED_CLIENT_MS = 7 * DAY_MS;
/** Registering is open to anyone, as MCP needs, so the total per hour is capped. */
const MAX_REGISTRATIONS_PER_HOUR = 200;

const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number): string => new Date(Date.now() + ms).toISOString();

function check<T>(result: { data: T; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message);
  return result.data;
}

/** Save an app's registration; null when too many have registered lately. */
export async function registerClient(
  db: SupabaseClient,
  registration: Registration
): Promise<ConnectedAppClientRow | null> {
  const { count, error } = await db
    .from('connected_app_clients')
    .select('id', { count: 'exact', head: true })
    .gte('created_at', ago(60 * 60 * 1000));
  if (error) throw new Error(error.message);
  if ((count ?? 0) >= MAX_REGISTRATIONS_PER_HOUR) return null;
  const swept = await db
    .from('connected_app_clients')
    .delete()
    .is('connected_at', null)
    .lt('created_at', ago(UNUSED_CLIENT_MS));
  if (swept.error) console.error('[connected-apps] sweep failed:', swept.error.message);
  return check(
    await db
      .from('connected_app_clients')
      .insert({ name: registration.name, redirect_uris: registration.redirectUris })
      .select('id, name, redirect_uris')
      .single()
  ) as ConnectedAppClientRow;
}

/** The app a connect request comes from, when it registered the address it wants to go back to. */
export async function clientForRequest(
  db: SupabaseClient,
  request: ConnectRequest
): Promise<ConnectedAppClientRow | null> {
  if (!isUuid(request.clientId)) return null;
  const client = check(
    await db
      .from('connected_app_clients')
      .select('id, name, redirect_uris')
      .eq('id', request.clientId)
      .maybeSingle()
  ) as ConnectedAppClientRow | null;
  return client && redirectMatches(client.redirect_uris, request.redirectUri) ? client : null;
}

/** The person said yes: a one-time code for the app to swap for tokens. */
export async function issueCode(
  db: SupabaseClient,
  request: ConnectRequest,
  ownerEmail: string
): Promise<string> {
  const code = newSecret('code');
  check(
    await db.from('connected_app_codes').insert({
      code_hash: hashSecret(code),
      client_id: request.clientId,
      owner_email: ownerEmail,
      redirect_uri: request.redirectUri,
      code_challenge: request.codeChallenge,
      expires_at: ahead(CODE_TTL_MS),
    })
  );
  return code;
}

export interface TokenAnswer {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

async function issueTokens(db: SupabaseClient, connectedAppId: string): Promise<TokenAnswer> {
  const access = newSecret('access');
  const refresh = newSecret('refresh');
  check(
    await db.from('connected_app_tokens').insert([
      {
        token_hash: hashSecret(access),
        connected_app_id: connectedAppId,
        kind: 'access',
        expires_at: ahead(ACCESS_TTL_MS),
      },
      {
        token_hash: hashSecret(refresh),
        connected_app_id: connectedAppId,
        kind: 'refresh',
        expires_at: ahead(REFRESH_TTL_MS),
      },
    ])
  );
  // What ran out a while ago can neither work nor be recognized as reused.
  const swept = await db.from('connected_app_tokens').delete().lt('expires_at', ago(DAY_MS));
  if (swept.error) console.error('[connected-apps] token sweep failed:', swept.error.message);
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: ACCESS_TTL_MS / 1000,
    refresh_token: refresh,
    scope: SCOPE,
  };
}

/** Swap a code for tokens, once. Null: the code is no good, for whatever reason. */
export async function redeemCode(
  db: SupabaseClient,
  input: { code: string; clientId: string; redirectUri: string; verifier: string }
): Promise<TokenAnswer | null> {
  const codeHash = hashSecret(input.code);
  const row = check(
    await db.from('connected_app_codes').select('*').eq('code_hash', codeHash).maybeSingle()
  ) as {
    client_id: string;
    owner_email: string;
    redirect_uri: string;
    code_challenge: string;
    expires_at: string;
    used_at: string | null;
    connected_app_id: string | null;
  } | null;
  if (!row || row.client_id !== input.clientId) return null;
  if (row.used_at) {
    // Used twice: one of the two is not the app the person approved.
    if (row.connected_app_id) await disconnect(db, row.connected_app_id, null);
    return null;
  }
  if (
    row.redirect_uri !== input.redirectUri ||
    Date.parse(row.expires_at) <= Date.now() ||
    !verifierMatches(input.verifier, row.code_challenge)
  ) {
    return null;
  }
  // Claimed before anything is made from it, so two swaps at once make one connection.
  const claimed = check(
    await db
      .from('connected_app_codes')
      .update({ used_at: new Date().toISOString() })
      .eq('code_hash', codeHash)
      .is('used_at', null)
      .select('code_hash')
      .maybeSingle()
  );
  if (!claimed) return null;

  const client = check(
    await db
      .from('connected_app_clients')
      .update({ connected_at: new Date().toISOString() })
      .eq('id', row.client_id)
      .select('name')
      .single()
  ) as { name: string };
  const app = check(
    await db
      .from('connected_apps')
      .insert({ client_id: row.client_id, name: client.name, owner_email: row.owner_email })
      .select('id')
      .single()
  ) as { id: string };
  check(
    await db
      .from('connected_app_codes')
      .update({ connected_app_id: app.id })
      .eq('code_hash', codeHash)
  );
  return issueTokens(db, app.id);
}

interface TokenRow {
  kind: 'access' | 'refresh';
  expires_at: string;
  used_at: string | null;
  connected_apps: ConnectedAppRow;
}

async function findToken(db: SupabaseClient, token: string): Promise<TokenRow | null> {
  return check(
    await db
      .from('connected_app_tokens')
      .select('kind, expires_at, used_at, connected_apps(*)')
      .eq('token_hash', hashSecret(token))
      .maybeSingle()
  ) as unknown as TokenRow | null;
}

/** New tokens for a refresh token, which is then spent. Null: it is no good. */
export async function refreshTokens(
  db: SupabaseClient,
  input: { refreshToken: string; clientId: string }
): Promise<TokenAnswer | null> {
  const row = await findToken(db, input.refreshToken);
  if (row?.kind !== 'refresh' || row.connected_apps.client_id !== input.clientId) return null;
  if (row.connected_apps.revoked_at || Date.parse(row.expires_at) <= Date.now()) return null;
  if (!row.used_at) {
    check(
      await db
        .from('connected_app_tokens')
        .update({ used_at: new Date().toISOString() })
        .eq('token_hash', hashSecret(input.refreshToken))
        .is('used_at', null)
    );
  } else if (Date.now() - Date.parse(row.used_at) > REFRESH_GRACE_MS) {
    // Spent a while ago and here again: somebody else has a copy.
    await disconnect(db, row.connected_apps.id, null);
    return null;
  }
  return issueTokens(db, row.connected_apps.id);
}

/** The connection an access token stands for, or null when it no longer does. */
export async function connectionFor(
  db: SupabaseClient,
  token: string
): Promise<ConnectedAppRow | null> {
  const row = await findToken(db, token);
  if (row?.kind !== 'access' || row.connected_apps.revoked_at) return null;
  if (Date.parse(row.expires_at) <= Date.now()) return null;
  const app = row.connected_apps;
  if (!app.last_used_at || Date.now() - Date.parse(app.last_used_at) > 60_000) {
    const { error } = await db
      .from('connected_apps')
      .update({ last_used_at: new Date().toISOString() })
      .eq('id', app.id);
    if (error) console.error('[connected-apps] last use not saved:', error.message);
  }
  return app;
}

/**
 * End a connection: its tokens go, the row stays for the log. `by` is who did
 * it (null: Pyre did). `ownerEmail` limits it to that person's own.
 * Returns whether there was one to end.
 */
export async function disconnect(
  db: SupabaseClient,
  id: string,
  by: string | null,
  ownerEmail?: string
): Promise<boolean> {
  let update = db
    .from('connected_apps')
    .update({ revoked_at: new Date().toISOString(), revoked_by: by })
    .eq('id', id)
    .is('revoked_at', null);
  if (ownerEmail) update = update.eq('owner_email', ownerEmail);
  const ended = check(await update.select('id').maybeSingle());
  if (!ended) return false;
  // Every check looks at revoked_at, so this is tidying, not the lock.
  const { error } = await db.from('connected_app_tokens').delete().eq('connected_app_id', id);
  if (error) console.error('[connected-apps] tokens not removed:', error.message);
  return true;
}

/** RFC 7009: the app gives its token back, which ends the connection. */
export async function disconnectByToken(db: SupabaseClient, token: string): Promise<void> {
  const row = await findToken(db, token);
  if (row) await disconnect(db, row.connected_apps.id, row.connected_apps.owner_email);
}

/** Record a tool call before it runs. Throws when it cannot be recorded, so the call must not run. */
export async function startCall(
  db: SupabaseClient,
  app: ConnectedAppRow,
  tool: string,
  input: Record<string, unknown>
): Promise<string> {
  const row = check(
    await db
      .from('connected_app_calls')
      .insert({ connected_app_id: app.id, owner_email: app.owner_email, tool, input })
      .select('id')
      .single()
  ) as { id: string };
  return row.id;
}

/** How a recorded call went. If this fails the call still shows, as started. */
export async function finishCall(
  db: SupabaseClient,
  id: string,
  result: { error: string | null; actionId: string | null }
): Promise<void> {
  const { error } = await db
    .from('connected_app_calls')
    .update({
      outcome: result.error === null ? 'ok' : 'failed',
      error: result.error?.slice(0, 1000) ?? null,
      action_id: result.actionId,
      finished_at: new Date().toISOString(),
    })
    .eq('id', id);
  if (error) console.error('[connected-apps] call outcome not saved:', error.message);
}
