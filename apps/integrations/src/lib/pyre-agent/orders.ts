// Inventory orders for Pyre Agent: the read (what is on order, what has come
// in, from whom) and the three proposals — place an order, change one (its
// details, its lines, cancelling what has not arrived), and mark a delivery
// in. Each proposal is checked against the live orders and the asker's own
// access, and stores the exact request the orders routes take, so applying
// it (lib/pyre-agent/actions replayAction) is the person pressing the same
// buttons on /admin/inventory/orders. Placing and changing orders needs
// inventory:manage; anyone with the inventory page may receive. Server-only.

import { todayEastern } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { hasInventoryManage, type PageAccess } from '@/components/admin/adminTools';
import { isUuid } from '@/lib/http/json';
import { loadOrder, loadOrders, orderEmails } from '@/lib/inventory/order-store';
import {
  INVENTORY_ORDERS_API,
  INVENTORY_ORDERS_HREF,
  INVENTORY_RECEIPTS_API,
  isOpenStatus,
  lineProgress,
  lineRemaining,
  ORDER_STATUS_LABELS,
  type Order,
  type OrderStatus,
  orderHref,
  orderLabel,
  orderTotalCents,
  parseOrderCreate,
  parseOrderPatch,
  parseReceipts,
} from '@/lib/inventory/orders';
import { formatCents, formatQuantity } from '@/lib/inventory/rules';
import { inventoryItemHref } from '@/lib/inventory/types';
import { type PeopleNames, personName } from '@/lib/sops/names';
import { getPeopleNames } from '@/lib/sops/people';
import type { ActionKind, ApplyStep } from './types';

/** The shape actions.ts stores; kept structural so the two files stay independent. */
export type OrderProposal =
  | {
      ok: true;
      proposal: {
        kind: ActionKind;
        summary: string;
        details: string[];
        steps: ApplyStep[];
        target?: { label: string; href: string };
      };
    }
  | { ok: false; error: string };

const NEEDS_MANAGE =
  'Placing and changing orders takes the inventory:manage permission, which this person does not hold; suggest they ask someone who manages inventory. They can still mark deliveries in.';

function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

