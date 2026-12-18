import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { checkAssignees, intakeSuggestions } from './intake';

/** A staff table with these active emails, answering select().eq().in(). */
function rosterDb(active: string[]): SupabaseClient {
  const query = {
    select: () => query,
    eq: () => query,
    in: (_column: string, wanted: string[]) =>
      Promise.resolve({
        data: active.filter((e) => wanted.includes(e)).map((email) => ({ email })),
        error: null,
      }),
  };
  return { from: () => query } as unknown as SupabaseClient;
}

describe('checkAssignees', () => {
  const db = rosterDb(['sam@pyre.test', 'maya@pyre.test']);

  it('leaves the board default when the agent names nobody', async () => {
    expect(await checkAssignees(db, undefined)).toEqual({ ok: true, emails: [] });
  });

  it('keeps people on the active roster, lowercased and once each', async () => {
    expect(await checkAssignees(db, [' Sam@Pyre.test', 'sam@pyre.test', 'maya@pyre.test'])).toEqual(
      {
        ok: true,
        emails: ['sam@pyre.test', 'maya@pyre.test'],
      }
    );
  });

  it('refuses anyone not on the roster, naming them', async () => {
    const result = await checkAssignees(db, ['sam@pyre.test', 'owner@pyresauna.com']);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error).toContain('owner@pyresauna.com');
  });

  it('refuses something that is not a list of emails', async () => {
    expect((await checkAssignees(db, 'sam@pyre.test')).ok).toBe(false);
  });
});

const ACCEPTED = '11111111-1111-4111-8111-111111111111';
const BACKUP = '22222222-2222-4222-8222-222222222222';

/** An inventory table holding these items, answering select().eq('id').maybeSingle(). */
function inventoryDb(
  items: { id: string; name: string; in_stock: number; stock_mode?: string }[]
): SupabaseClient {
  return {
    from: () => {
      let wanted = '';
      const query = {
        select: () => query,
        eq: (_column: string, id: string) => {
          wanted = id;
          return query;
        },
        maybeSingle: () => {
          const item = items.find((i) => i.id === wanted);
          return Promise.resolve({
            data: item
              ? {
                  ...item,
                  active: true,
                  reorder_at: null,
                  last_counted_at: null,
                  last_counted_by: null,
                }
              : null,
            error: null,
          });
        },
      };
      return query;
    },
  } as unknown as SupabaseClient;
}

describe('intakeSuggestions, inventory order', () => {
  // "328 accepted towels, 10 backup … 54 dirty towels", with 385 accepted on record.
  const db = inventoryDb([
    { id: ACCEPTED, name: 'Towels accepted', in_stock: 385 },
    { id: BACKUP, name: 'Towels backup', in_stock: 0 },
  ]);
  const count = (itemId: string, payload: Record<string, unknown>) => ({
    kind: 'inventory.count',
    payload: { itemId, ...payload },
  });

  it('stores the counts first and takes the used towels off the count, not the record', async () => {
    const result = await intakeSuggestions(db, [
      count(ACCEPTED, { change: -54 }),
      count(ACCEPTED, { inStock: 328 }),
      count(BACKUP, { inStock: 10 }),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      result.suggestions.map((s) => {
        const p = s.payload as { itemId: string; inStock: number; change: number | null };
        return [p.itemId, p.inStock, p.change];
      })
    ).toEqual([
      [ACCEPTED, 328, null],
      [BACKUP, 10, null],
      [ACCEPTED, 274, -54],
    ]);
    expect((result.suggestions[2].payload as { previousInStock: number }).previousInStock).toBe(
      328
    );
  });

  const stored = (result: Awaited<ReturnType<typeof intakeSuggestions>>) =>
    result.ok
      ? result.suggestions.map((s) => {
          const p = s.payload as {
            itemId: string;
            inStock: number;
            change: number | null;
            previousInStock: number | null;
          };
          return [p.itemId, p.inStock, p.change, p.previousInStock];
        })
      : result.error;

  it('files a change the count earlier in the run cannot cover, held at zero', async () => {
    const result = await intakeSuggestions(db, [
      count(BACKUP, { inStock: 10 }),
      count(BACKUP, { change: -11 }),
    ]);
    expect(stored(result)).toEqual([
      [BACKUP, 10, null, 0],
      [BACKUP, 0, -11, 10],
    ]);
  });

  it('files a minus the stock on record cannot cover rather than losing it', async () => {
    // 0 backup towels on record; the note that brought some in is not approved yet.
    const result = await intakeSuggestions(db, [count(BACKUP, { change: -10 })]);
    expect(stored(result)).toEqual([[BACKUP, 0, -10, 0]]);
    expect(result.ok && result.suggestions[0].target).toEqual({
      type: 'inventory_item',
      id: BACKUP,
    });
  });

  it('lets a running tally go below zero, in one run and across the record', async () => {
    const running = inventoryDb([
      { id: ACCEPTED, name: 'Towels accepted', in_stock: 10, stock_mode: 'running' },
    ]);
    expect(stored(await intakeSuggestions(running, [count(ACCEPTED, { change: -60 })]))).toEqual([
      [ACCEPTED, -50, -60, 10],
    ]);
    // 250 accepted and 60 used in one note: the plus lands first.
    expect(
      stored(
        await intakeSuggestions(running, [
          count(ACCEPTED, { change: -60 }),
          count(ACCEPTED, { change: 250 }),
        ])
      )
    ).toEqual([
      [ACCEPTED, 260, 250, 10],
      [ACCEPTED, 200, -60, 260],
    ]);
  });
});
