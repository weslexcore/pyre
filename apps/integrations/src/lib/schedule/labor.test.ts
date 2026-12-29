// What a day's staffing cost, as the business numbers show it.
import type { SupabaseClient } from '@supabase/supabase-js';
import { expect, it, vi } from 'vitest';

vi.mock('./pay-rules', () => ({ loadPayRules: async () => ({ overtime: null, days: {} }) }));

const { computeDailyLabor } = await import('./labor');

const DAY = '2026-08-19';
const shift = (id: string, more = {}) => ({
  id,
  shift_date: DAY,
  starts_at: '10:00:00',
  ends_at: '14:00:00',
  status: 'active',
  is_draft: false,
  ...more,
});
const on = (shift_id: string, staff_id: string, more = {}) => ({
  id: `${shift_id}-${staff_id}`,
  shift_id,
  staff_id,
  starts_at: '10:00:00',
  ends_at: '14:00:00',
  is_draft: false,
  ...more,
});

/** A stand-in for the three reads, honouring the filters the code asks for. */
function database(tables: Record<string, Record<string, unknown>[]>) {
  return {
    from: (table: string) => {
      let rows = tables[table];
      const query = {
        select: () => query,
        order: () => query,
        gte: () => query,
        lte: () => query,
        eq: (column: string, value: unknown) => {
          rows = rows.filter((row) => row[column] === value);
          return query;
        },
        in: (column: string, values: unknown[]) => {
          rows = rows.filter((row) => values.includes(row[column]));
          return query;
        },
        // biome-ignore lint/suspicious/noThenProperty: Supabase queries are awaited.
        then: (resolve: (result: unknown) => void) => resolve({ data: rows, error: null }),
      };
      return query;
    },
  } as unknown as SupabaseClient;
}

const staff = [
  { id: 'sam', pay_rate: 20, is_founder: false },
  { id: 'kai', pay_rate: 25, is_founder: false },
];

it('counts the hours people were on, at their own rate', async () => {
  const [day] = await computeDailyLabor(
    database({
      staff,
      shifts: [shift('a')],
      shift_assignments: [on('a', 'sam'), on('a', 'kai', { ends_at: '12:00:00' })],
    }),
    DAY,
    DAY
  );
  expect(day).toMatchObject({ date: DAY, cost: 4 * 20 + 2 * 25, paidHours: 6 });
});

it('pays nobody for a shift that was called off, or a draft', async () => {
  const [day] = await computeDailyLabor(
    database({
      staff,
      shifts: [shift('a'), shift('off', { status: 'cancelled' }), shift('d', { is_draft: true })],
      shift_assignments: [
        on('a', 'sam'),
        on('off', 'kai'),
        on('d', 'kai'),
        on('a', 'kai', { is_draft: true }),
      ],
    }),
    DAY,
    DAY
  );
  expect(day).toMatchObject({ cost: 80, paidHours: 4 });
});
