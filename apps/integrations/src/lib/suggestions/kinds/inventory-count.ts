// inventory.count: a new stock number for one inventory item, when a note
// says how much of something is left ("three rolls of trash bags left",
// "we're out of eucalyptus") — a set, applied even when it matches the
// record, since that is still a count and refreshes when it was last
// counted — or how much it moved ("used 52 towels", "got 10 in"), a change
// applied to the stock as it stands at approval. Applied the way a count on /admin/inventory
// is — the item's in_stock, a history row, the low-stock alert — except that
// the count is credited to the note's author at the time of the note, with
// the suggestion (and through it the note) stamped on the item and the
// history row, so the list can say who counted it and link where they said
// so. The approving admin is the suggestion's decider, not the counter.
//
// Only a set is a count. A change moves the stock and writes its history
// row, but nobody looked at the shelf, so "last counted" stays as it was.
// And on an item that keeps a running tally (stock_mode 'running': towels,
// counted in by the bag and pulled out as they are used) a change may take
// the stock below zero — the note that brought them in is still waiting to
// be approved. On any other item a change the stock cannot cover means the
// record is wrong: it is still filed (intake), and refused at approval until
// the stock covers it or the reviewer makes it a count.

import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyIfLow } from '@/lib/inventory/alerts';
import { recordChange } from '@/lib/inventory/history';
import { formatQuantity } from '@/lib/inventory/rules';
import { type InventoryRow, inventoryItemHref } from '@/lib/inventory/types';
import {
  formatStockChange,
  type InventoryCountPayload,
  PAYLOAD_PARSERS,
  stockAfterChange,
} from '../types';
import type { Applied, KindHandler } from './handler';

/** PostgREST hands numeric columns back as strings. */
function numeric(row: InventoryRow): InventoryRow {
  return {
    ...row,
    in_stock: Number(row.in_stock),
    reorder_at: row.reorder_at == null ? null : Number(row.reorder_at),
  };
}

async function loadItem(db: SupabaseClient, id: string): Promise<InventoryRow | null> {
  const { data } = await db.from('inventory').select('*').eq('id', id).maybeSingle();
  const row = data as InventoryRow | null;
  return row ? numeric(row) : null;
}

function appliedFor(item: Pick<InventoryRow, 'id' | 'name'>, inStock: number): Applied {
  return {
    resultType: 'inventory_item',
    resultId: item.id,
    label: `${item.name}: ${formatQuantity(inStock)} in stock`,
    href: inventoryItemHref(item.id),
  };
}

export const inventoryCount: KindHandler<'inventory.count'> = {
  parse: PAYLOAD_PARSERS['inventory.count'],

  async validate(db, payload) {
    const item = await loadItem(db, payload.itemId);
    if (!item) return { ok: false, status: 404, error: `No inventory item ${payload.itemId}` };
    if (!item.active) {
      return {
        ok: false,
        status: 422,
        error: `${item.name} is set aside (inactive); mark it active on /admin/inventory before counting it`,
      };
    }
    // A change lands on the stock as it stands now, so the total the admin
    // sees (and approves) is always against the current record.
    const running = item.stock_mode === 'running';
    // The item as it stands, for the admin reading the suggestion. Who
    // counted it (the note's author) is filled at intake and kept as sent.
    const filled = (inStock: number): InventoryCountPayload => ({
      ...payload,
      inStock,
      running,
      itemName: item.name,
      previousInStock: item.in_stock,
      reorderAt: item.reorder_at,
      lastCountedAt: item.last_counted_at,
      lastCountedBy: item.last_counted_by,
    });
    let inStock = payload.inStock;
    if (payload.change !== null) {
      const next = stockAfterChange(item.in_stock, payload.change, { allowNegative: running });
      if (next === null) {
        return {
          ok: false,
          status: 422,
          error: `${item.name} has ${formatQuantity(item.in_stock)} on record, so a change of ${formatStockChange(payload.change)} would go below zero; approve what came in first, or count it instead`,
          // Intake files it all the same, as it would read: the plus that
          // covers it may be waiting in another suggestion.
          detail: { belowZero: true, payload: filled(0) },
        };
      }
      inStock = next;
    }
    const value: InventoryCountPayload = {
      ...filled(inStock),
    };
    return { ok: true, payload: value, target: { type: 'inventory_item', id: item.id } };
  },

  async apply(db, payload, context) {
    const before = await loadItem(db, payload.itemId);
    if (!before) throw new Error('That inventory item no longer exists');

    // A retry after a crash finds the count the first attempt recorded.
    const { data: existing } = await db
      .from('inventory_history')
      .select('id')
      .eq('suggestion_id', context.suggestion.id)
      .maybeSingle();
    if (existing) {
      return appliedFor(before, payload.change === null ? payload.inStock : before.in_stock);
    }

    // The count is the note author's, at the note's time; a note the author
    // can't be read from (deleted since) falls back to the approving admin,
    // now.
    const countedBy = payload.countedBy ?? context.origin?.author ?? context.actor;
    const countedAtRaw = payload.countedAt ?? context.origin?.recordedAt ?? null;
    const countedAt =
      countedAtRaw && !Number.isNaN(Date.parse(countedAtRaw)) ? new Date(countedAtRaw) : new Date();

    // A change is taken off (or added to) the stock as it is this moment.
    const inStock =
      payload.change === null
        ? payload.inStock
        : stockAfterChange(before.in_stock, payload.change, {
            allowNegative: before.stock_mode === 'running',
          });
    if (inStock === null) {
      throw new Error(
        `${before.name} has ${formatQuantity(before.in_stock)} on record; a change of ${formatStockChange(payload.change ?? 0)} would go below zero`
      );
    }

    const { data, error } = await db
      .from('inventory')
      .update({
        in_stock: inStock,
        // Only a set is a look at the shelf: a change leaves who last
        // counted it, and when, as they were.
        ...(payload.change === null
          ? {
              last_counted_at: countedAt.toISOString(),
              last_counted_by: countedBy,
              last_count_suggestion_id: context.suggestion.id,
            }
          : {}),
      })
      .eq('id', before.id)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error('That inventory item no longer exists');
    const after = numeric(data as InventoryRow);

    await recordChange(db, {
      action: 'edit',
      before,
      after,
      email: countedBy,
      now: countedAt,
      suggestionId: context.suggestion.id,
    });
    await notifyIfLow(db, after, before.in_stock, after.in_stock, context.actor);
    return appliedFor(after, after.in_stock);
  },
};
