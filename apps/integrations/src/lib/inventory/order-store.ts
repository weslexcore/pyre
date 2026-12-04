// Inventory orders on the database: loading them with their lines and
// receipts, placing and changing them, and receiving deliveries through the
// inventory_po_receive / inventory_po_undo_receipt functions (which post the
// stock and the history row in the same transaction). Shared by the routes,
// the delivery suggestion and Pyre Agent's reads. Server-only.

import { todayEastern } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { json } from '@/lib/http/json';
import {
  lineRemaining,
  type NewLineInput,
  ORDER_LIMITS,
  type Order,
  type OrderCreateInput,
  type OrderLine,
  type OrderPatchInput,
  type OrderReceipt,
  type OrderStatus,
  onOrderByItem,
  type ReceiptInput,
} from './orders';
import { formatQuantity } from './rules';

/** A refusal the person can act on (400/404/409/422), as opposed to a crash. */
export class OrderError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 422 = 422
  ) {
    super(message);
  }
}

/** The route response for a failure: the refusal as is, anything else logged as a 500. */
export function orderFailure(e: unknown): Response {
  if (e instanceof OrderError) return json({ error: e.message }, e.status);
  console.error('[inventory-orders]', e);
  return json({ error: e instanceof Error ? e.message : 'Something went wrong' }, 500);
}

type Row = Record<string, unknown>;

const num = (v: unknown) => Number(v);

function lineFrom(row: Row, receipts: OrderReceipt[]): OrderLine {
  return {
    id: String(row.id),
    order_id: String(row.order_id),
    item_id: (row.item_id as string | null) ?? null,
    item_name: String(row.item_name),
    quantity: num(row.quantity),
    unit_cost_cents: row.unit_cost_cents == null ? null : num(row.unit_cost_cents),
    received_quantity: num(row.received_quantity),
    cancelled: row.cancelled === true,
    position: num(row.position ?? 0),
    receipts,
  };
}

export interface OrderQuery {
  /** open = ordered or partial. */
  status?: OrderStatus | 'open' | 'all';
  ids?: string[];
  /** Orders with a line on this item. */
  itemId?: string;
  /** Newest first, at most this many (default 200). */
  limit?: number;
}

