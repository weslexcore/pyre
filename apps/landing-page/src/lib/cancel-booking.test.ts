// DELETE /api/member/sessions/{id}: what a member is told when they cancel.
// The page's own side of it is e2e/account.spec.ts, which stubs this route
// (signing in needs Momence), so the route is tested here.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const accessToken = vi.fn();
vi.mock('@/lib/auth-session', () => ({ getValidAccessToken: () => accessToken() }));

const { DELETE } = await import('../pages/api/member/sessions/[bookingId]');

const momence = vi.fn();
beforeEach(() => {
  accessToken.mockResolvedValue('member-token');
  vi.stubGlobal('fetch', momence);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  momence.mockReset();
});

async function cancel() {
  const response = await DELETE({ params: { bookingId: '501' }, cookies: {} } as never);
  return { status: response.status, body: await response.json() };
}

it('cancels the booking at Momence as the member, and says so', async () => {
  momence.mockResolvedValue(Response.json({ creditsRefunded: 1 }));
  expect(await cancel()).toMatchObject({
    status: 200,
    body: { success: true, creditsRefunded: 1 },
  });
  const [url, init] = momence.mock.calls[0];
  expect(url).toMatch(/\/member\/sessions\/501$/);
  expect(init).toMatchObject({
    method: 'DELETE',
    headers: { Authorization: 'Bearer member-token' },
  });
});

it('never says a booking is cancelled when Momence refused', async () => {
  momence.mockResolvedValue(Response.json({}, { status: 403 }));
  expect(await cancel()).toMatchObject({
    status: 403,
    body: { success: false, message: 'Cancellation deadline has passed.' },
  });
  momence.mockRejectedValue(new Error('no network'));
  expect(await cancel()).toMatchObject({ status: 500, body: { success: false } });
});

it('asks Momence nothing for someone who is not signed in', async () => {
  accessToken.mockResolvedValue(null);
  expect(await cancel()).toMatchObject({ status: 401, body: { success: false } });
  expect(momence).not.toHaveBeenCalled();
});
