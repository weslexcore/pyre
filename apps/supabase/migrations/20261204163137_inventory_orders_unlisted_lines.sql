-- Inventory orders: lines for things the inventory list does not count.
--
-- An order line can name something that is not an item on the list — a new
-- fire pit, a replacement heater part — instead of pointing at one
-- (item_id null, item_name as typed). It is ordered, received whole or in
-- part, and cancelled like any other line, but receiving it moves no stock
-- and writes no inventory_history row: the receipt on the order is the
-- record. A line whose item was deleted since it was ordered is received
-- the same way (it was refused before).
--
-- Also: an approved shift-note delivery on such a line has no item to point
-- at, so agent_suggestions may now target, and result in, an order.

comment on column public.inventory_purchase_order_lines.item_id is
  'The item on the list whose stock a delivery adds to. Null for something the list does not count (a new fire pit), named in item_name, and once a listed item is deleted: those lines are received on the order without moving stock.';

-- ---------------------------------------------------------------------------
-- 1. Receiving a line with no item records the receipt alone
-- ---------------------------------------------------------------------------

-- Receive `p_quantity` on one order line: records the receipt, adds it to the
-- item's stock, writes the history row, and moves the order's status, in one
-- transaction. With a suggestion id it is idempotent: a second call for the
-- same suggestion and line returns the first receipt without posting again.
-- More than was ordered may arrive (vendors over-ship); it is all stock.
-- A line with no item (not on the list, or since deleted) records the
-- receipt and moves the order's status only.
-- Raises P0001 with a readable message when it cannot.
--
-- Returns { receipt_id, order_id, line_id, item_id, item_name, quantity,
-- stock_before, stock_after, already }.
create or replace function public.inventory_po_receive(
  p_line_id uuid,
  p_quantity numeric,
  p_received_by text,
  p_received_at timestamptz default null,
  p_suggestion_id uuid default null
)
returns jsonb
language plpgsql
as $$
declare
  v_line public.inventory_purchase_order_lines;
  v_order public.inventory_purchase_orders;
  v_item public.inventory;
  v_receipt_id uuid;
  v_at timestamptz := coalesce(p_received_at, now());
  v_after numeric;
begin
  if p_quantity is null or p_quantity <= 0 or p_quantity > 100000 then
    raise exception 'Enter how many arrived (more than 0)' using errcode = 'P0001';
  end if;
  if p_received_by is null or btrim(p_received_by) = '' then
    raise exception 'Who received it is required' using errcode = 'P0001';
  end if;

  select * into v_line from public.inventory_purchase_order_lines
  where id = p_line_id for update;
  if not found then
    raise exception 'That order line no longer exists' using errcode = 'P0001';
  end if;

  if p_suggestion_id is not null then
    select id into v_receipt_id from public.inventory_purchase_order_receipts
    where suggestion_id = p_suggestion_id and line_id = p_line_id;
    if found then
      select * into v_item from public.inventory where id = v_line.item_id;
      return jsonb_build_object(
        'receipt_id', v_receipt_id, 'order_id', v_line.order_id, 'line_id', v_line.id,
        'item_id', v_line.item_id, 'item_name', coalesce(v_item.name, v_line.item_name),
        'quantity', p_quantity, 'stock_before', v_item.in_stock, 'stock_after', v_item.in_stock,
        'already', true
      );
    end if;
  end if;

  select * into v_order from public.inventory_purchase_orders
  where id = v_line.order_id for update;
  if v_line.cancelled then
    raise exception '% was cancelled on this order; un-cancel the line to receive it',
      v_line.item_name using errcode = 'P0001';
  end if;
  -- A line that is not an item on the list (a new fire pit, a one-off
  -- part — or an item since deleted): the delivery is recorded on the
  -- order, and no stock moves.
  if v_line.item_id is null then
    insert into public.inventory_purchase_order_receipts (
      line_id, quantity, received_by, received_at, suggestion_id
    )
    values (v_line.id, p_quantity, lower(btrim(p_received_by)), v_at, p_suggestion_id)
    returning id into v_receipt_id;

    update public.inventory_purchase_order_lines
    set received_quantity = received_quantity + p_quantity
    where id = v_line.id;

    return jsonb_build_object(
      'receipt_id', v_receipt_id, 'order_id', v_order.id, 'line_id', v_line.id,
      'item_id', null, 'item_name', v_line.item_name, 'quantity', p_quantity,
      'stock_before', null, 'stock_after', null, 'already', false
    );
  end if;

  select * into v_item from public.inventory where id = v_line.item_id for update;
  v_after := v_item.in_stock + p_quantity;
  if v_after > 100000 then
    raise exception '% would go over 100000 in stock', v_item.name using errcode = 'P0001';
  end if;

  insert into public.inventory_purchase_order_receipts (
    line_id, quantity, received_by, received_at, suggestion_id
  )
  values (v_line.id, p_quantity, lower(btrim(p_received_by)), v_at, p_suggestion_id)
  returning id into v_receipt_id;

  update public.inventory set in_stock = v_after where id = v_item.id;

  insert into public.inventory_history (
    item_id, action, changes, in_stock, changed_by, changed_at, purchase_order_id
  )
  values (
    v_item.id,
    'receive',
    jsonb_build_object('in_stock', jsonb_build_object('from', v_item.in_stock, 'to', v_after)),
    v_after,
    lower(btrim(p_received_by)),
    v_at,
    v_order.id
  );

  -- The status trigger moves the order along.
  update public.inventory_purchase_order_lines
  set received_quantity = received_quantity + p_quantity
  where id = v_line.id;

  return jsonb_build_object(
    'receipt_id', v_receipt_id, 'order_id', v_order.id, 'line_id', v_line.id,
    'item_id', v_item.id, 'item_name', v_item.name, 'quantity', p_quantity,
    'stock_before', v_item.in_stock, 'stock_after', v_after, 'already', false
  );
end;
$$;

revoke all on function public.inventory_po_receive(uuid, numeric, text, timestamptz, uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Suggestions can land on an order
-- ---------------------------------------------------------------------------

-- A delivery on a line not on the list (a new fire pit) lands on the order,
-- not on an item: suggestions may target, and result in, an order.
alter table public.agent_suggestions
  drop constraint agent_suggestions_target_type_check;
alter table public.agent_suggestions
  add constraint agent_suggestions_target_type_check
  check (target_type in (
    'board_card', 'sop', 'shift_assignment', 'inventory_item', 'admin_message',
    'inventory_order'
  ));
alter table public.agent_suggestions
  drop constraint agent_suggestions_result_type_check;
alter table public.agent_suggestions
  add constraint agent_suggestions_result_type_check
  check (result_type in (
    'board_card', 'board_event', 'sop', 'sop_version', 'shift_assignment',
    'inventory_item', 'admin_message', 'inventory_order'
  ));