/** Orders with their lines (in order) and receipts (oldest first), newest order first. */
export async function loadOrders(db: SupabaseClient, query: OrderQuery = {}): Promise<Order[]> {
  let q = db
    .from('inventory_purchase_orders')
    .select('*')
    .order('ordered_on', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(Math.min(Math.max(query.limit ?? 200, 1), 500));
  if (query.status === 'open') q = q.in('status', ['ordered', 'partial']);
  else if (query.status && query.status !== 'all') q = q.eq('status', query.status);
  if (query.ids)
    q = q.in('id', query.ids.length ? query.ids : ['00000000-0000-0000-0000-000000000000']);
  if (query.itemId) {
    const { data, error } = await db
      .from('inventory_purchase_order_lines')
      .select('order_id')
      .eq('item_id', query.itemId);
    if (error) throw new Error(error.message);
    const ids = [...new Set(((data ?? []) as Row[]).map((r) => String(r.order_id)))];
    if (ids.length === 0) return [];
    q = q.in('id', ids);
  }
  const { data: orderRows, error } = await q;
  if (error) throw new Error(error.message);
  const orders = (orderRows ?? []) as Row[];
  if (orders.length === 0) return [];

  const { data: lineRows, error: lineError } = await db
    .from('inventory_purchase_order_lines')
    .select('*')
    .in(
      'order_id',
      orders.map((o) => o.id)
    )
    .order('position')
    .order('created_at');
  if (lineError) throw new Error(lineError.message);
  const lines = (lineRows ?? []) as Row[];

  const receiptsByLine = new Map<string, OrderReceipt[]>();
  if (lines.length > 0) {
    const { data: receiptRows, error: receiptError } = await db
      .from('inventory_purchase_order_receipts')
      .select('id, line_id, quantity, received_by, received_at, suggestion_id')
      .in(
        'line_id',
        lines.map((l) => l.id)
      )
      .order('received_at');
    if (receiptError) throw new Error(receiptError.message);
    for (const r of (receiptRows ?? []) as Row[]) {
      const list = receiptsByLine.get(String(r.line_id)) ?? [];
      list.push({
        id: String(r.id),
        line_id: String(r.line_id),
        quantity: num(r.quantity),
        received_by: String(r.received_by),
        received_at: String(r.received_at),
        suggestion_id: (r.suggestion_id as string | null) ?? null,
      });
      receiptsByLine.set(String(r.line_id), list);
    }
  }

  return orders.map((o) => ({
    id: String(o.id),
    vendor: (o.vendor as string | null) ?? null,
    reference: (o.reference as string | null) ?? null,
    note: (o.note as string | null) ?? null,
    ordered_on: String(o.ordered_on),
    expected_on: (o.expected_on as string | null) ?? null,
    status: o.status as OrderStatus,
    created_by: String(o.created_by),
    created_at: String(o.created_at),
    updated_at: String(o.updated_at),
    lines: lines
      .filter((l) => l.order_id === o.id)
      .map((l) => lineFrom(l, receiptsByLine.get(String(l.id)) ?? [])),
  }));
}

/** What is still to come on open orders, per item (`itemId` limits it to one). */
export async function onOrder(db: SupabaseClient, itemId?: string): Promise<Map<string, number>> {
  try {
    return onOrderByItem(await loadOrders(db, { status: 'open', itemId, limit: 500 }));
  } catch (e) {
    // Best-effort: the list still loads without it.
    console.error('[inventory-orders] could not read what is on order', e);
    return new Map();
  }
}

export async function loadOrder(db: SupabaseClient, id: string): Promise<Order | null> {
  return (await loadOrders(db, { ids: [id], status: 'all' }))[0] ?? null;
}

/** The order a line is on, and the line. */
export async function loadLine(
  db: SupabaseClient,
  lineId: string
): Promise<{ order: Order; line: OrderLine } | null> {
  const { data } = await db
    .from('inventory_purchase_order_lines')
    .select('order_id')
    .eq('id', lineId)
    .maybeSingle();
  if (!data) return null;
  const order = await loadOrder(db, String((data as Row).order_id));
  const line = order?.lines.find((l) => l.id === lineId);
  return order && line ? { order, line } : null;
}

/** Every email an order names (placed it, received on it), for the people map. */
export function orderEmails(orders: readonly Order[]): string[] {
  const out = new Set<string>();
  for (const o of orders) {
    out.add(o.created_by);
    for (const l of o.lines) for (const r of l.receipts) out.add(r.received_by);
  }
  return [...out];
}

// ---------------------------------------------------------------------------
// Placing and changing
// ---------------------------------------------------------------------------

interface ItemFacts {
  id: string;
  name: string;
  unit_cost_cents: number | null;
  vendor: string | null;
}

async function loadItems(db: SupabaseClient, ids: string[]): Promise<Map<string, ItemFacts>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await db
    .from('inventory')
    .select('id, name, unit_cost_cents, vendor')
    .in('id', ids);
  if (error) throw new Error(error.message);
  return new Map(((data ?? []) as ItemFacts[]).map((i) => [i.id, i]));
}

/** The inventory items among new lines (the rest are not on the list). */
function listedIds(lines: NewLineInput[]): string[] {
  return lines.map((l) => l.itemId).filter((id): id is string => !!id);
}

/**
 * Rows for new lines: an item's name as it stands and its cost unless the
 * order gives one; a line not on the list, as typed.
 */
async function lineRows(
  db: SupabaseClient,
  orderId: string,
  lines: NewLineInput[],
  startAt: number
): Promise<{ rows: Row[]; items: Map<string, ItemFacts> }> {
  const items = await loadItems(db, listedIds(lines));
  const rows = lines.map((line, i) => {
    if (!line.itemId) {
      // Not on the list: tracked on the order, no stock.
      return {
        order_id: orderId,
        item_id: null,
        item_name: (line.name ?? '').slice(0, ORDER_LIMITS.itemName),
        quantity: line.quantity,
        unit_cost_cents: line.unitCostCents,
        position: startAt + i,
      };
    }
    const item = items.get(line.itemId);
    if (!item) throw new OrderError(`No inventory item ${line.itemId}; pick one from the list`);
    return {
      order_id: orderId,
      item_id: item.id,
      item_name: item.name.slice(0, ORDER_LIMITS.itemName),
      quantity: line.quantity,
      unit_cost_cents: line.unitCostCents ?? item.unit_cost_cents,
      position: startAt + i,
    };
  });
  return { rows, items };
}

function fieldColumns(input: OrderCreateInput | OrderPatchInput): Row {
  const out: Row = {};
  if (input.vendor !== undefined) out.vendor = input.vendor;
  if (input.reference !== undefined) out.reference = input.reference;
  if (input.note !== undefined) out.note = input.note;
  if (input.orderedOn !== undefined) out.ordered_on = input.orderedOn;
  if (input.expectedOn !== undefined) out.expected_on = input.expectedOn;
  return out;
}

