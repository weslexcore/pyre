// A member's sign-in when its hour is up: renewed quietly, or over. Signing
// in needs Momence itself, so e2e tests never have a session to run out.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const getAuthTokens = vi.fn();
const setAuthTokens = vi.fn();
const refreshAccessToken = vi.fn();
vi.mock('./auth-cookies', () => ({
  getAuthTokens: () => getAuthTokens(),
  setAuthTokens: (_: unknown, tokens: unknown) => setAuthTokens(tokens),
}));
vi.mock('./momence-oauth', async (original) => ({
  ...(await original<typeof import('./momence-oauth')>()),
  refreshAccessToken: (token: string) => refreshAccessToken(token),
  fetchUserProfile: async () => ({ id: 7, email: 'jo@example.com' }),
}));

const { getValidAccessToken, validateSession } = await import('./auth-session');

const HOUR = 60 * 60 * 1000;
const tokens = (accessToken: string, expiresAt: number) => ({
  accessToken,
  refreshToken: `${accessToken}-refresh`,
  expiresAt,
});
const cookies = {} as never;

beforeEach(() => {
  for (const method of ['log', 'info', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('leaves a sign-in that still has time alone', async () => {
  getAuthTokens.mockReturnValue(tokens('now', Date.now() + HOUR));
  expect(await getValidAccessToken(cookies)).toBe('now');
  expect((await validateSession(cookies)).session.isAuthenticated).toBe(true);
  expect(refreshAccessToken).not.toHaveBeenCalled();
});

it('renews one that has run out, and keeps the new one', async () => {
  getAuthTokens.mockReturnValue(tokens('old', Date.now() - HOUR));
  const renewed = tokens('new', Date.now() + HOUR);
  refreshAccessToken.mockResolvedValue(renewed);
  expect(await getValidAccessToken(cookies)).toBe('new');
  expect(await validateSession(cookies)).toMatchObject({ tokens: renewed, refreshed: true });
  expect(refreshAccessToken).toHaveBeenCalledWith('old-refresh');
  expect(setAuthTokens).toHaveBeenCalledTimes(2);
  expect(setAuthTokens).toHaveBeenCalledWith(renewed);
});

it('signs the member out when Momence will not renew it', async () => {
  getAuthTokens.mockReturnValue(tokens('old', Date.now() - HOUR));
  refreshAccessToken.mockRejectedValue(new Error('revoked'));
  expect(await getValidAccessToken(cookies)).toBeNull();
  expect((await validateSession(cookies)).session).toEqual({
    isAuthenticated: false,
    user: null,
    expiresAt: null,
  });
});
