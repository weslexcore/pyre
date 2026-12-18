// Inventory: the row shape and the /api/admin/inventory response. Shared by
// the route and the /admin/inventory island (client-bundle-safe: no db/env
// imports). The schema lives in
// apps/supabase/migrations/20261026192124_inventory_simple_list.sql.

import type { PeopleNames } from '@/lib/sops/names';

export const INVENTORY_HREF = '/admin/inventory';
export const INVENTORY_API = '/api/admin/inventory';
export const INVENTORY_HISTORY_API = '/api/admin/inventory-history';

/** The list filtered to what needs re-ordering — where low-stock alerts link. */
export const REORDER_HREF = `${INVENTORY_HREF}?filter=reorder`;

export const STOCK_MODES = ['counted', 'running'] as const;
export type StockMode = (typeof STOCK_MODES)[number];

export const STOCK_MODE_LABELS: Record<StockMode, string> = {
  counted: 'A count on hand',
  running: 'What came in and went out',
};

export interface InventoryRow {
  id: string;
  name: string;
  /** Free-text grouping ("Cleaning"); null = uncategorised. */
  category: string | null;
  /** Cost of one unit, in cents. */
  unit_cost_cents: number | null;
  vendor: string | null;
  /** A URL to order from, or written instructions. */
  how_to_order: string | null;
  /** Where it's kept, shown when someone counts it. */
  location: string | null;
  /** How to count it, shown when someone presses its Due chip. */
  count_instructions: string | null;
  /** Count at least every this many studio days (1 = daily); null = no schedule. */
  count_every_days: number | null;
  last_counted_at: string | null;
  /** Email of whoever last set the stock number. */
  last_counted_by: string | null;
  /**
   * The approved agent suggestion the last count came from, when it was read
   * out of a shift note rather than typed here (lib/suggestions/kinds/
   * inventory-count); null for a count made by hand.
   */
  last_count_suggestion_id: string | null;
  /**
   * The approved agent suggestion that added this item (lib/suggestions/
   * kinds/inventory-create); null for an item added by hand.
   */
  created_suggestion_id?: string | null;
  in_stock: number;
  /** Flag for re-order at or below this; null = never. */
  reorder_at: number | null;
  /**
   * How shift notes report this item. 'counted': a number in a note is a
   * count on hand. 'running': a running tally (towels) — notes say what came
   * in and what went out, each applied to the stock as it stands at approval,
   * which may dip below zero between two approvals.
   */
  stock_mode: StockMode;
  /** false = set aside (seasonal, say): off the everyday list, never due or low. */
  active: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
  /**
   * Units used per day over the last USAGE_WINDOW_DAYS, from its history
   * (rules.usageOf). Worked out by GET/PATCH /api/admin/inventory, not a
   * column; null = not enough history yet.
   */
  usage_per_day?: number | null;
  /**
   * Where the last count was read from, when it came from an approved
   * suggestion: the shift note's label and link. Resolved by GET
   * /api/admin/inventory from last_count_suggestion_id, not a column; null
   * for a count made by hand.
   */
  last_count_origin?: InventoryOrigin | null;
  /**
   * How many are still to come on open orders (lib/inventory/orders
   * onOrderByItem). Worked out by GET/PATCH /api/admin/inventory, not a
   * column; 0 or absent = nothing on order.
   */
  on_order?: number;
}

/** A shift note (or other record) a count was read from, to link back to. */
export interface InventoryOrigin {
  label: string;
  href: string | null;
}

/** The list, opened on one item (highlighted, scrolled into view). */
export function inventoryItemHref(id: string): string {
  return `${INVENTORY_HREF}?item=${id}`;
}

/** The fields inventory:manage edits (In stock: anyone); the route stamps the rest. */
export type InventoryFields = Pick<
  InventoryRow,
  | 'name'
  | 'category'
  | 'unit_cost_cents'
  | 'vendor'
  | 'how_to_order'
  | 'location'
  | 'count_instructions'
  | 'count_every_days'
  | 'in_stock'
  | 'reorder_at'
  | 'stock_mode'
  | 'active'
>;

export interface InventoryResponse {
  items: InventoryRow[];
  /** Names for the last_counted_by emails. */
  people: PeopleNames;
  /**
   * inventory:manage (or an admin holding the page): edit every column, add,
   * and delete. Without it the viewer counts — sets In stock — and reads.
   */
  canManage: boolean;
}

/** One field's value before and after a change. */
export interface FieldChange {
  from: unknown;
  to: unknown;
}

/** A row of public.inventory_history: one change to an item. */
export interface InventoryHistoryEntry {
  id: string;
  item_id: string;
  /**
   * add: created; edit: changed (a count included); import: from the first
   * inventory; receive: a delivery on an order came in (or was taken back).
   */
  action: 'add' | 'edit' | 'import' | 'receive';
  /** Each field that changed; {} for a count that found the same number. */
  changes: Partial<Record<keyof InventoryFields, FieldChange>>;
  /** Stock on hand after the change. */
  in_stock: number;
  changed_by: string;
  changed_at: string;
  /** The approved agent suggestion behind this change (a count read from a shift note), if any. */
  suggestion_id: string | null;
  /** For a receive: the order the delivery was on. */
  purchase_order_id?: string | null;
}

export interface InventoryHistoryResponse {
  /** Newest first. */
  entries: InventoryHistoryEntry[];
  people: PeopleNames;
  /** The record each suggestion-made entry was read from, keyed by suggestion id. */
  origins: Record<string, InventoryOrigin>;
  /** More entries exist than were sent. */
  truncated: boolean;
}
