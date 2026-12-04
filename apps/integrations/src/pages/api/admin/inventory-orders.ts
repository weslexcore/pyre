// Inventory orders for /admin/inventory/orders.
//
//   GET    ?status=open|ordered|partial|received|cancelled|all (default all)
//          &item=<uuid>                → OrdersResponse
//   POST   { vendor?, reference?, note?, orderedOn?, expectedOn?,
//            lines: [{ itemId, quantity, unitCostCents? }] }   → { order }  (inventory:manage)
//   PATCH  ?id=<uuid> { vendor?, reference?, note?, orderedOn?, expectedOn?,
//            cancel?: true, addLines?, updateLines?: [{ id, quantity?,
//            unitCostCents?, cancelled? }], removeLines?: [id] } → { order }  (inventory:manage)
//   DELETE ?id=<uuid>  an order nothing arrived on                         (inventory:manage)
//
// Receiving a delivery is /api/admin/inventory-order-receipts: anyone with
// the page may do that. Gated on the /admin/inventory page grant, with
// inventory:manage on top for placing and changing orders. Pyre Agent's
// order proposals replay POST and PATCH here as the person.

import type { APIRoute } from 'astro';
import { hasInventoryManage } from '@/components/admin/adminTools';
import { beginDelete, beginMutation, beginRead, isUuid, json } from '@/lib/http/route';
import {
  createOrder,
  deleteOrder,
  loadOrders,
  orderEmails,
  orderFailure,
  patchOrder,
} from '@/lib/inventory/order-store';
import {
  ORDER_STATUSES,
  type OrderStatus,
  type OrdersResponse,
  parseOrderCreate,
  parseOrderPatch,
} from '@/lib/inventory/orders';
import { INVENTORY_HREF } from '@/lib/inventory/types';
import { getPeopleNames } from '@/lib/sops/people';

const NEEDS_MANAGE = 'Placing and changing orders needs the inventory:manage permission';

export const GET: APIRoute = async ({ cookies, url }) => {
  const ready = await beginRead(cookies, INVENTORY_HREF);
  if (ready instanceof Response) return ready;
  const { gate, db } = ready;

  const raw = url.searchParams.get('status') ?? 'all';
  const status =
    raw === 'open' || raw === 'all' || (ORDER_STATUSES as readonly string[]).includes(raw)
      ? (raw as OrderStatus | 'open' | 'all')
      : 'all';
  const item = url.searchParams.get('item');
  try {
    const orders = await loadOrders(db, { status, itemId: isUuid(item) ? item : undefined });
    const body: OrdersResponse = {
      orders,
      people: await getPeopleNames(orderEmails(orders)),
      canManage: hasInventoryManage(gate.access),
    };
    return json(body);
  } catch (e) {
    return orderFailure(e);
  }
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, INVENTORY_HREF);
  if (ready instanceof Response) return ready;
  const { gate, db, email, body } = ready;
  if (!hasInventoryManage(gate.access)) return json({ error: NEEDS_MANAGE }, 403);

  const parsed = parseOrderCreate(body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  try {
    const order = await createOrder(db, parsed.value, email);
    return json({ order, people: await getPeopleNames(orderEmails([order])) }, 201);
  } catch (e) {
    return orderFailure(e);
  }
};

export const PATCH: APIRoute = async ({ cookies, request, url }) => {
  const ready = await beginMutation(cookies, request, INVENTORY_HREF);
  if (ready instanceof Response) return ready;
  const { gate, db, body } = ready;
  if (!hasInventoryManage(gate.access)) return json({ error: NEEDS_MANAGE }, 403);

  const id = url.searchParams.get('id');
  if (!isUuid(id)) return json({ error: 'id must be a UUID' }, 400);
  const parsed = parseOrderPatch(body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  try {
    const order = await patchOrder(db, id, parsed.value);
    return json({ order, people: await getPeopleNames(orderEmails([order])) });
  } catch (e) {
    return orderFailure(e);
  }
};

export const DELETE: APIRoute = async ({ cookies, request, url }) => {
  const ready = await beginDelete(cookies, request, INVENTORY_HREF);
  if (ready instanceof Response) return ready;
  const { gate, db } = ready;
  if (!hasInventoryManage(gate.access)) return json({ error: NEEDS_MANAGE }, 403);

  const id = url.searchParams.get('id');
  if (!isUuid(id)) return json({ error: 'id must be a UUID' }, 400);
  try {
    await deleteOrder(db, id);
    return json({ ok: true });
  } catch (e) {
    return orderFailure(e);
  }
};