/** Place an order. With no vendor given, takes the vendor its items share, if they share one. */
export async function createOrder(
  db: SupabaseClient,
  input: OrderCreateInput,
  email: string
): Promise<Order> {
  const items = await loadItems(db, listedIds(input.lines));
  const missing = input.lines.find((l) => l.itemId && !items.has(l.itemId));
  if (missing) throw new OrderError(`No inventory item ${missing.itemId}; pick one from the list`);
  const vendors = new Set([...items.values()].map((i) => i.vendor).filter(Boolean));
  const vendor =
    input.vendor !== undefined && input.vendor !== null
      ? input.vendor
      : vendors.size === 1
        ? ([...vendors][0] as string)
        : null;

  const { data, error } = await db
    .from('inventory_purchase_orders')
    .insert({
      ...fieldColumns(input),
      vendor,
      ordered_on: input.orderedOn ?? todayEastern(),
      created_by: email,
    })
    .select('id')
    .single();
  if (error) throw new Error(error.message);
  const orderId = String((data as Row).id);

  const { rows } = await lineRows(db, orderId, input.lines, 0);
  const { error: linesError } = await db.from('inventory_purchase_order_lines').insert(rows);
  if (linesError) {
    await db.from('inventory_purchase_orders').delete().eq('id', orderId);
    throw new Error(linesError.message);
  }
  return (await loadOrder(db, orderId)) as Order;
}

/** Change an order: its fields, its lines (add, change, cancel, remove), or cancel what is left. */
export async function patchOrder(
  db: SupabaseClient,
  id: string,
  input: OrderPatchInput
): Promise<Order> {
  const order = await loadOrder(db, id);
  if (!order) throw new OrderError('Order not found', 404);
  const byId = new Map(order.lines.map((l) => [l.id, l]));

  // Check everything before writing anything.
  for (const lineId of input.removeLines ?? []) {
    const line = byId.get(lineId);
    if (!line) throw new OrderError(`Line ${lineId} is not on this order`);
    if (line.receipts.length > 0) {
      throw new OrderError(
        `${line.item_name} has had ${formatQuantity(line.received_quantity)} delivered, so it can be cancelled but not removed`,
        409
      );
    }
  }
  for (const update of input.updateLines ?? []) {
    if (!byId.has(update.id)) throw new OrderError(`Line ${update.id} is not on this order`);
  }
  const removing = new Set(input.removeLines ?? []);
  const kept = order.lines.filter((l) => !removing.has(l.id));
  for (const line of input.addLines ?? []) {
    if (line.itemId && kept.some((l) => l.item_id === line.itemId)) {
      throw new OrderError('That item is already on this order; change its quantity instead', 409);
    }
  }
  const addCount = input.addLines?.length ?? 0;
  if (kept.length + addCount === 0) {
    throw new OrderError('An order needs at least one line; cancel or delete the order instead');
  }
  if (kept.length + addCount > ORDER_LIMITS.lines) {
    throw new OrderError(`An order has at most ${ORDER_LIMITS.lines} lines`);
  }

  const fields = fieldColumns(input);
  if (Object.keys(fields).length > 0) {
    const { error } = await db.from('inventory_purchase_orders').update(fields).eq('id', id);
    if (error) throw new Error(error.message);
  }
  if (removing.size > 0) {
    const { error } = await db
      .from('inventory_purchase_order_lines')
      .delete()
      .in('id', [...removing]);
    if (error) throw new Error(error.message);
  }
  for (const update of input.updateLines ?? []) {
    const columns: Row = {};
    if (update.quantity !== undefined) columns.quantity = update.quantity;
    if (update.unitCostCents !== undefined) columns.unit_cost_cents = update.unitCostCents;
    if (update.cancelled !== undefined) columns.cancelled = update.cancelled;
    const { error } = await db
      .from('inventory_purchase_order_lines')
      .update(columns)
      .eq('id', update.id);
    if (error) throw new Error(error.message);
  }
  if (input.addLines?.length) {
    const start = Math.max(-1, ...order.lines.map((l) => l.position)) + 1;
    const { rows } = await lineRows(db, id, input.addLines, start);
    const { error } = await db.from('inventory_purchase_order_lines').insert(rows);
    if (error) throw new Error(error.message);
  }
  if (input.cancel) {
    const open = kept.filter((l) => lineRemaining(l) > 0).map((l) => l.id);
    if (open.length > 0) {
      const { error } = await db
        .from('inventory_purchase_order_lines')
        .update({ cancelled: true })
        .in('id', open);
      if (error) throw new Error(error.message);
    }
  }
  return (await loadOrder(db, id)) as Order;
}

