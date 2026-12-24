// Pyre Agent's direct Momence read: admins only, GET on the catalog's paths
// alone (plus the member search), list defaults and caps, the sales window,
// report runs through their own budget, and no contact detail or secret in
// what comes back. Momence and Redis are mocked.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const momence = vi.hoisted(() => ({ momenceRequest: vi.fn() }));
const reports = vi.hoisted(() => ({ createReportRun: vi.fn(), getReportRun: vi.fn() }));
const redis = vi.hoisted(() => ({ count: 0 }));

vi.mock('@/lib/momence/host-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/momence/host-api')>()),
  ...momence,
}));
vi.mock('@/lib/momence/reports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/momence/reports')>()),
  ...reports,
}));
vi.mock('@pyre/webhook-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pyre/webhook-core')>()),
  getRedis: () => ({
    incr: async () => {
      redis.count += 1;
      return redis.count;
    },
    expire: async () => 1,
  }),
}));

const { MOMENCE_ENDPOINTS, REPORT_RUNS_PER_DAY, matchEndpoint, momenceRead, parseMomenceInput } =
  await import('./momence');
const { WITHHELD, fitResult, withhold } = await import('./api-result');
const { MomenceApiError } = await import('@/lib/momence/host-api');

const ADMIN = { email: 'wes@pyresauna.com', access: { isAdmin: true, pages: [] } } as never;
const db = {} as never;

beforeEach(() => {
  momence.momenceRequest.mockReset();
  reports.createReportRun.mockReset();
  reports.getReportRun.mockReset();
  redis.count = 0;
});

describe('the endpoint catalog', () => {
  it('is the list the agent’s reference documents (tests/momence.test.ts there)', () => {
    expect(MOMENCE_ENDPOINTS.map((e) => `${e.method} ${e.path}`)).toEqual([
      'GET /host/sessions',
      'GET /host/sessions/{id}',
      'GET /host/sessions/{id}/bookings',
      'GET /host/sessions/{id}/waitlist/bookings',
      'GET /host/appointments/reservations',
      'GET /host/members',
      'POST /host/members/list',
      'GET /host/members/{id}',
      'GET /host/members/{id}/sessions',
      'GET /host/members/{id}/bought-memberships',
      'GET /host/members/{id}/bought-memberships/active',
      'GET /host/memberships',
      'GET /host/sales',
      'GET /host/payment-transactions/{id}',
      'GET /host/tags',
      'GET /host/reports/{id}',
    ]);
  });

  it('matches ids as numbers only, and never a write', () => {
    expect(matchEndpoint('GET', '/host/sessions/123/bookings')?.path).toBe(
      '/host/sessions/{id}/bookings'
    );
    expect(matchEndpoint('GET', '/host/sessions/abc/bookings')).toBeNull();
    expect(matchEndpoint('POST', '/host/sessions')).toBeNull();
    expect(matchEndpoint('POST', '/host/members')).toBeNull();
    expect(matchEndpoint('GET', '/host/session-bookings/5/check-in')).toBeNull();
  });
});

describe('parseMomenceInput', () => {
  it('accepts the docs’ /api/v2 prefix and an inline query, and adds page defaults', () => {
    const q = parseMomenceInput({
      path: '/api/v2/host/sessions?sortBy=startsAt',
      query: { includeCancelled: true },
    });
    expect('error' in q).toBe(false);
    if ('error' in q) return;
    expect(q.path).toBe('/host/sessions');
    expect(q.query).toEqual({
      sortBy: 'startsAt',
      includeCancelled: 'true',
      page: '0',
      pageSize: '25',
    });
  });

  it('caps pageSize at 100 and leaves detail endpoints unpaged', () => {
    const list = parseMomenceInput({ path: '/host/sales', query: { pageSize: 500 } });
    if ('error' in list) throw new Error(list.error);
    expect(list.query.pageSize).toBe('100');
    const detail = parseMomenceInput({ path: '/host/members/42' });
    if ('error' in detail) throw new Error(detail.error);
    expect(detail.query).toEqual({});
  });

  it('refuses paths outside the catalog, traversal, and a body on a GET', () => {
    expect(parseMomenceInput({ path: '/host/members/42/tags/7' })).toHaveProperty('error');
    expect(parseMomenceInput({ path: '/host/../auth/token' })).toHaveProperty('error');
    expect(parseMomenceInput({ path: '/host/sessions', method: 'DELETE' })).toHaveProperty('error');
    expect(parseMomenceInput({ path: '/host/sessions', body: {} })).toHaveProperty('error');
    expect(parseMomenceInput({ path: '/host/sessions', from: '2026-12-01' })).toHaveProperty(
      'error'
    );
  });

  it('puts the member search’s paging in its body', () => {
    const q = parseMomenceInput({
      path: '/host/members/list',
      method: 'POST',
      body: { query: 'maria' },
    });
    if ('error' in q) throw new Error(q.error);
    expect(q.body).toEqual({ query: 'maria', page: 0, pageSize: 25 });
  });
});

