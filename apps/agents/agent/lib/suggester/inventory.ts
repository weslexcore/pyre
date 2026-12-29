// Which inventory items a note might be talking about, so "three rolls of
// trash bags left" can become an inventory.count on the right item (and a
// supply the list doesn't track can become an inventory.create). A term
// match over name, category, location and vendor, best matches first, with
// each item's stock on record and last count — the list is small enough to
// rank in memory. An item that keeps a running tally (towels: counted in by
// the bag, pulled out as they are used) says so with `running`, so the
// numbers a note gives for it are read as what came in and went out. Active items only: a set-aside item cannot be counted
// until someone brings it back. Read-only.

import { utcToEastern } from '@pyre/schedule-core';
import { getDb } from '../db';
import { siteUrl } from '../knowledge/urls';
import { scoreTerms, searchTerms } from './cards';

interface ItemRow {
  id: string;
  name: string;
  category: string | null;
  location: string | null;
  vendor: string | null;
  in_stock: number | string;
  reorder_at: number | string | null;
  count_every_days: number | null;
  last_counted_at: string | null;
  last_counted_by: string | null;
  stock_mode?: string | null;
}

/**
 * Name matches count double: an item's name is what it is. The name is also
 * matched with its punctuation squeezed out, so a code written either way
 * finds it: "R0630" and "0630" both find "Reagents — R-0630".
 */
export function scoreItem(
  item: Pick<ItemRow, 'name' | 'category' | 'location' | 'vendor'>,
  terms: string[]
): number {
  return scoreTerms(
    `${item.name} ${item.name.replace(/[^a-z0-9]+/gi, '')}`,
    [item.category, item.location, item.vendor].filter(Boolean).join(' '),
    terms
  );
}

/** How far back a running item's changes ride along in the context. */
export const RECENT_CHANGE_DAYS = 14;
/** At most this many of them per item, newest first. */
const RECENT_CHANGES_PER_ITEM = 20;

interface HistoryRow {
  item_id: string;
  changes: { in_stock?: { from?: unknown; to?: unknown } } | null;
  in_stock: number | string;
  changed_at: string;
}

/**
 * What was lately applied to each running item, newest first: the day, how
 * much the stock moved, and what it came to. A towel log is one page
 * photographed day after day, so the suggester needs to tell the entries
 * already recorded from the new ones. Rows that did not move the stock (a
 * renamed item) are left out.
 */
export function shapeRecentChanges(rows: readonly HistoryRow[]) {
  const out = new Map<string, { date: string; change: number; stockAfter: number }[]>();
  for (const row of rows) {
    const moved = row.changes?.in_stock;
    if (!moved) continue;
    const change = Math.round((Number(moved.to) - Number(moved.from)) * 100) / 100;
    if (!Number.isFinite(change) || change === 0) continue;
    const list = out.get(row.item_id) ?? [];
    if (list.length >= RECENT_CHANGES_PER_ITEM) continue;
    list.push({
      date: utcToEastern(row.changed_at).date,
      change,
      stockAfter: Number(row.in_stock),
    });
    out.set(row.item_id, list);
  }
  return out;
}

async function recentChangesFor(itemIds: string[]) {
  if (itemIds.length === 0) return shapeRecentChanges([]);
  const since = new Date(Date.now() - RECENT_CHANGE_DAYS * 86_400_000).toISOString();
  const { data, error } = await getDb()
    .from('inventory_history')
    .select('item_id, changes, in_stock, changed_at')
    .in('item_id', itemIds)
    .gte('changed_at', since)
    .order('changed_at', { ascending: false })
    .limit(500);
  // The list still reads without its history.
  if (error) return shapeRecentChanges([]);
  return shapeRecentChanges((data ?? []) as HistoryRow[]);
}

/** Up to this many active items, the whole list rides along in the opening context. */
export const CONTEXT_INVENTORY_LIMIT = 200;

/**
 * The whole active inventory for the opening context, so a note that counts
 * a shelf full of supplies is matched against the list in one read instead
 * of a search per line. Compact: what matching and counting need. Past
 * CONTEXT_INVENTORY_LIMIT items it says so, and find_inventory_items is the
 * way in.
 */
export async function inventoryForContext() {
  const db = getDb();
  const { data, error } = await db
    .from('inventory')
    .select('id, name, category, location, in_stock, reorder_at, last_counted_at, stock_mode')
    .eq('active', true)
    .order('category', { nullsFirst: false })
    .order('name')
    .limit(CONTEXT_INVENTORY_LIMIT + 1);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Pick<
    ItemRow,
    | 'id'
    | 'name'
    | 'category'
    | 'location'
    | 'in_stock'
    | 'reorder_at'
    | 'last_counted_at'
    | 'stock_mode'
  >[];
  if (rows.length > CONTEXT_INVENTORY_LIMIT) {
    return {
      complete: false as const,
      note: `The inventory has more than ${CONTEXT_INVENTORY_LIMIT} active items; find them with find_inventory_items.`,
    };
  }
  const recent = await recentChangesFor(
    rows.filter((item) => item.stock_mode === 'running').map((item) => item.id)
  );
  return {
    complete: true as const,
    items: rows.map((item) => ({
      itemId: item.id,
      name: item.name,
      ...(item.category ? { category: item.category } : {}),
      ...(item.location ? { location: item.location } : {}),
      inStock: Number(item.in_stock),
      ...(item.reorder_at == null ? {} : { reorderAt: Number(item.reorder_at) }),
      ...(item.last_counted_at ? { lastCounted: item.last_counted_at.slice(0, 10) } : {}),
      // A running tally: what came in and what went out, not a shelf count.
      ...(item.stock_mode === 'running'
        ? { running: true, recentChanges: recent.get(item.id) ?? [] }
        : {}),
    })),
  };
}

