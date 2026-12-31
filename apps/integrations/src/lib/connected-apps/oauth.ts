// The rules of the OAuth server behind connected apps (./store keeps its
// records; migration connected_apps says why it is ours and not Supabase's).
// Pure, so each rule has a unit test.
//
// The flow, as MCP clients run it: the app is refused at /mcp and told where
// the metadata is; it registers itself (/api/oauth/register), sends the person
// to /admin/ask/connect, gets a one-time code back at its own address, and
// swaps it for tokens (/api/oauth/token). Public clients only: there are no
// client secrets, PKCE (S256) is what ties the code to the app that asked.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const MCP_PATH = '/mcp';
export const CONNECT_PATH = '/admin/ask/connect';
/** One scope: what an app may do is what the person may, through the tools offered. */
export const SCOPE = 'tools';

export const CODE_TTL_MS = 5 * 60 * 1000;
export const ACCESS_TTL_MS = 60 * 60 * 1000;
/** Counted from the last refresh, so an app in use stays connected. */
export const REFRESH_TTL_MS = 60 * 24 * 60 * 60 * 1000;
/** An app that lost the answer to a refresh may ask again within this. */
export const REFRESH_GRACE_MS = 30 * 1000;

const MAX_URI = 1000;

export const mcpUrl = (origin: string): string => `${origin}${MCP_PATH}`;

export const resourceMetadataUrl = (origin: string): string =>
  `${origin}/.well-known/oauth-protected-resource${MCP_PATH}`;

/** RFC 9728: what /mcp is, and who signs people in for it. */
export function resourceMetadata(origin: string) {
  return {
    resource: mcpUrl(origin),
    authorization_servers: [origin],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Pyre',
  };
}

/** RFC 8414: where the authorization server's endpoints are. */
export function serverMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}${CONNECT_PATH}`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: [SCOPE],
    authorization_response_iss_parameter_supported: true,
  };
}

/** A new secret for an app to hold; only its hash is kept. */
export function newSecret(kind: 'code' | 'access' | 'refresh'): string {
  return `pyre_${kind}_${randomBytes(32).toString('base64url')}`;
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

/** Whether `verifier` is what the challenge was made from (PKCE, S256). */
export function verifierMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const made = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  const asked = Buffer.from(challenge);
  return made.length === asked.length && timingSafeEqual(made, asked);
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Schemes a browser acts on itself, rather than handing to an installed app. */
const NOT_AN_APP = new Set([
  'javascript:',
  'data:',
  'vbscript:',
  'file:',
  'blob:',
  'about:',
  'view-source:',
  'filesystem:',
  'ftp:',
  'ws:',
  'wss:',
  'mailto:',
  'tel:',
  'sms:',
]);

/** An address an app may be sent back to: https, this computer, or an installed app's own scheme. */
export function isRedirectUri(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_URI) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || value.includes('#') || url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:') return LOOPBACK.has(url.hostname);
  return !NOT_AN_APP.has(url.protocol);
}

/**
 * Whether the address asked for is one the app registered: the same string,
 * or for an app on this computer the same but for the port, which it picks
 * each time it runs (RFC 8252, 7.3).
 */
export function redirectMatches(registered: readonly string[], asked: string): boolean {
  if (registered.includes(asked)) return true;
  const portless = (value: string): string | null => {
    try {
      const url = new URL(value);
      if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname)) return null;
      url.port = '';
      return url.href;
    } catch {
      return null;
    }
  };
  const wanted = isRedirectUri(asked) ? portless(asked) : null;
  return wanted !== null && registered.some((uri) => portless(uri) === wanted);
}

/** Where approving sends the person, in words: a website's host, or the app on their computer. */
export function redirectPlace(uri: string): string {
  const url = new URL(uri);
  if (url.protocol === 'https:') return url.host;
  if (url.protocol === 'http:') return 'an app on this computer';
  return `an app on this device (${url.protocol.slice(0, -1)})`;
}

/** The address with the answer added to whatever query it already had. */
export function redirectWith(uri: string, params: Record<string, string | null>): string {
  const url = new URL(uri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null) url.searchParams.set(key, value);
  }
  return url.href;
}

export interface Registration {
  name: string;
  redirectUris: string[];
}

/** Characters that would let a name dress itself up on the consent page: controls, and direction overrides. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** An app's registration request (RFC 7591), or the error to answer with. */
export function parseRegistration(
  body: Record<string, unknown>
): { ok: true; registration: Registration } | { ok: false; error: string; description: string } {
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10 || !uris.every(isRedirectUri)) {
    return {
      ok: false,
      error: 'invalid_redirect_uri',
      description:
        'redirect_uris must be 1 to 10 addresses: https, http on localhost, or an app scheme',
    };
  }
  const name =
    typeof body.client_name === 'string'
      ? body.client_name.replace(UNPRINTABLE, '').replace(/\s+/g, ' ').trim().slice(0, 100).trim()
      : '';
  return {
    ok: true,
    registration: { name: name || 'Unnamed app', redirectUris: [...new Set(uris as string[])] },
  };
}

/** What an app asks for when it sends a person to the connect page. */
export interface ConnectRequest {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
}

/**
 * The connect page's parameters, checked apart from the client's own record.
 * A bad request is told to the person, never redirected: anyone can register
 * an address, so bouncing there unasked would make this page an open redirect.
 */
export function parseConnectRequest(
  params: Record<string, unknown>,
  origin: string
): { ok: true; request: ConnectRequest } | { ok: false; error: string } {
  const text = (key: string): string | null =>
    typeof params[key] === 'string' && params[key] !== '' ? (params[key] as string) : null;
  const no = (error: string) => ({ ok: false as const, error });

  const clientId = text('client_id');
  if (!clientId) return no('The app did not say which app it is.');
  const redirectUri = text('redirect_uri');
  if (!redirectUri || !isRedirectUri(redirectUri)) {
    return no('The app did not give an address to go back to.');
  }
  if (text('response_type') !== 'code')
    return no('The app asked for a kind of sign-in we do not do.');
  const codeChallenge = text('code_challenge');
  if (
    !codeChallenge ||
    !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) ||
    text('code_challenge_method') !== 'S256'
  ) {
    return no('The app did not protect its sign-in (PKCE with S256 is required).');
  }
  const resource = text('resource');
  if (resource && !isOurResource(resource, origin)) {
    return no('The app asked to connect to something else.');
  }
  const state = text('state');
  if (state && state.length > 2000) return no('The app sent too much with its request.');
  return { ok: true, request: { clientId, redirectUri, codeChallenge, state } };
}

/** Whether a resource indicator (RFC 8707) names this MCP endpoint. */
export function isOurResource(resource: string, origin: string): boolean {
  return resource.replace(/\/$/, '') === mcpUrl(origin) || resource.replace(/\/$/, '') === origin;
}
