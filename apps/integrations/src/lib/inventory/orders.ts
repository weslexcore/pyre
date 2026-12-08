// Inventory orders: what was ordered from a vendor and what of it has
// arrived. The row shapes, the request bodies the routes take (checked
// here), and the rules for where an order stands. Pure and client-bundle-
// safe: shared by /api/admin/inventory-orders, the receipts route, the
// /admin/inventory/orders island, the delivery suggestion and Pyre Agent.
// The schema is apps/supabase/migrations/20261204155418_inventory_purchase_orders.sql;
// orderStatus() mirrors its inventory_po_refresh_status().

import { isUuid } from '@/lib/http/json';
import { formatCents, formatQuantity, MAX_QUANTITY, parseQuantity } from './rules';
import { INVENTORY_HREF } from './types';

export const INVENTORY_ORDERS_HREF = `${INVENTORY_HREF}/orders`;
export const INVENTORY_ORDERS_API = '/api/admin/inventory-orders';
export const INVENTORY_RECEIPTS_API = '/api/admin/inventory-order-receipts';

/** The orders page, opened on one order. */
export function orderHref(id: string): string {
  return `${INVENTORY_ORDERS_HREF}?order=${id}`;
}

export const ORDER_STATUSES = ['ordered', 'partial', 'received', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  ordered: 'On order',
  partial: 'Partly delivered',
  received: 'Delivered',
  cancelled: 'Cancelled',
};

/** Still waiting on something. */
export function isOpenStatus(status: OrderStatus): boolean {
  return status === 'ordered' || status === 'partial';
}

export const ORDER_LIMITS = {
  vendor: 120,
  reference: 200,
  note: 2000,
  itemName: 120,
  lines: 60,
  costCents: 10_000_000,
} as const;

export interface OrderReceipt {
  id: string;
  line_id: string;
  quantity: number;
  received_by: string;
  received_at: string;
  /** The approved shift-note suggestion it was read from, if any. */
  suggestion_id: string | null;
}

export interface OrderLine {
  id: string;
  order_id: string;
  /** Null once the item is deleted from the list. */
  item_id: string | null;
  item_name: string;
  quantity: number;
  unit_cost_cents: number | null;
  received_quantity: number;
  cancelled: boolean;
  position: number;
  /** Oldest first. */
  receipts: OrderReceipt[];
}

export interface Order {
  id: string;
  vendor: string | null;
  reference: string | null;
  note: string | null;
  /** YYYY-MM-DD. */
  ordered_on: string;
  /** YYYY-MM-DD, or null. */
  expected_on: string | null;
  status: OrderStatus;
  created_by: string;
  created_at: string;
  updated_at: string;
  lines: OrderLine[];
}

export interface OrdersResponse {
  orders: Order[];
  people: Record<string, string>;
  /** inventory:manage: place, change, cancel and delete orders. Everyone with the page receives. */
  canManage: boolean;
}

// ---------------------------------------------------------------------------
// Where a line and an order stand
// ---------------------------------------------------------------------------

export type LineState = 'waiting' | 'partial' | 'received' | 'cancelled';

/** How many are still to come on a line (0 once cancelled or all in). */
export function lineRemaining(
  line: Pick<OrderLine, 'quantity' | 'received_quantity' | 'cancelled'>
) {
  if (line.cancelled) return 0;
  return Math.max(round2(line.quantity - line.received_quantity), 0);
}

export function lineState(
  line: Pick<OrderLine, 'quantity' | 'received_quantity' | 'cancelled'>
): LineState {
  if (line.received_quantity >= line.quantity) return 'received';
  if (line.cancelled) return 'cancelled';
  return line.received_quantity > 0 ? 'partial' : 'waiting';
}

/** An order's status from its lines — the same rule the database keeps. */
export function orderStatus(
  lines: readonly Pick<OrderLine, 'quantity' | 'received_quantity' | 'cancelled'>[]
): OrderStatus {
  const anyReceived = lines.some((l) => l.received_quantity > 0);
  const done = lines.filter((l) => l.cancelled || l.received_quantity >= l.quantity).length;
  if (lines.length > 0 && done === lines.length) return anyReceived ? 'received' : 'cancelled';
  return anyReceived ? 'partial' : 'ordered';
}

