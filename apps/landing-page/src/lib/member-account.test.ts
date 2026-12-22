// What a member's account page says they have: bookings, memberships and
// credits, from what Momence answers. The page itself is e2e/account.spec.ts,
// which stubs these routes (signing in needs Momence).
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth-session', () => ({ getValidAccessToken: async () => 'member-token' }));

const sessions = await import('../pages/api/member/sessions');
const memberships = await import('../pages/api/member/memberships');

const momence = vi.fn();
const DAY = 24 * 60 * 60 * 1000;
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();

beforeEach(() => vi.stubGlobal('fetch', momence));
afterEach(() => {
  vi.unstubAllGlobals();
  momence.mockReset();
});

async function read(route: { GET: unknown }, payload: unknown[], query = '') {
  momence.mockImplementation(async () => Response.json({ payload }));
  const response = await (route.GET as (context: unknown) => Promise<Response>)({
    cookies: {},
    url: new URL(`https://pyre.test/api/member${query}`),
  });
  expect(response.status).toBe(200);
  return response.json();
}

const booking = (id: number, days: number, more = {}) => ({
  id,
  session: { id: id * 10, name: 'Open Hours', startsAt: inDays(days), duration: 60 },
  ...more,
});

it('lists what is coming up, soonest first, and what has been, latest first', async () => {
  const booked = [
    booking(1, 5),
    booking(2, 1),
    booking(3, 2, { cancelledAt: inDays(-1) }),
    booking(4, -9, { checkedIn: true }),
    booking(5, -2),
    booking(6, -3, { cancelledAt: inDays(-4) }),
  ];
  const list = async (type: string) =>
    (await read(sessions, booked, `?type=${type}`)).sessions.map(
      (s: { bookingId: number; status: string; canCancel: boolean }) => [
        s.bookingId,
        s.status,
        s.canCancel,
      ]
    );
  expect(await list('upcoming')).toEqual([
    [2, 'confirmed', true],
    [1, 'confirmed', true],
  ]);
  expect(await list('attended')).toEqual([
    [5, 'no_show', false],
    [4, 'attended', false],
  ]);
});

const bought = (name: string, more = {}) => ({
  id: name.length,
  membership: { name, autoRenewing: false },
  startDate: inDays(-30),
  endDate: inDays(30),
  isFrozen: false,
  eventCreditsTotal: null,
  eventCreditsLeft: null,
  combinedUsageLimit: null,
  combinedUsage: null,
  ...more,
});

it('adds up the credits a member can use now', async () => {
  const { memberships: held, credits } = await read(memberships, [
    bought('Ended', { endDate: inDays(-1), eventCreditsTotal: 10, eventCreditsLeft: 7 }),
    bought('Paused pack', { isFrozen: true, eventCreditsTotal: 10, eventCreditsLeft: 5 }),
    bought('Five pack', { eventCreditsTotal: 5, eventCreditsLeft: 3 }),
    bought('Shared', { combinedUsageLimit: 8, combinedUsage: 6 }),
  ]);
  expect(held.map((m: { name: string; status: string }) => [m.name, m.status])).toEqual([
    ['Paused pack', 'paused'],
    ['Five pack', 'active'],
    ['Shared', 'active'],
  ]);
  expect(credits).toMatchObject({ available: 5, unlimited: false, source: 'Five pack' });
});

it('says unlimited only while the unlimited membership runs', async () => {
  const now = await read(memberships, [bought('Founding')]);
  expect(now.credits).toMatchObject({ unlimited: true, source: 'Founding' });
  const paused = await read(memberships, [bought('Founding', { isFrozen: true })]);
  expect(paused.credits).toMatchObject({ unlimited: false, available: 0 });
  const over = await read(memberships, [bought('Founding', { endDate: inDays(-1) })]);
  expect(over).toMatchObject({ memberships: [], credits: null });
});