/** Open orders ride along in full up to this many lines; past it, the newest. */
export const CONTEXT_ORDER_LINE_LIMIT = 120;

/**
 * Every line still to come on an open order, so "the Uline box came" or
 * "50 towels delivered" can be marked in on the order it was waiting on
 * (inventory_order.receive) rather than added to stock as a bare change.
 * Compact: the line, its item, the order it is on, and how many are still
 * to come. Read-only.
 */
export async function openOrdersForContext() {
  const db = getDb();
  const { data: orders, error } = await db
    .from('inventory_purchase_orders')
    .select('id, vendor, reference, ordered_on, expected_on, status')
    .in('status', ['ordered', 'partial'])
    .order('ordered_on', { ascending: false })
    .limit(100);
  if (error) throw new Error(error.message);
  const orderRows = (orders ?? []) as {
    id: string;
    vendor: string | null;
    reference: string | null;
    ordered_on: string;
    expected_on: string | null;
  }[];
  if (orderRows.length === 0) return [];
  const { data: lines, error: lineError } = await db
    .from('inventory_purchase_order_lines')
    .select('id, order_id, item_id, item_name, quantity, received_quantity, cancelled')
    .in(
      'order_id',
      orderRows.map((o) => o.id)
    )
    .eq('cancelled', false)
    .order('position');
  if (lineError) throw new Error(lineError.message);
  const byOrder = new Map(orderRows.map((o) => [o.id, o]));
  return ((lines ?? []) as {
    id: string;
    order_id: string;
    item_id: string | null;
    item_name: string;
    quantity: number | string;
    received_quantity: number | string;
  }[])
    .filter((l) => Number(l.received_quantity) < Number(l.quantity))
    .slice(0, CONTEXT_ORDER_LINE_LIMIT)
    .map((l) => {
      const order = byOrder.get(l.order_id);
      return {
        lineId: l.id,
        itemId: l.item_id,
        item: l.item_name,
        // Not an item on the list (a new fire pit): receiving it marks the order only.
        ...(l.item_id ? {} : { notStocked: true }),
        ordered: Number(l.quantity),
        stillToCome: Number(l.quantity) - Number(l.received_quantity),
        order: [order?.vendor, order?.reference ? `#${order.reference}` : null]
          .filter(Boolean)
          .join(' ') || `order of ${order?.ordered_on ?? ''}`,
        orderedOn: order?.ordered_on ?? null,
        ...(order?.expected_on ? { expected: order.expected_on } : {}),
      };
    });
}

export async function findInventoryItems(input: { query: string; limit?: number }) {
  const terms = searchTerms(input.query);
  if (terms.length === 0) return { items: [], note: 'Search with a few key words (3+ letters).' };

  const db = getDb();
  const { data, error } = await db
    .from('inventory')
    .select(
      'id, name, category, location, vendor, in_stock, reorder_at, count_every_days, last_counted_at, last_counted_by, stock_mode'
    )
    .eq('active', true)
    .order('name');
  if (error) throw new Error(error.message);

  const ranked = ((data ?? []) as ItemRow[])
    .map((item) => ({ item, score: scoreItem(item, terms) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
    .slice(0, input.limit ?? 8);

  const counters = [
    ...new Set(ranked.map(({ item }) => item.last_counted_by).filter((e): e is string => !!e)),
  ];
  const { data: staff } = counters.length
    ? await db.from('staff').select('email, display_name').in('email', counters)
    : { data: [] };
  const recent = await recentChangesFor(
    ranked.filter(({ item }) => item.stock_mode === 'running').map(({ item }) => item.id)
  );
  const names = new Map(
    ((staff ?? []) as { email: string | null; display_name: string | null }[])
      .filter((s) => s.email)
      .map((s) => [String(s.email).toLowerCase(), s.display_name ?? ''])
  );

  return {
    items: ranked.map(({ item }) => ({
      itemId: item.id,
      name: item.name,
      category: item.category,
      location: item.location,
      inStock: Number(item.in_stock),
      reorderAt: item.reorder_at == null ? null : Number(item.reorder_at),
      countEveryDays: item.count_every_days,
      lastCountedAt: item.last_counted_at,
      lastCountedBy: item.last_counted_by
        ? names.get(item.last_counted_by.toLowerCase()) || item.last_counted_by
        : null,
      ...(item.stock_mode === 'running'
        ? { running: true, recentChanges: recent.get(item.id) ?? [] }
        : {}),
      url: siteUrl(`/admin/inventory?item=${item.id}`),
    })),
    ...(ranked.length === 0
      ? {
          note: 'No active inventory item matches. Search once more with another name for it; if the list still has nothing like it and the note gives something worth tracking (a supply the studio keeps and re-orders), propose an inventory.create for it. Never invent a number.',
        }
      : {}),
  };
}
