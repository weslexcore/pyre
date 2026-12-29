// Who hears that a shift changed: the crew when it moved or was called off,
// nobody for a note or for a draft they have not been told about yet.
import { beforeEach, expect, it, vi } from 'vitest';

const notifyShiftChange = vi.fn();
const getDb = vi.fn();

vi.mock('@/lib/auth/admin', async (original) => ({
  ...(await original<typeof import('@/lib/auth/admin')>()),
  requireScheduleManage: async () => ({
    user: { email: 'manager@pyre.test' },
    access: { isAdmin: true, pages: [] },
  }),
  assertSameOrigin: () => null,
}));
vi.mock('@/lib/db', () => ({ getDb: () => getDb() }));
vi.mock('@/lib/schedule/change-log', async (original) => ({
  ...(await original<typeof import('@/lib/schedule/change-log')>()),
  logScheduleChange: vi.fn(),
}));
vi.mock('@/lib/notifications/schedule', () => ({
  notifyShiftChange: (...args: unknown[]) => notifyShiftChange(...args),
  assigneesOf: async () => ['sam'],
}));

const { PATCH } = await import('./shifts');

const SHIFT = {
  id: '11111111-1111-1111-1111-111111111111',
  shift_date: '2026-08-21',
  starts_at: '10:00:00',
  ends_at: '14:00:00',
  label: 'Morning',
  notes: null,
  status: 'active',
  source: 'manual',
  staff_needed: 2,
  is_draft: false,
};

/** Change the shift, and return what the crew was told. */
async function change(fields: Record<string, unknown>, existing = SHIFT) {
  const shift = { ...existing };
  const query = {
    select: () => query,
    eq: () => query,
    update: (values: object) => {
      Object.assign(shift, values);
      return query;
    },
    maybeSingle: async () => ({ data: existing, error: null }),
    single: async () => ({ data: shift, error: null }),
  };
  getDb.mockReturnValue({ from: () => query });
  const response = await PATCH({
    cookies: {},
    request: new Request('https://pyre.test/api/admin/shifts', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: SHIFT.id, ...fields }),
    }),
  } as never);
  expect(response.status, await response.clone().text()).toBe(200);
  return notifyShiftChange.mock.calls.map(([, notice]) => notice);
}

beforeEach(() => vi.clearAllMocks());

it.each([
  ['moved to another time', { startsAt: '11:00' }, 'updated'],
  ['moved to another day', { shiftDate: '2026-08-22' }, 'updated'],
  ['called off', { status: 'cancelled' }, 'cancelled'],
])('tells the crew when their shift is %s', async (_, fields, kind) => {
  expect(await change(fields)).toEqual([
    expect.objectContaining({
      change: kind,
      staffIds: ['sam'],
      actorEmail: 'manager@pyre.test',
    }),
  ]);
});

it('tells nobody about a note, or about a draft', async () => {
  expect(await change({ notes: 'Bring the good towels' })).toEqual([]);
  expect(await change({ startsAt: '11:00' }, { ...SHIFT, is_draft: true })).toEqual([]);
});
