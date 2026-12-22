// Clearing everyone off a shift tells each of them, as taking one person off does.
import { expect, it, vi } from 'vitest';

const notifyAssignmentChange = vi.fn();
const deleted = vi.fn();
const ON = [
  { id: 'a1', staff_id: 'sam', shift_id: 's' },
  { id: 'a2', staff_id: 'kai', shift_id: 's' },
];
const SHIFT = { id: 's', label: 'Morning', shift_date: '2026-08-21' };

vi.mock('@/lib/auth/admin', async (original) => ({
  ...(await original<typeof import('@/lib/auth/admin')>()),
  requireScheduleManage: async () => ({
    user: { email: 'manager@pyre.test' },
    access: { isAdmin: true, pages: [] },
  }),
  assertSameOrigin: () => null,
}));
vi.mock('@/lib/db', () => ({
  getDb: () => ({
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        delete: () => {
          deleted(table);
          return query;
        },
        maybeSingle: async () => ({ data: SHIFT, error: null }),
        // biome-ignore lint/suspicious/noThenProperty: Supabase queries are awaited.
        then: (resolve: (result: unknown) => void) => resolve({ data: ON, error: null }),
      };
      return query;
    },
  }),
}));
vi.mock('@/lib/schedule/change-log', async (original) => ({
  ...(await original<typeof import('@/lib/schedule/change-log')>()),
  logScheduleChange: vi.fn(),
  staffNameOf: async () => 'Someone',
}));
vi.mock('@/lib/notifications/schedule', () => ({
  notifyAssignmentChange: (_: unknown, notice: unknown) => notifyAssignmentChange(notice),
}));

const { DELETE } = await import('./shift-assignments');

it('tells everyone who was on a shift when it is cleared', async () => {
  const url = new URL('https://pyre.test/api/admin/shift-assignments?shiftId=s');
  const response = await DELETE({
    cookies: {},
    url,
    request: new Request(url, { method: 'DELETE' }),
  } as never);
  expect(await response.json()).toEqual({ ok: true, cleared: 2 });
  expect(deleted).toHaveBeenCalledWith('shift_assignments');
  expect(notifyAssignmentChange.mock.calls.map(([notice]) => notice)).toEqual(
    ON.map((assignment) =>
      expect.objectContaining({
        change: 'removed',
        staffId: assignment.staff_id,
        actorEmail: 'manager@pyre.test',
      })
    )
  );
});
