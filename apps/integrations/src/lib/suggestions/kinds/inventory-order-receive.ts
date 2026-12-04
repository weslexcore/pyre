// inventory_order.receive: a delivery a note reports on an open order line
// ("the Uline box came — 6 of the 10 cases of cups"). Applied the way
// Received on /admin/inventory/orders is — the receipt, the stock, a history
// row, the order's status, in one transaction (inventory_po_receive) —
// except that the delivery is credited to the note's author at the time of
// the note, and the receipt carries the suggestion, so a retried approval
// finds it instead of adding the stock twice. The approving admin is the
// suggestion's decider, not the one who unpacked it. A line not on the
// inventory list (a new fire pit) is marked received on the order and moves
// no stock.

import { loadLine, receiveLine } from '@/lib/inventory/order-store';
import { lineRemaining, orderHref, orderLabel } from '@/lib/inventory/orders';
import { formatQuantity } from '@/lib/inventory/rules';
import { type InventoryReceivePayload, PAYLOAD_PARSERS } from '../types';
import type { KindHandler } from './handler';

export const inventoryOrderReceive: KindHandler<'inventory_order.receive'> = {
  parse: PAYLOAD_PARSERS['inventory_order.receive'],

  async validate(db, payload) {
    const found = await loadLine(db, payload.lineId);
    if (!found) return { ok: false, status: 404, error: `No order line ${payload.lineId}` };
    const { order, line } = found;
    if (line.cancelled) {
      return {
        ok: false,
        status: 422,
        error: `${line.item_name} was cancelled on ${orderLabel(order)}; un-cancel the line on /admin/inventory/orders first`,
      };
    }
    // No number from the note: everything still to come on the line.
    const remaining = lineRemaining(line);
    const quantity = payload.quantity > 0 ? payload.quantity : remaining;
    if (quantity <= 0) {
      return {
        ok: false,
        status: 409,
        error: `All ${formatQuantity(line.quantity)} ${line.item_name} on ${orderLabel(order)} are already in; give how many more arrived, or count it instead`,
      };
    }
    // A line not on the list (a new fire pit) has no stock to show.
    const { data } = line.item_id
      ? await db.from('inventory').select('in_stock').eq('id', line.item_id).maybeSingle()
      : { data: null };
    const value: InventoryReceivePayload = {
      ...payload,
      quantity,
      orderId: order.id,
      orderLabel: orderLabel(order),
      itemId: line.item_id,
      itemName: line.item_name,
      ordered: line.quantity,
      receivedSoFar: line.received_quantity,
      previousInStock: data ? Number((data as { in_stock: unknown }).in_stock) : null,
    };
    return {
      ok: true,
      payload: value,
      target: line.item_id
        ? { type: 'inventory_item', id: line.item_id }
        : { type: 'inventory_order', id: order.id },
    };
  },

  async apply(db, payload, context) {
    const by = payload.receivedBy ?? context.origin?.author ?? context.actor;
    const atRaw = payload.receivedAt ?? context.origin?.recordedAt ?? null;
    const at = atRaw && !Number.isNaN(Date.parse(atRaw)) ? atRaw : null;
    const received = await receiveLine(db, {
      lineId: payload.lineId,
      quantity: payload.quantity,
      by,
      at,
      suggestionId: context.suggestion.id,
    });
    if (received.item_id == null || received.stock_after == null) {
      return {
        resultType: 'inventory_order',
        resultId: received.order_id,
        label: `${received.item_name}: ${formatQuantity(payload.quantity)} received`,
        href: orderHref(received.order_id),
      };
    }
    return {
      resultType: 'inventory_item',
      resultId: received.item_id,
      label: `${received.item_name}: ${formatQuantity(payload.quantity)} received, ${formatQuantity(received.stock_after)} in stock`,
      href: orderHref(received.order_id),
    };
  },
};