/** The order's value at its line costs, in cents; null when no line has a cost. */
export function orderTotalCents(order: Pick<Order, 'lines'>): number | null {
  const costed = order.lines.filter((l) => l.unit_cost_cents != null && !l.cancelled);
  if (costed.length === 0) return null;
  return Math.round(costed.reduce((sum, l) => sum + (l.unit_cost_cents as number) * l.quantity, 0));
}

/** "Uline #A-1234", "Uline", "#A-1234" or "Order of Dec 4". */
export function orderLabel(order: Pick<Order, 'vendor' | 'reference' | 'ordered_on'>): string {
  const ref =
    order.reference && !/^https?:\/\//i.test(order.reference)
      ? `#${order.reference.replace(/^#/, '')}`
      : '';
  const label = [order.vendor, ref].filter(Boolean).join(' ');
  if (label) return label;
  const d = new Date(`${order.ordered_on}T12:00:00Z`);
  return `Order of ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
}

/** "12 of 50 in" / "50 in" / "cancelled (12 of 50 in)". */
export function lineProgress(
  line: Pick<OrderLine, 'quantity' | 'received_quantity' | 'cancelled'>
): string {
  const got = formatQuantity(line.received_quantity);
  const of = formatQuantity(line.quantity);
  if (line.received_quantity >= line.quantity) return `${got} in`;
  if (line.cancelled)
    return line.received_quantity > 0 ? `cancelled (${got} of ${of} in)` : 'cancelled';
  return `${got} of ${of} in`;
}

/** What is still on its way per item, across open orders, keyed by item id. */
export function onOrderByItem(
  orders: readonly Pick<Order, 'status' | 'lines'>[]
): Map<string, number> {
  const out = new Map<string, number>();
  for (const order of orders) {
    if (!isOpenStatus(order.status)) continue;
    for (const line of order.lines) {
      const left = lineRemaining(line);
      if (!line.item_id || left <= 0) continue;
      out.set(line.item_id, round2((out.get(line.item_id) ?? 0) + left));
    }
  }
  return out;
}

/** One line of an order, as a sentence: "50 Towels ($1.20 each), 20 in". */
export function describeLine(line: OrderLine): string {
  const cost = line.unit_cost_cents == null ? '' : ` (${formatCents(line.unit_cost_cents)} each)`;
  return `${formatQuantity(line.quantity)} ${line.item_name}${cost}, ${lineProgress(line)}`;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

function fail<T>(error: string): Parsed<T> {
  return { ok: false, error };
}

function isYmd(value: unknown): value is string {
  return typeof value === 'string' && YMD_RE.test(value) && !Number.isNaN(Date.parse(value));
}

/** Optional text: trimmed, null when blank, an Error when too long or not text. */
function optionalText(raw: unknown, max: number, label: string): string | null | Error {
  if (raw == null) return null;
  if (typeof raw !== 'string') return new Error(`${label} must be text`);
  const s = raw.trim();
  if (s.length > max) return new Error(`${label} must be at most ${max} characters`);
  return s || null;
}

/** A positive quantity, up to MAX_QUANTITY. */
function positiveQuantity(raw: unknown): number | null {
  const n = parseQuantity(raw);
  return n !== null && n > 0 ? n : null;
}

function costCents(raw: unknown): number | null | Error {
  if (raw == null || raw === '') return null;
  if (!Number.isInteger(raw) || (raw as number) < 0 || (raw as number) > ORDER_LIMITS.costCents) {
    return new Error('unitCostCents must be a whole number of cents');
  }
  return raw as number;
}

/** The order's own fields, as a POST or PATCH body gives them (camelCase). */
export interface OrderFieldsInput {
  vendor?: string | null;
  reference?: string | null;
  note?: string | null;
  orderedOn?: string;
  expectedOn?: string | null;
}

/**
 * A line to add: an item on the list (itemId), whose stock a delivery adds
 * to, or something the list does not count — a new fire pit, a replacement
 * part — named on the line (name, no itemId), tracked on the order only.
 */
export interface NewLineInput {
  itemId: string | null;
  /** What it is, for a line not on the list; ignored when itemId is given. */
  name?: string;
  quantity: number;
  unitCostCents: number | null;
}

export interface OrderCreateInput extends OrderFieldsInput {
  lines: NewLineInput[];
}

export interface LineUpdateInput {
  id: string;
  quantity?: number;
  unitCostCents?: number | null;
  cancelled?: boolean;
}

export interface OrderPatchInput extends OrderFieldsInput {
  /** Cancel every line not yet fully received. */
  cancel?: boolean;
  addLines?: NewLineInput[];
  updateLines?: LineUpdateInput[];
  /** Lines to delete; one something arrived on can only be cancelled. */
  removeLines?: string[];
}

function parseFields(o: Record<string, unknown>, partial: boolean): Parsed<OrderFieldsInput> {
  const out: OrderFieldsInput = {};
  const has = (key: string) => !partial || key in o;
  for (const [key, max, label] of [
    ['vendor', ORDER_LIMITS.vendor, 'Vendor'],
    ['reference', ORDER_LIMITS.reference, 'Reference'],
    ['note', ORDER_LIMITS.note, 'Note'],
  ] as const) {
    if (!has(key)) continue;
    const value = optionalText(o[key], max, label);
    if (value instanceof Error) return fail(value.message);
    out[key] = value;
  }
  if ('orderedOn' in o && o.orderedOn != null && o.orderedOn !== '') {
    if (!isYmd(o.orderedOn)) return fail('orderedOn must be a YYYY-MM-DD date');
    out.orderedOn = o.orderedOn;
  }
  if (has('expectedOn')) {
    const raw = o.expectedOn;
    if (raw == null || raw === '') out.expectedOn = null;
    else if (!isYmd(raw)) return fail('expectedOn must be a YYYY-MM-DD date');
    else out.expectedOn = raw;
  }
  return { ok: true, value: out };
}

function parseNewLines(raw: unknown, label: string): Parsed<NewLineInput[]> {
  if (!Array.isArray(raw)) return fail(`${label} must be a list of { itemId, quantity }`);
  if (raw.length > ORDER_LIMITS.lines)
    return fail(`An order has at most ${ORDER_LIMITS.lines} lines`);
  const lines: NewLineInput[] = [];
  for (const [i, entry] of raw.entries()) {
    const o = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
    if (!o) return fail(`${label}[${i}] must be { itemId, quantity } or { name, quantity }`);
    let itemId: string | null = null;
    let name: string | undefined;
    if (o.itemId != null && o.itemId !== '') {
      if (!isUuid(o.itemId)) return fail(`${label}[${i}].itemId must be an inventory item id`);
      itemId = o.itemId;
    } else {
      name = typeof o.name === 'string' ? o.name.trim().replace(/\s+/g, ' ') : '';
      if (!name) {
        return fail(
          `${label}[${i}] needs an itemId from the list, or a name for something the list does not track`
        );
      }
      if (name.length > ORDER_LIMITS.itemName) {
        return fail(`${label}[${i}].name is at most ${ORDER_LIMITS.itemName} characters`);
      }
    }
    const quantity = positiveQuantity(o.quantity);
    if (quantity === null) {
      return fail(`${label}[${i}].quantity must be a number from more than 0 to ${MAX_QUANTITY}`);
    }
    const cost = costCents(o.unitCostCents);
    if (cost instanceof Error) return fail(`${label}[${i}]: ${cost.message}`);
    lines.push(
      itemId
        ? { itemId, quantity, unitCostCents: cost }
        : { itemId, name, quantity, unitCostCents: cost }
    );
  }
  return { ok: true, value: lines };
}

/** A new order: its fields and at least one line. */
export function parseOrderCreate(body: Record<string, unknown>): Parsed<OrderCreateInput> {
  const fields = parseFields(body, false);
  if (!fields.ok) return fields;
  const lines = parseNewLines(body.lines, 'lines');
  if (!lines.ok) return lines;
  if (lines.value.length === 0) return fail('Add at least one item to the order');
  const ids = new Set<string>();
  for (const line of lines.value) {
    if (!line.itemId) continue;
    if (ids.has(line.itemId))
      return fail('Each item goes on an order once; add to its quantity instead');
    ids.add(line.itemId);
  }
  return { ok: true, value: { ...fields.value, lines: lines.value } };
}

/** A change to an order: only the keys given change. */
export function parseOrderPatch(body: Record<string, unknown>): Parsed<OrderPatchInput> {
  const fields = parseFields(body, true);
  if (!fields.ok) return fields;
  const out: OrderPatchInput = { ...fields.value };
  if ('cancel' in body) {
    if (body.cancel !== true) return fail('cancel must be true (to cancel what has not arrived)');
    out.cancel = true;
  }
  if (body.addLines !== undefined) {
    const lines = parseNewLines(body.addLines, 'addLines');
    if (!lines.ok) return lines;
    out.addLines = lines.value;
  }
  if (body.updateLines !== undefined) {
    if (!Array.isArray(body.updateLines)) return fail('updateLines must be a list of { id, ... }');
    const updates: LineUpdateInput[] = [];
    for (const [i, entry] of body.updateLines.entries()) {
      const o = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
      if (!o || !isUuid(o.id)) return fail(`updateLines[${i}].id must be an order line id`);
      const update: LineUpdateInput = { id: o.id };
      if (o.quantity !== undefined) {
        const quantity = positiveQuantity(o.quantity);
        if (quantity === null) return fail(`updateLines[${i}].quantity must be more than 0`);
        update.quantity = quantity;
      }
      if (o.unitCostCents !== undefined) {
        const cost = costCents(o.unitCostCents);
        if (cost instanceof Error) return fail(`updateLines[${i}]: ${cost.message}`);
        update.unitCostCents = cost;
      }
      if (o.cancelled !== undefined) {
        if (typeof o.cancelled !== 'boolean')
          return fail(`updateLines[${i}].cancelled must be true or false`);
        update.cancelled = o.cancelled;
      }
      if (Object.keys(update).length === 1) return fail(`updateLines[${i}] changes nothing`);
      updates.push(update);
    }
    out.updateLines = updates;
  }
  if (body.removeLines !== undefined) {
    if (!Array.isArray(body.removeLines) || !body.removeLines.every(isUuid)) {
      return fail('removeLines must be a list of order line ids');
    }
    out.removeLines = body.removeLines as string[];
  }
  if (Object.keys(out).length === 0) return fail('Nothing to change');
  return { ok: true, value: out };
}

export interface ReceiptInput {
  lineId: string;
  /** Null: everything still to come on the line. */
  quantity: number | null;
}

/**
 * What arrived: `{ receipts: [{ lineId, quantity? }] }`, or `{ orderId }`
 * for everything still to come on every open line of an order.
 */
export function parseReceipts(
  body: Record<string, unknown>
): Parsed<{ orderId: string | null; receipts: ReceiptInput[] }> {
  if (body.receipts === undefined) {
    if (!isUuid(body.orderId))
      return fail('Give receipts: [{ lineId, quantity }], or orderId for all of it');
    return { ok: true, value: { orderId: body.orderId, receipts: [] } };
  }
  if (!Array.isArray(body.receipts) || body.receipts.length === 0) {
    return fail('receipts must list at least one { lineId, quantity }');
  }
  if (body.receipts.length > ORDER_LIMITS.lines) return fail('Too many receipts at once');
  const receipts: ReceiptInput[] = [];
  for (const [i, entry] of body.receipts.entries()) {
    const o = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
    if (!o || !isUuid(o.lineId)) return fail(`receipts[${i}].lineId must be an order line id`);
    let quantity: number | null = null;
    if (o.quantity !== undefined && o.quantity !== null && o.quantity !== '') {
      quantity = positiveQuantity(o.quantity);
      if (quantity === null) return fail(`receipts[${i}].quantity must be more than 0`);
    }
    receipts.push({ lineId: o.lineId, quantity });
  }
  return {
    ok: true,
    value: { orderId: isUuid(body.orderId) ? body.orderId : null, receipts },
  };
}
