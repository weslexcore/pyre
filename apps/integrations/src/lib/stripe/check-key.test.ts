// What happens to a Stripe key before it is saved: only a restricted one,
// only one Stripe accepts, and a warning for what it may not read.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkStripeKey, stripeKeyProblem } from './check-key';

const fetchMock = vi.fn();
const KEY = 'rk_live_abcdefgh1234';
const refuse = (status: number) =>
  new Response(JSON.stringify({ error: { message: `no ${KEY}` } }), { status });

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response('{"data":[],"has_more":false}'));
  vi.stubGlobal('fetch', fetchMock);
});

describe('the kind of key', () => {
  it('is restricted, never secret or publishable, and asks Stripe nothing otherwise', async () => {
    expect(stripeKeyProblem(KEY)).toBeNull();
    expect(stripeKeyProblem('sk_live_abcdefgh1234')).toContain('secret key');
    expect(stripeKeyProblem('pk_live_abcdefgh1234')).toContain('publishable');
    for (const bad of ['', 'rk_live_', 'rk_live_abcd efgh1234', 'hello', `${KEY}\nx`]) {
      expect(stripeKeyProblem(bad), bad).toContain('does not look like');
    }
    expect(await checkStripeKey('sk_live_abcdefgh1234')).toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('asking Stripe', () => {
  it('uses the key being checked, not the one in use', async () => {
    expect(await checkStripeKey(KEY)).toEqual({ ok: true, warning: null });
    for (const [, init] of fetchMock.mock.calls) {
      expect(init.headers.Authorization).toBe(`Bearer ${KEY}`);
    }
  });

  it('refuses one Stripe does not accept, without repeating it', async () => {
    fetchMock.mockImplementation(async () => refuse(401));
    const result = await checkStripeKey(KEY);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('does not accept') });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it('warns of what it may not read, and refuses one that reads nothing', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      /disputes|prices/.test(url) ? refuse(403) : new Response('{"data":[]}')
    );
    expect(await checkStripeKey(KEY)).toEqual({
      ok: true,
      warning: expect.stringContaining('may not read Disputes, Prices.'),
    });
    fetchMock.mockImplementation(async () => refuse(403));
    expect(await checkStripeKey(KEY)).toMatchObject({ ok: false });
  });

  it('does not save one it could not check', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    expect(await checkStripeKey(KEY)).toMatchObject({
      ok: false,
      error: expect.stringContaining('could not be reached'),
    });
  });

  it('says a test key is one', async () => {
    expect(await checkStripeKey('rk_test_abcdefgh1234')).toMatchObject({
      ok: true,
      warning: expect.stringContaining('test key'),
    });
  });
});