describe('withhold', () => {
  it('drops contact details and secrets, masks emails in text, and blanks labelled custom fields', () => {
    expect(
      withhold({
        id: 1,
        firstName: 'Maria',
        email: 'maria@example.com',
        phoneNumber: '555',
        homeAddress: { street: '1 Main' },
        note: 'reach her at maria@example.com',
        customerFields: [
          { label: 'Birthday', value: '1990-01-01' },
          { label: 'Heat', value: 'hot' },
        ],
        payingMember: { firstName: 'Maria', email: 'maria@example.com' },
        accessToken: 'x',
      })
    ).toEqual({
      id: 1,
      firstName: 'Maria',
      note: `reach her at ${WITHHELD}`,
      customerFields: [
        { label: 'Birthday', value: WITHHELD },
        { label: 'Heat', value: 'hot' },
      ],
      payingMember: { firstName: 'Maria' },
    });
  });
});

describe('fitResult', () => {
  it('cuts items to fit and says how many were dropped', () => {
    const items = Array.from({ length: 100 }, (_, i) => ({ id: i, name: 'x'.repeat(50) }));
    const fitted = fitResult({ items }, 2_000);
    expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(2_000);
    expect(fitted.truncated).toMatchObject({ received: 100 });
  });
});

describe('momenceRead', () => {
  it('is for admins only', () => {
    expect(momenceRead.canRead({ isAdmin: true, pages: [] } as never)).toBe(true);
    expect(momenceRead.canRead({ isAdmin: false, pages: ['/admin/business'] } as never)).toBe(
      false
    );
  });

  it('reads a list page, withholds contact details, keeps only the fields asked for', async () => {
    momence.momenceRequest.mockResolvedValueOnce({
      payload: [
        {
          id: 7,
          firstName: 'Sam',
          email: 'sam@example.com',
          teacher: { firstName: 'Ana', lastName: 'R' },
        },
      ],
      pagination: { page: 0, pageSize: 25, totalCount: 1 },
    });
    const result = await momenceRead.read(db, ADMIN, {
      path: '/host/sessions',
      query: { startAfter: '2026-12-01T05:00:00Z' },
      fields: ['id', 'email', 'teacher.firstName'],
    });
    expect(momence.momenceRequest).toHaveBeenCalledWith('GET', '/host/sessions', {
      query: { startAfter: '2026-12-01T05:00:00Z', page: '0', pageSize: '25' },
    });
    expect(result).toMatchObject({
      totalCount: 1,
      items: [{ id: 7, teacher: { firstName: 'Ana' } }],
    });
    expect(JSON.stringify(result)).not.toContain('sam@example.com');
  });

  it('walks sales newest-first and keeps the Eastern days asked for', async () => {
    const sale = (id: number, saleDate: string) => ({ id, saleDate });
    momence.momenceRequest
      .mockResolvedValueOnce({
        payload: Array.from({ length: 2 }, (_, i) => sale(i, '2026-12-10T15:00:00Z')),
        pagination: { totalCount: 10 },
      })
      .mockResolvedValueOnce({
        payload: [sale(5, '2026-12-02T03:00:00Z'), sale(6, '2026-11-30T15:00:00Z')],
        pagination: { totalCount: 10 },
      });
    const result = await momenceRead.read(db, ADMIN, {
      path: '/host/sales',
      query: { pageSize: 2 },
      from: '2026-12-01',
      to: '2026-12-09',
    });
    // 2026-12-02T03:00Z is Dec 1 in Eastern; the Dec 10 sales are past `to`; Nov 30 ends the walk.
    expect(result).toMatchObject({ pagesRead: 2, items: [{ id: 5 }] });
    expect(momence.momenceRequest).toHaveBeenCalledTimes(2);
  });

  it('passes Momence’s refusal on as an error the model can act on', async () => {
    momence.momenceRequest.mockRejectedValueOnce(new MomenceApiError('bad', 400));
    const result = await momenceRead.read(db, ADMIN, { path: '/host/sessions' });
    expect(result).toMatchObject({ status: 502 });
    expect((result as { error: string }).error).toContain('400');
  });

  it('runs a total-sales report within the day’s budget', async () => {
    vi.useFakeTimers();
    try {
      reports.createReportRun.mockResolvedValue(11);
      reports.getReportRun.mockResolvedValue({
        id: 11,
        status: 'completed',
        data: { reportType: 'total-sales', items: [{ total: '10.00', customerEmail: 'a@b.co' }] },
      });
      const pending = momenceRead.read(db, ADMIN, {
        report: { from: '2026-12-01', to: '2026-12-07' },
      });
      await vi.runAllTimersAsync();
      const result = await pending;
      expect(reports.createReportRun).toHaveBeenCalledWith({
        reportType: 'TOTAL_SALES',
        from: '2026-12-01',
        to: '2026-12-07',
      });
      expect(result).toMatchObject({ runId: 11, status: 'completed', items: [{ total: '10.00' }] });
      expect(JSON.stringify(result)).not.toContain('a@b.co');

      redis.count = REPORT_RUNS_PER_DAY;
      const spent = await momenceRead.read(db, ADMIN, {
        report: { from: '2026-12-01', to: '2026-12-07' },
      });
      expect(spent).toMatchObject({ status: 429 });
      expect(reports.createReportRun).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
