// Deliveries on inventory orders. Whoever unpacks a delivery marks it in:
// anyone with the /admin/inventory page.
//
//   POST   { receipts: [{ lineId, quantity? }] }  receive lines (quantity left
//          out = everything still to come on it); all on one order
//   POST   { orderId }                            everything still to come
//          → { order, received: [{ item_name, quantity, stock_after, ... }] }
//   DELETE ?id=<receipt uuid>                     take a delivery back (entered
//          by mistake): whoever recorded it, or inventory:manage
//
// Each receipt adds to the item's stock and writes its history row in one
// transaction (inventory_po_receive). Pyre Agent's receive proposals replay
// the POST here as the person.

import type { APIRoute } from 'astro';
import { hasInventoryManage } from '@/components/admin/adminTools';
import { beginDelete, beginMutation, isUuid, json } from '@/lib/http/route';
import { orderEmails, orderFailure, receive, undoReceipt } from '@/lib/inventory/order-store';
import { parseReceipts } from '@/lib/inventory/orders';
import { INVENTORY_HREF } from '@/lib/inventory/types';
import { getPeopleNames } from '@/lib/sops/people';

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, INVENTORY_HREF);
  if (ready instanceof Response) return ready;
  const { db, email, body } = ready;

  const parsed = parseReceipts(body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  try {
    const { order, received } = await receive(db, parsed.value, email);
    return json({ order, received, people: await getPeopleNames(orderEmails([order])) });
  } catch (e) {
    return orderFailure(e);
  }
};

export const DELETE: APIRoute = async ({ cookies, request, url }) => {
  const ready = await beginDelete(cookies, request, INVENTORY_HREF);
  if (ready instanceof Response) return ready;
  const { gate, db, email } = ready;

  const id = url.searchParams.get('id');
  if (!isUuid(id)) return json({ error: 'id must be a UUID' }, 400);
  const { data } = await db
    .from('inventory_purchase_order_receipts')
    .select('received_by')
    .eq('id', id)
    .maybeSingle();
  if (!data) return json({ error: 'That delivery is not on record' }, 404);
  const mine = String((data as { received_by: string }).received_by).toLowerCase() === email;
  if (!mine && !hasInventoryManage(gate.access)) {
    return json(
      {
        error:
          'Only whoever recorded a delivery, or someone who manages inventory, can take it back',
      },
      403
    );
  }
  try {
    const order = await undoReceipt(db, id, email);
    return json({ order, people: await getPeopleNames(orderEmails([order])) });
  } catch (e) {
    return orderFailure(e);
  }
};
