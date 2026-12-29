// Stripe as an artifact's data: totals for anyone the page is shared with,
// everything else for admins, the owner's own grant always, and one call to
// Stripe however many times a page asks within five minutes.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runArtifactRead } from './artifact-data';
import { forgetStripeAnswers, STRIPE_KEEP_MS } from './artifact-stripe';

const ADMIN = { isAdmin: true, pages: [] } as never;
const STAFF = { isAdmin: false, pages: [] } as never;
const SUMMARY = { summary: { from: '2026-12-01', to: '2026-12-02' } };
const fetchMock = vi.fn();

const read = (input: Record<string, unknown>, viewer = ADMIN, owner = ADMIN) =>
  runArtifactRead(
    {} as never,
    { email: 'wes@pyresauna.com', access: owner },
    'stripe',
    input,
    viewer
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  forgetStripeAnswers();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response('{"data":[],"has_more":false}'));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('STRIPE_REPORTING_KEY', 'rk_live_one');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('who sees what', () => {
  it('gives totals to anyone looking', async () => {
    expect(await read(SUMMARY, STAFF)).toMatchObject({ status: 200 });
  });

  it('gives lists to admins alone, however they are asked for', async () => {
    expect(await read({ path: '/v1/charges' }, ADMIN)).toMatchObject({ status: 200 });
    // Kept from the admin's read just now, and still refused.
    expect(await read({ path: '/v1/charges' }, STAFF)).toMatchObject({ status: 403 });
    expect(await read({}, STAFF)).toMatchObject({ status: 403 });
    expect(await read({ ...SUMMARY, path: '/v1/charges' }, STAFF)).toMatchObject({ status: 400 });
  });

  it('stops when its owner is no longer an admin, kept answers included', async () => {
    expect(await read(SUMMARY)).toMatchObject({ status: 200 });
    expect(await read(SUMMARY, ADMIN, STAFF)).toMatchObject({ status: 403 });
  });
});

describe('kept answers', () => {
  it('answer repeats for five minutes, and say when they were read', async () => {
    const [first, second] = await Promise.all([read(SUMMARY), read(SUMMARY, STAFF)]);
    const calls = fetchMock.mock.calls.length;
    expect(first.body.asOf).toEqual(expect.any(String));
    expect(second.body).toEqual(first.body);
    vi.setSystemTime(Date.now() + STRIPE_KEEP_MS - 1000);
    expect((await read(SUMMARY)).body.asOf).toBe(first.body.asOf);
    expect(fetchMock).toHaveBeenCalledTimes(calls);
    vi.setSystemTime(Date.now() + 2000);
    expect((await read(SUMMARY)).body.asOf).not.toBe(first.body.asOf);
    expect(fetchMock).toHaveBeenCalledTimes(calls * 2);
  });

  it('are not shared between keys', async () => {
    await read(SUMMARY);
    const calls = fetchMock.mock.calls.length;
    vi.stubEnv('STRIPE_REPORTING_KEY', 'rk_live_two');
    await read(SUMMARY);
    expect(fetchMock).toHaveBeenCalledTimes(calls * 2);
  });

  it('never include a failure', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 500 }));
    expect((await read({ path: '/v1/charges' })).status).toBe(502);
    expect((await read({ path: '/v1/charges' })).status).toBe(200);
  });

  it('do not hide that no key is set', async () => {
    vi.stubEnv('STRIPE_REPORTING_KEY', '');
    const result = await read(SUMMARY);
    expect(result.status).toBe(503);
    expect(result.body.error).toContain('/admin/ask/settings#api-keys');
  });
});
