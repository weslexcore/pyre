// The inventory list for /admin/inventory.
//
//   GET                      → InventoryResponse (the whole list — it is small)
//   POST                     → add an item (inventory:manage)
//   PATCH ?id=<uuid>         → edit an item. Anyone with the page may set
//                              in_stock; every other field needs
//                              inventory:manage. Any edit counts as a look at
//                              the item: it stamps last_counted_at / _by
//                              (except only marking it active or inactive,
//                              or changing how notes report it).
//
// Adds and edits are written to inventory_history (who changed what, and the
// stock after); rows come back with usage_per_day worked out from it.
//   DELETE ?id=<uuid>        → remove an item (inventory:manage)
//
// Gated on the /admin/inventory page grant (counting), with inventory:manage
// — or being an admin who holds the page — on top for configuring the list
// (adminTools.hasInventoryManage).

import type { APIRoute } from 'astro';
import { hasInventoryManage } from '@/components/admin/adminTools';
import { beginDelete, beginMutation, beginRead, dbError, isUuid, json } from '@/lib/http/route';
import { notifyIfLow } from '@/lib/inventory/alerts';
import { recordChange, usageByItem } from '@/lib/inventory/history';
import { onOrder } from '@/lib/inventory/order-store';
import { normalizeFields } from '@/lib/inventory/rules';
import { INVENTORY_HREF, type InventoryResponse, type InventoryRow } from '@/lib/inventory/types';
import { getPeopleNames } from '@/lib/sops/people';
import { suggestionOrigins } from '@/lib/suggestions/origins';

const DUPLICATE = 'An item already has that name';
const NEEDS_MANAGE = 'Configuring inventory needs the inventory:manage permission';

// PostgREST returns `numeric` as strings when they don't fit a JS number
// exactly; normalise so the island can do arithmetic.
function numericRow(row: InventoryRow): InventoryRow {
  return {
    ...row,
    in_stock: Number(row.in_stock),
    reorder_at: row.reorder_at == null ? null : Number(row.reorder_at),
  };
}

export const GET: APIRoute = async ({ cookies }) => {
  const ready = await beginRead(cookies, INVENTORY_HREF);
  if (ready instanceof Response) return ready;
  const { gate, db } = ready;

  const { data, error } = await db.from('inventory').select('*').order('name');
  if (error) return dbError(error);
  const rows = (data ?? []) as InventoryRow[];
  // Counts read out of shift notes by an approved suggestion link back to
  // the note; counts made here have no origin.
  const [usage, origins, ordered] = await Promise.all([
    usageByItem(db, new Date()),
    suggestionOrigins(
      db,
      rows.map((r) => r.last_count_suggestion_id).filter((id): id is string => !!id)
    ),
    onOrder(db),
  ]);
  const items = rows.map((row) => ({
    ...numericRow(row),
    usage_per_day: usage.get(row.id) ?? null,
    on_order: ordered.get(row.id) ?? 0,
    last_count_origin:
      (row.last_count_suggestion_id && origins[row.last_count_suggestion_id]) || null,
  }));
  const people = await getPeopleNames(
    items.map((i) => i.last_counted_by).filter((e): e is string => !!e)
  );
  const body: InventoryResponse = { items, people, canManage: hasInventoryManage(gate.access) };
  return json(body);
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, INVENTORY_HREF);
  if (ready instanceof Response) return ready;
  const { gate, db, email, body } = ready;
  if (!hasInventoryManage(gate.access)) return json({ error: NEEDS_MANAGE }, 403);

  const normalized = normalizeFields(body);
  if (!normalized.ok) return json({ error: normalized.error }, 400);
  const { data, error } = await db
    .from('inventory')
    .insert({
      ...normalized.value,
      created_by: email,
      // An item added with a number in stock has just been counted.
      ...(normalized.value.in_stock
        ? { last_counted_at: new Date().toISOString(), last_counted_by: email }
        : {}),
    })
    .select('*')
    .single();
  if (error) return dbError(error, DUPLICATE);
  const item = numericRow(data as InventoryRow);
  await recordChange(db, { action: 'add', before: null, after: item, email });
  return json(
    { item: { ...item, usage_per_day: null, last_count_origin: null, on_order: 0 } },
    201
  );
};

export const PATCH: APIRoute = async ({ cookies, request, url }) => {
  const ready = await beginMutation(cookies, request, INVENTORY_HREF);
  if (ready instanceof Response) return ready;
  const { gate, db, email, body } = ready;

  const id = url.searchParams.get('id');
  if (!isUuid(id)) return json({ error: 'id must be a UUID' }, 400);

  const normalized = normalizeFields(body, { partial: true });
  if (!normalized.ok) return json({ error: normalized.error }, 400);
  const changes = normalized.value;
  if (Object.keys(changes).length === 0) {
    return json({ error: 'Nothing to update' }, 400);
  }
  if (!hasInventoryManage(gate.access) && Object.keys(changes).some((key) => key !== 'in_stock')) {
    return json({ error: NEEDS_MANAGE }, 403);
  }

  const { data: beforeData, error: beforeError } = await db
    .from('inventory')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (beforeError) return dbError(beforeError);
  if (!beforeData) return json({ error: 'Item not found' }, 404);

  const { data, error } = await db
    .from('inventory')
    .update({
      ...changes,
      // Setting an item aside (or bringing it back), or saying how notes
      // report it, isn't a look at the shelf. A look made here is the
      // person's own, not one read from a note.
      ...(Object.keys(changes).every((key) => key === 'active' || key === 'stock_mode')
        ? {}
        : {
            last_counted_at: new Date().toISOString(),
            last_counted_by: email,
            last_count_suggestion_id: null,
          }),
    })
    .eq('id', id)
    .select('*')
    .maybeSingle();
  if (error) return dbError(error, DUPLICATE);
  if (!data) return json({ error: 'Item not found' }, 404);
  const before = numericRow(beforeData as InventoryRow);
  const saved = numericRow(data as InventoryRow);

  await recordChange(db, { action: 'edit', before, after: saved, email });
  if ('in_stock' in changes || 'reorder_at' in changes) {
    await notifyIfLow(db, saved, before.in_stock, saved.in_stock, email);
  }
  const [usage, ordered] = await Promise.all([usageByItem(db, new Date(), id), onOrder(db, id)]);
  const item = {
    ...saved,
    usage_per_day: usage.get(id) ?? null,
    on_order: ordered.get(id) ?? 0,
    // The stamp survives only an active/inactive flip; the list keeps showing
    // the note it had until the next read when it does.
    last_count_origin:
      saved.last_count_suggestion_id === before.last_count_suggestion_id ? undefined : null,
  };
  const people = await getPeopleNames([email]);
  return json({ item, people });
};

export const DELETE: APIRoute = async ({ cookies, request, url }) => {
  const ready = await beginDelete(cookies, request, INVENTORY_HREF);
  if (ready instanceof Response) return ready;
  const { gate, db } = ready;
  if (!hasInventoryManage(gate.access)) return json({ error: NEEDS_MANAGE }, 403);

  const id = url.searchParams.get('id');
  if (!isUuid(id)) return json({ error: 'id must be a UUID' }, 400);
  const { data, error } = await db.from('inventory').delete().eq('id', id).select('id');
  if (error) return dbError(error);
  if ((data ?? []).length === 0) return json({ error: 'Item not found' }, 404);
  return json({ ok: true });
};