function clip(text: string, length = 300): string {
  return text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export interface OrdersQuery {
  /** open = on order or partly delivered (default); delivered; cancelled; all. */
  status?: 'open' | 'delivered' | 'cancelled' | 'all';
  /** Words matched against vendor, order number, note and item names. */
  query?: string;
  orderId?: string;
  itemId?: string;
  limit?: number;
}

function orderView(order: Order, people: PeopleNames) {
  const total = orderTotalCents(order);
  return {
    id: order.id,
    label: orderLabel(order),
    vendor: order.vendor,
    reference: order.reference,
    status: ORDER_STATUS_LABELS[order.status],
    orderedOn: order.ordered_on,
    expectedOn: order.expected_on,
    placedBy: personName(order.created_by, people),
    note: order.note,
    ...(total == null ? {} : { total: formatCents(total) }),
    lines: order.lines.map((line) => ({
      lineId: line.id,
      itemId: line.item_id,
      item: line.item_name,
      // Not an item on the list: deliveries are tracked on the order, not in stock.
      ...(line.item_id ? {} : { countedInStock: false }),
      ordered: line.quantity,
      received: line.received_quantity,
      stillToCome: lineRemaining(line),
      progress: lineProgress(line),
      cancelled: line.cancelled,
      ...(line.unit_cost_cents == null ? {} : { costEach: formatCents(line.unit_cost_cents) }),
      deliveries: line.receipts.map((r) => ({
        quantity: r.quantity,
        by: personName(r.received_by, people),
        at: r.received_at,
        ...(r.suggestion_id ? { fromShiftNote: true } : {}),
      })),
      ...(line.item_id ? { itemUrl: inventoryItemHref(line.item_id) } : {}),
    })),
    url: orderHref(order.id),
  };
}

const MAX_ORDERS = 40;

export async function ordersForAgent(db: SupabaseClient, access: PageAccess, input: OrdersQuery) {
  const status: OrderStatus | 'open' | 'all' =
    input.status === 'delivered'
      ? 'received'
      : input.status === 'cancelled' || input.status === 'all'
        ? input.status
        : 'open';
  let orders = input.orderId
    ? await loadOrders(db, { ids: [input.orderId], status: 'all' })
    : await loadOrders(db, { status, itemId: input.itemId, limit: 200 });
  const q = input.query?.trim().toLowerCase();
  if (q) {
    const words = q.split(/\s+/).filter(Boolean);
    orders = orders.filter((o) => {
      const text = [o.vendor, o.reference, o.note, ...o.lines.map((l) => l.item_name)]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }
  const limit = Math.min(Math.max(input.limit ?? MAX_ORDERS, 1), MAX_ORDERS);
  const shown = orders.slice(0, limit);
  const people = await getPeopleNames(orderEmails(shown));
  return {
    today: todayEastern(),
    url: INVENTORY_ORDERS_HREF,
    canManage: hasInventoryManage(access),
    count: orders.length,
    orders: shown.map((o) => orderView(o, people)),
    ...(orders.length > shown.length
      ? { note: `${orders.length - shown.length} more orders match; narrow the query.` }
      : {}),
    ...(input.orderId && orders.length === 0 ? { error: 'No order with that id' } : {}),
  };
}

// ---------------------------------------------------------------------------
// Proposals
// ---------------------------------------------------------------------------

async function itemNames(
  db: SupabaseClient,
  ids: string[]
): Promise<Map<string, { name: string; active: boolean; unit_cost_cents: number | null }>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await db
    .from('inventory')
    .select('id, name, active, unit_cost_cents')
    .in('id', ids);
  if (error) throw new Error(error.message);
  return new Map(
    (
      (data ?? []) as {
        id: string;
        name: string;
        active: boolean;
        unit_cost_cents: number | null;
      }[]
    ).map((i) => [i.id, i])
  );
}

/** The items on the list among new lines; the rest are named, not counted. */
function listed(lines: { itemId: string | null }[]): string[] {
  return lines.map((l) => l.itemId).filter((id): id is string => !!id);
}

/** Something the list does not count (a new fire pit): tracked on the order only. */
function notListedDetail(name: string, quantity: number, cents: number | null): string {
  return `${lineDetail(name, quantity, cents)} (not on the inventory list: tracked on the order, no stock)`;
}

function lineDetail(name: string, quantity: number, cents: number | null): string {
  return `${formatQuantity(quantity)} × ${name}${cents == null ? '' : ` at ${formatCents(cents)} each`}`;
}

/** The agent says lineId; the route says id. */
function renameLineIds(input: Record<string, unknown>): Record<string, unknown> {
  const out = { ...input };
  if (Array.isArray(input.updateLines)) {
    out.updateLines = input.updateLines.map((u) =>
      u && typeof u === 'object' && 'lineId' in u
        ? (({ lineId, ...rest }) => ({ id: lineId, ...rest }))(u as Record<string, unknown>)
        : u
    );
  }
  return out;
}

const ORDER_FIELDS = ['vendor', 'reference', 'note', 'orderedOn', 'expectedOn'] as const;

/** A new order (inventory:manage). */
export async function proposeOrderCreate(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<OrderProposal> {
  if (!hasInventoryManage(access)) return fail(NEEDS_MANAGE);
  const parsed = parseOrderCreate(input);
  if (!parsed.ok) return fail(parsed.error);
  const items = await itemNames(db, listed(parsed.value.lines));
  const missing = parsed.value.lines.find((l) => l.itemId && !items.has(l.itemId));
  if (missing) return fail(`No inventory item ${missing.itemId}; use the ids from get_inventory`);

  const body: Record<string, unknown> = { lines: parsed.value.lines };
  for (const key of ORDER_FIELDS)
    if (parsed.value[key] !== undefined) body[key] = parsed.value[key];
  const details = parsed.value.lines.map((l) => {
    if (!l.itemId) return notListedDetail(l.name ?? 'an item', l.quantity, l.unitCostCents);
    const item = items.get(l.itemId);
    return lineDetail(
      item?.name ?? 'an item',
      l.quantity,
      l.unitCostCents ?? item?.unit_cost_cents ?? null
    );
  });
  if (parsed.value.reference) details.push(`Order number: ${parsed.value.reference}`);
  if (parsed.value.expectedOn) details.push(`Expected ${parsed.value.expectedOn}`);
  if (parsed.value.note) details.push(`Note: ${clip(parsed.value.note, 200)}`);
  details.push('Recorded as placed by you; nothing is added to stock until it is marked received');
  const vendor = parsed.value.vendor ? ` from ${parsed.value.vendor}` : '';
  return {
    ok: true,
    proposal: {
      kind: 'inventory_order.create',
      summary: clip(
        `New order${vendor}: ${details.length > 0 ? details.slice(0, parsed.value.lines.length).join(', ') : ''}`
      ),
      details,
      steps: [{ method: 'POST', path: INVENTORY_ORDERS_API, body }],
    },
  };
}

/** A change to an order: details, lines, or cancelling what has not come (inventory:manage). */
export async function proposeOrderUpdate(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<OrderProposal> {
  if (!hasInventoryManage(access)) return fail(NEEDS_MANAGE);
  if (!isUuid(input.orderId)) return fail('orderId must be an order id from get_inventory_orders');
  const order = await loadOrder(db, input.orderId);
  if (!order) return fail('No order with that id');

  const { orderId: _orderId, rationale: _rationale, kind: _kind, ...rest } = input;
  const parsed = parseOrderPatch(renameLineIds(rest));
  if (!parsed.ok) return fail(parsed.error);
  const patch = parsed.value;
  const lines = new Map(order.lines.map((l) => [l.id, l]));
  const details: string[] = [];

  for (const key of ORDER_FIELDS) {
    if (patch[key] === undefined) continue;
    const before = {
      vendor: order.vendor,
      reference: order.reference,
      note: order.note,
      orderedOn: order.ordered_on,
      expectedOn: order.expected_on,
    }[key];
    if ((before ?? null) === (patch[key] ?? null)) {
      delete patch[key];
      continue;
    }
    const label = {
      vendor: 'Vendor',
      reference: 'Order number',
      note: 'Note',
      orderedOn: 'Ordered on',
      expectedOn: 'Expected',
    }[key];
    details.push(`${label}: ${before ?? 'none'} → ${patch[key] ?? 'none'}`);
  }
  for (const update of patch.updateLines ?? []) {
    const line = lines.get(update.id);
    if (!line)
      return fail(`Line ${update.id} is not on this order; use lineId from get_inventory_orders`);
    if (update.quantity !== undefined && update.quantity !== line.quantity) {
      details.push(
        `${line.item_name}: ${formatQuantity(line.quantity)} → ${formatQuantity(update.quantity)} ordered`
      );
    }
    if (update.unitCostCents !== undefined && update.unitCostCents !== line.unit_cost_cents) {
      details.push(
        `${line.item_name}: cost ${line.unit_cost_cents == null ? 'none' : formatCents(line.unit_cost_cents)} → ${update.unitCostCents == null ? 'none' : formatCents(update.unitCostCents)}`
      );
    }
    if (update.cancelled !== undefined && update.cancelled !== line.cancelled) {
      details.push(
        update.cancelled
          ? `${line.item_name}: cancel what has not come (${lineProgress(line)})`
          : `${line.item_name}: expect it again`
      );
    }
  }
  for (const id of patch.removeLines ?? []) {
    const line = lines.get(id);
    if (!line) return fail(`Line ${id} is not on this order; use lineId from get_inventory_orders`);
    if (line.receipts.length > 0) {
      return fail(
        `${line.item_name} has had deliveries, so it can be cancelled (updateLines cancelled: true) but not removed`
      );
    }
    details.push(`Remove ${line.item_name}`);
  }
  if (patch.addLines?.length) {
    const items = await itemNames(db, listed(patch.addLines));
    for (const l of patch.addLines) {
      if (!l.itemId) {
        details.push(`Add ${notListedDetail(l.name ?? 'an item', l.quantity, l.unitCostCents)}`);
        continue;
      }
      const item = items.get(l.itemId);
      if (!item) return fail(`No inventory item ${l.itemId}; use the ids from get_inventory`);
      if (
        order.lines.some((x) => x.item_id === l.itemId && !(patch.removeLines ?? []).includes(x.id))
      ) {
        return fail(
          `${item.name} is already on this order; change its quantity with updateLines instead`
        );
      }
      details.push(
        `Add ${lineDetail(item.name, l.quantity, l.unitCostCents ?? item.unit_cost_cents)}`
      );
    }
  }
  if (patch.cancel) {
    if (!isOpenStatus(order.status))
      return fail(`This order is already ${ORDER_STATUS_LABELS[order.status].toLowerCase()}`);
    const open = order.lines.filter((l) => lineRemaining(l) > 0);
    details.push(
      `Cancel what has not arrived: ${open.map((l) => `${formatQuantity(lineRemaining(l))} ${l.item_name}`).join(', ')}`
    );
  }
  if (details.length === 0) return fail('That would not change anything on the order');

  return {
    ok: true,
    proposal: {
      kind: 'inventory_order.update',
      summary: clip(
        patch.cancel
          ? `Cancel the rest of ${orderLabel(order)}`
          : `Update the order ${orderLabel(order)}`
      ),
      details,
      steps: [
        {
          method: 'PATCH',
          path: INVENTORY_ORDERS_API,
          query: { id: order.id },
          body: patch as Record<string, unknown>,
        },
      ],
      target: { label: orderLabel(order), href: orderHref(order.id) },
    },
  };
}

/** A delivery the person reports: lines of one order (or all that is still to come on it). */
export async function proposeOrderReceive(
  db: SupabaseClient,
  _access: PageAccess,
  input: Record<string, unknown>
): Promise<OrderProposal> {
  const parsed = parseReceipts({ orderId: input.orderId, receipts: input.receipts });
  if (!parsed.ok) return fail(parsed.error);
  const { receipts } = parsed.value;
  let orderId = parsed.value.orderId;
  if (!orderId) {
    const { data } = await db
      .from('inventory_purchase_order_lines')
      .select('order_id')
      .eq('id', receipts[0].lineId)
      .maybeSingle();
    if (!data) return fail('No order line with that id; use lineId from get_inventory_orders');
    orderId = String((data as { order_id: string }).order_id);
  }
  const order = await loadOrder(db, orderId);
  if (!order) return fail('No order with that id');

  const wanted =
    receipts.length > 0
      ? receipts
      : order.lines
          .filter((l) => lineRemaining(l) > 0)
          .map((l) => ({ lineId: l.id, quantity: null }));
  if (wanted.length === 0) return fail(`Nothing on ${orderLabel(order)} is still to come`);
  const details: string[] = [];
  const steps: ApplyStep[] = [];
  const body: { lineId: string; quantity: number }[] = [];
  for (const r of wanted) {
    const line = order.lines.find((l) => l.id === r.lineId);
    if (!line)
      return fail(
        `Line ${r.lineId} is not on ${orderLabel(order)}; every line received at once must be on one order`
      );
    if (line.cancelled)
      return fail(
        `${line.item_name} was cancelled on this order; un-cancel it first (propose_inventory_order_update)`
      );
    const quantity = r.quantity ?? lineRemaining(line);
    if (quantity <= 0)
      return fail(`All of ${line.item_name} is already in; give how many more arrived`);
    body.push({ lineId: line.id, quantity });
    const after = line.received_quantity + quantity;
    details.push(
      `${line.item_name}: ${formatQuantity(quantity)} arrived (${formatQuantity(after)} of ${formatQuantity(line.quantity)} in)`
    );
  }
  const stocked = body.some((b) => order.lines.find((l) => l.id === b.lineId)?.item_id);
  details.push(
    stocked
      ? 'Added to stock as received by you, and marked in on the order (anything not on the inventory list is marked in on the order only)'
      : 'Marked in on the order as received by you (not on the inventory list, so no stock changes)'
  );
  steps.push({ method: 'POST', path: INVENTORY_RECEIPTS_API, body: { receipts: body } });
  const allIn =
    body.length === order.lines.filter((l) => lineRemaining(l) > 0).length &&
    body.every((b) => {
      const line = order.lines.find((l) => l.id === b.lineId);
      return line ? b.quantity >= lineRemaining(line) : false;
    });
  return {
    ok: true,
    proposal: {
      kind: 'inventory_order.receive',
      summary: clip(
        allIn
          ? `Mark ${orderLabel(order)} delivered`
          : `Delivery on ${orderLabel(order)}: ${details.slice(0, -1).join('; ')}`
      ),
      details,
      steps,
      target: { label: orderLabel(order), href: orderHref(order.id) },
    },
  };
}