/** Delete an order nothing arrived on (one that had deliveries can only be cancelled). */
export async function deleteOrder(db: SupabaseClient, id: string): Promise<void> {
  const order = await loadOrder(db, id);
  if (!order) throw new OrderError('Order not found', 404);
  if (order.lines.some((l) => l.receipts.length > 0)) {
    throw new OrderError(
      'Something on this order was delivered, so it can be cancelled but not deleted',
      409
    );
  }
  const { error } = await db.from('inventory_purchase_orders').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

// ---------------------------------------------------------------------------
// Receiving
// ---------------------------------------------------------------------------

export interface ReceiveResult {
  receipt_id: string;
  order_id: string;
  line_id: string;
  /** Null for a line not on the list: no stock moved. */
  item_id: string | null;
  item_name: string;
  quantity: number;
  stock_before: number | null;
  stock_after: number | null;
  /** A retried suggestion approval found the receipt it had already made. */
  already: boolean;
}

/** P0001 is the functions' own readable refusal. */
function rpcError(error: { message: string; code?: string }): Error {
  return error.code === 'P0001' ? new OrderError(error.message) : new Error(error.message);
}

/** Receive on one line: the receipt, the stock, the history row, the order's status. */
export async function receiveLine(
  db: SupabaseClient,
  args: {
    lineId: string;
    quantity: number;
    by: string;
    at?: string | null;
    suggestionId?: string | null;
  }
): Promise<ReceiveResult> {
  const { data, error } = await db.rpc('inventory_po_receive', {
    p_line_id: args.lineId,
    p_quantity: args.quantity,
    p_received_by: args.by,
    p_received_at: args.at ?? null,
    p_suggestion_id: args.suggestionId ?? null,
  });
  if (error) throw rpcError(error);
  const r = data as Row;
  return {
    receipt_id: String(r.receipt_id),
    order_id: String(r.order_id),
    line_id: String(r.line_id),
    item_id: r.item_id == null ? null : String(r.item_id),
    item_name: String(r.item_name),
    quantity: num(r.quantity),
    stock_before: r.stock_before == null ? null : num(r.stock_before),
    stock_after: r.stock_after == null ? null : num(r.stock_after),
    already: r.already === true,
  };
}

/**
 * Receive several lines (or, with only `orderId`, everything still to come on
 * the order). A quantity left out is whatever is still to come on the line.
 * Lines go one at a time: one refused stops the rest and names it, with
 * those before it already in.
 */
export async function receive(
  db: SupabaseClient,
  input: { orderId: string | null; receipts: ReceiptInput[] },
  by: string
): Promise<{ order: Order; received: ReceiveResult[] }> {
  let order: Order | null = null;
  let receipts = input.receipts;
  if (input.orderId) {
    order = await loadOrder(db, input.orderId);
    if (!order) throw new OrderError('Order not found', 404);
    if (receipts.length === 0) {
      receipts = order.lines
        .filter((l) => lineRemaining(l) > 0)
        .map((l) => ({ lineId: l.id, quantity: null }));
      if (receipts.length === 0) throw new OrderError('Nothing on this order is still to come');
    }
  } else {
    const found = await loadLine(db, receipts[0].lineId);
    if (!found) throw new OrderError('That order line no longer exists', 404);
    order = found.order;
  }
  const lines = new Map(order.lines.map((l) => [l.id, l]));
  for (const r of receipts) {
    if (!lines.has(r.lineId))
      throw new OrderError('Every line received at once must be on the same order');
  }

  const received: ReceiveResult[] = [];
  for (const r of receipts) {
    const line = lines.get(r.lineId) as OrderLine;
    const quantity = r.quantity ?? lineRemaining(line);
    if (quantity <= 0) {
      throw new OrderError(`${line.item_name} has nothing still to come; give how many arrived`);
    }
    received.push(await receiveLine(db, { lineId: r.lineId, quantity, by }));
  }
  return { order: (await loadOrder(db, order.id)) as Order, received };
}

/** Take a receipt back (entered by mistake). */
export async function undoReceipt(
  db: SupabaseClient,
  receiptId: string,
  by: string
): Promise<Order> {
  const { data, error } = await db.rpc('inventory_po_undo_receipt', {
    p_receipt_id: receiptId,
    p_by: by,
  });
  if (error) throw rpcError(error);
  return (await loadOrder(db, String((data as Row).order_id))) as Order;
}
