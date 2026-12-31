// The sign-in rules for connected apps: where an app may send a person back
// to, what counts as proof it is the app that asked, and what the connect
// page refuses.

import { createHash } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  isRedirectUri,
  parseConnectRequest,
  parseRegistration,
  redirectMatches,
  redirectPlace,
  redirectWith,
  verifierMatches,
} from './oauth';

const ORIGIN = 'https://integrations.example.com';
const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

describe('where an app may send people back to', () => {
  it.each([
    'https://claude.ai/api/mcp/auth_callback',
    'http://localhost:33418/callback',
    'http://127.0.0.1/cb',
    'http://[::1]:9000/cb',
    'cursor://anysphere.cursor-mcp/oauth/callback',
    'com.example.app:/oauth',
  ])('allows %s', (uri) => expect(isRedirectUri(uri)).toBe(true));

  it.each([
    'http://evil.example/cb',
    'http://localhost.evil.example/cb',
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,hi',
    'file:///etc/passwd',
    'https://user:pass@claude.ai/cb',
    'https://claude.ai/cb#fragment',
    'https://claude.ai/cb#',
    '/relative',
    '',
    null,
  ])('refuses %s', (uri) => expect(isRedirectUri(uri)).toBe(false));

  it('must be one it registered, but for the port of an app on this computer', () => {
    const registered = ['https://claude.ai/cb', 'http://localhost:1234/cb'];
    expect(redirectMatches(registered, 'https://claude.ai/cb')).toBe(true);
    expect(redirectMatches(registered, 'http://localhost:9999/cb')).toBe(true);
    expect(redirectMatches(registered, 'https://claude.ai:444/cb')).toBe(false);
    expect(redirectMatches(registered, 'https://claude.ai/cb/more')).toBe(false);
    expect(redirectMatches(registered, 'https://claude.ai/cb?next=evil')).toBe(false);
    expect(redirectMatches(registered, 'http://localhost:9999/other')).toBe(false);
    expect(redirectMatches(registered, 'http://127.0.0.1:1234/cb')).toBe(false);
  });

  it('is named by its host, so the consent page cannot be fooled by the app name', () => {
    expect(redirectPlace('https://evil.example/claude.ai')).toBe('evil.example');
    expect(redirectPlace('http://localhost:1/cb')).toBe('an app on this computer');
    expect(redirectPlace('cursor://x/y')).toBe('an app on this device (cursor)');
  });

  it('keeps the query it had', () => {
    const url = new URL(redirectWith('https://a.example/cb?x=1', { code: 'c&d', state: null }));
    expect(Object.fromEntries(url.searchParams)).toEqual({ x: '1', code: 'c&d' });
  });
});

describe('proof it is the app that asked (PKCE)', () => {
  const verifier = fc
    .array(fc.constantFrom(...'ABCxyz0189-._~'), { minLength: 43, maxLength: 128 })
    .map((chars) => chars.join(''));

  it('accepts the verifier the challenge was made from, and no other', () => {
    fc.assert(
      fc.property(verifier, verifier, (mine, other) => {
        expect(verifierMatches(mine, challengeOf(mine))).toBe(true);
        fc.pre(mine !== other);
        expect(verifierMatches(other, challengeOf(mine))).toBe(false);
      })
    );
  });

  it('refuses a verifier too short to be a secret, and the challenge itself', () => {
    expect(verifierMatches('short', challengeOf('short'))).toBe(false);
    const mine = 'a'.repeat(43);
    expect(verifierMatches(challengeOf(mine), challengeOf(mine))).toBe(false);
  });
});

describe('registering', () => {
  it('keeps the name readable and nothing it could hide behind', () => {
    const parsed = parseRegistration({
      client_name: '  Claude\u202E\u0000\n  app ',
      redirect_uris: ['https://claude.ai/cb', 'https://claude.ai/cb'],
    });
    expect(parsed).toEqual({
      ok: true,
      registration: { name: 'Claude app', redirectUris: ['https://claude.ai/cb'] },
    });
  });

  it.each([
    [undefined],
    [[]],
    [['https://ok.example/cb', 'javascript:alert(1)']],
    [Array.from({ length: 11 }, (_, i) => `https://a.example/${i}`)],
  ])('refuses addresses %j', (redirect_uris) => {
    expect(parseRegistration({ client_name: 'x', redirect_uris }).ok).toBe(false);
  });
});

describe('asking to connect', () => {
  const good = {
    client_id: 'c1',
    redirect_uri: 'https://claude.ai/cb',
    response_type: 'code',
    code_challenge: challengeOf('v'.repeat(43)),
    code_challenge_method: 'S256',
    resource: `${ORIGIN}/mcp`,
    state: 's',
  };
  it('takes a whole request', () => {
    expect(parseConnectRequest(good, ORIGIN)).toMatchObject({
      ok: true,
      request: { clientId: 'c1', state: 's' },
    });
  });
  it.each([
    ['no app', { client_id: '' }],
    ['a bad address', { redirect_uri: 'javascript:alert(1)' }],
    ['another kind of sign-in', { response_type: 'token' }],
    ['no challenge', { code_challenge: undefined }],
    ['a challenge sent in the clear', { code_challenge_method: 'plain' }],
    ['another server', { resource: 'https://other.example/mcp' }],
  ])('refuses %s', (_name, change) => {
    expect(parseConnectRequest({ ...good, ...change }, ORIGIN).ok).toBe(false);
  });
});
