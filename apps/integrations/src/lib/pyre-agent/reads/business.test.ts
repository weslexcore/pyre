// Pyre Agent's read of the business numbers: the grant, the window it accepts,
// and that the answer carries the figures and the costs behind them.

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/schedule/labor', () => ({
  computeDailyLabor: async () => [{ date: '2026-11-02', cost: 100, openHours: 5 }],
}));

const { BUSINESS_DATA } = await import('@/components/admin/adminTools');
const { businessOverviewRead } = await import('./business');

const READER = {
  email: 'me@example.test',
  access: { isAdmin: false, pages: [BUSINESS_DATA], source: 'db' as const },
};

const metric = (metric: string, value: number) => ({
  metric_date: '2026-11-02',
  metric,
  value,
  updated_at: '2026-11-03T11:00:00Z',
});

const COST = {
  id: 'cost-1',
  name: 'Booking software',
  category: 'software',
  kind: 'one_off',
  amount: '50.00',
  cadence: null,
  monthly_cap: null,
  incurred_on: '2026-11-02',
  effective_from: null,
  effective_to: null,
  notes: null,
  created_by: 'boss@example.test',
};

const ROWS: Record<string, unknown[]> = {
  business_metrics_daily: [metric('revenue_total', 1000), metric('attendance', 40)],
  momence_report_snapshots: [],
  business_costs: [COST],
};

const db = {
  from(table: string) {
    const query: Record<string, unknown> = {};
    for (const method of ['select', 'gte', 'lte', 'eq', 'order', 'limit']) {
      query[method] = () => query;
    }
    // biome-ignore lint/suspicious/noThenProperty: stands in for the awaitable query builder
    query.then = (resolve: (v: unknown) => void) => resolve({ data: ROWS[table], error: null });
    return query;
  },
} as never;

describe('business numbers read', () => {
  it('needs its own grant: being an admin is not enough', () => {
    expect(businessOverviewRead.canRead(READER.access)).toBe(true);
    expect(
      businessOverviewRead.canRead({ isAdmin: true, pages: ['/admin/ask'], source: 'db' })
    ).toBe(false);
  });

  it('answers with the figures for the window and the costs behind them', async () => {
    const out = await businessOverviewRead.read(db, READER, {
      group: 'day',
      start: '2026-11-02',
      end: '2026-11-02',
    });
    expect(out).toMatchObject({
      buckets: [
        { start: '2026-11-02', revenue: 1000, laborCost: 100, profit: 850, attendance: 40 },
      ],
      costs: [{ name: 'Booking software', kind: 'one_off', amount: 50 }],
    });
    // Who entered a cost is not part of the answer.
    expect(JSON.stringify(out)).not.toContain('boss@example.test');
  });

  it('refuses half a window', async () => {
    expect(await businessOverviewRead.read(db, READER, { start: '2026-11-02' })).toHaveProperty(
      'error'
    );
  });
});
