// The "I'll take this shift" link in a cover email: good for the person it
// was sent to, until it runs out.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSubClaimToken, verifySubClaimToken } from './sub-token';

beforeEach(() => vi.stubEnv('SCHEDULE_LINK_SECRET', 'test-secret'));
afterEach(() => vi.unstubAllEnvs());

const link = (days: number) => createSubClaimToken('ask-1', 'sam', days) as string;

it('names the ask and the person it was sent to', () => {
  expect(verifySubClaimToken(link(7))).toEqual({
    status: 'valid',
    subRequestId: 'ask-1',
    staffId: 'sam',
  });
});

it('stops working when it runs out', () => {
  expect(verifySubClaimToken(link(-1))).toEqual({ status: 'expired' });
});

it('refuses one that was changed, or signed with another secret', () => {
  const token = link(7);
  expect(verifySubClaimToken(`x${token}`)).toEqual({ status: 'invalid' });
  vi.stubEnv('SCHEDULE_LINK_SECRET', 'other-secret');
  expect(verifySubClaimToken(token)).toEqual({ status: 'invalid' });
});
