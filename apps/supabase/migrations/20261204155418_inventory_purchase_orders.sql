-- Inventory orders: what the studio has ordered from its vendors, and what of
-- it has arrived.
--
-- An order (inventory_purchase_orders) is one purchase from one vendor: a
-- reference (the vendor's order number), when it was placed, when it is
-- expected, and a note. Its lines (inventory_purchase_order_lines) are the
-- items on the list it orders and how many of each. Deliveries come
-- piecemeal, so each line is received on its own, and a line can be
-- received in several goes ("6 of the 10 boxes came today"): every receipt
-- (inventory_purchase_order_receipts) adds what arrived to the item's stock
-- and writes an inventory_history row, in the same transaction.
--
-- An order's status is worked out from its lines, by trigger, so the list
-- can filter on it:
--   ordered    nothing has arrived yet
--   partial    some has arrived, some is still to come
--   received   every line is done (fully received, or the rest cancelled)
--   cancelled  every line is done and nothing ever arrived
-- A line is done once it has received what it ordered or is cancelled (the
-- vendor will not send the rest). Cancelling an order cancels its lines.
--
-- Receipts read out of shift notes (an approved inventory_order.receive
-- suggestion) carry the suggestion's id, so a retried approval finds the
-- receipt it already made.
--
-- The tables from the first inventory (inventory_orders and friends,
-- 20261002234526) are unrelated and are dropped by the next migration;
-- these build on public.inventory.
--
-- Also: the inventory_order.receive suggestion kind, the Pyre Agent action
-- kinds for orders, and a 'receive' action on inventory_history.

-- ---------------------------------------------------------------------------
-- 1. Orders
-- ---------------------------------------------------------------------------

create table public.inventory_purchase_orders (
  id uuid primary key default gen_random_uuid(),
  vendor text check (char_length(vendor) <= 120),
  -- the vendor's order number, an invoice number, or a tracking link
  reference text check (char_length(reference) <= 200),
  note text check (char_length(note) <= 2000),
  ordered_on date not null default ((now() at time zone 'America/New_York')::date),
  expected_on date,
  -- worked out from the lines by inventory_po_refresh_status(); see above
  status text not null default 'ordered'
    check (status in ('ordered', 'partial', 'received', 'cancelled')),
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.inventory_purchase_orders is
  'Orders placed with vendors for items on /admin/inventory. Status is derived from the lines (ordered, partial, received, cancelled); see 20261204155418_inventory_purchase_orders.sql.';

create index inventory_purchase_orders_status_idx
  on public.inventory_purchase_orders (status, ordered_on desc);

create trigger inventory_purchase_orders_set_updated_at
  before update on public.inventory_purchase_orders
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Lines
-- ---------------------------------------------------------------------------

create table public.inventory_purchase_order_lines (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.inventory_purchase_orders (id) on delete cascade,
  -- the item on the list; null once the item is deleted (the name stays)
  item_id uuid references public.inventory (id) on delete set null,
  -- the item's name when the line was written, so the order still reads
  -- right after a rename or a delete
  item_name text not null check (length(btrim(item_name)) between 1 and 120),
  -- how many were ordered, in the item's own units
  quantity numeric not null check (quantity > 0 and quantity <= 100000),
  -- cost of one unit on this order, in cents (optional)
  unit_cost_cents integer check (unit_cost_cents >= 0 and unit_cost_cents <= 10000000),
  -- the sum of this line's receipts; kept by the receive functions
  received_quantity numeric not null default 0 check (received_quantity >= 0),
  -- the vendor will not send the rest
  cancelled boolean not null default false,
  position integer not null default 0,
  created_at timestamptz not null default now()
);

comment on table public.inventory_purchase_order_lines is
  'One item on an inventory order: how many were ordered and how many have arrived (received_quantity, the sum of its receipts). Cancelled = the rest will not come.';

create index inventory_purchase_order_lines_order_idx
  on public.inventory_purchase_order_lines (order_id, position);
create index inventory_purchase_order_lines_item_idx
  on public.inventory_purchase_order_lines (item_id);

-- ---------------------------------------------------------------------------
-- 3. Receipts
-- ---------------------------------------------------------------------------

create table public.inventory_purchase_order_receipts (
  id uuid primary key default gen_random_uuid(),
  -- restrict: a line something arrived on can be cancelled, not deleted
  line_id uuid not null references public.inventory_purchase_order_lines (id) on delete restrict,
  quantity numeric not null check (quantity > 0 and quantity <= 100000),
  received_by text not null,
  received_at timestamptz not null default now(),
  -- the approved shift-note suggestion it came from, if any
  suggestion_id uuid references public.agent_suggestions (id) on delete set null,
  created_at timestamptz not null default now()
);

comment on table public.inventory_purchase_order_receipts is
  'Each delivery of an order line: how many arrived, who put them away and when. Posting one adds to the item''s stock (inventory_po_receive).';

create index inventory_purchase_order_receipts_line_idx
  on public.inventory_purchase_order_receipts (line_id, received_at);

-- One receipt per suggestion and line: a retried approval finds it.
create unique index inventory_purchase_order_receipts_suggestion_idx
  on public.inventory_purchase_order_receipts (suggestion_id, line_id)
  where suggestion_id is not null;

-- ---------------------------------------------------------------------------
-- 4. History: receipts show in an item's change log
-- ---------------------------------------------------------------------------

alter table public.inventory_history drop constraint inventory_history_action_check;
alter table public.inventory_history
  add constraint inventory_history_action_check
  check (action in ('add', 'edit', 'import', 'receive'));

alter table public.inventory_history
  add column purchase_order_id uuid
    references public.inventory_purchase_orders (id) on delete set null;

comment on column public.inventory_history.purchase_order_id is
  'For a receive row: the order the delivery was on (null once the order is deleted).';

-- ---------------------------------------------------------------------------
-- 5. Status
-- ---------------------------------------------------------------------------

-- Recompute one order's status from its lines.
create or replace function public.inventory_po_refresh_status(p_order_id uuid)
returns void
language plpgsql
as $$
declare
  v_lines integer;
  v_done integer;
  v_any_received boolean;
  v_status text;
begin
  select
    count(*),
    count(*) filter (where cancelled or received_quantity >= quantity),
    coalesce(bool_or(received_quantity > 0), false)
  into v_lines, v_done, v_any_received
  from public.inventory_purchase_order_lines
  where order_id = p_order_id;

  if v_lines > 0 and v_done = v_lines then
    v_status := case when v_any_received then 'received' else 'cancelled' end;
  elsif v_any_received then
    v_status := 'partial';
  else
    v_status := 'ordered';
  end if;

  update public.inventory_purchase_orders
  set status = v_status
  where id = p_order_id and status is distinct from v_status;
end;
$$;

create or replace function public.inventory_po_lines_refresh_status()
returns trigger
language plpgsql
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform public.inventory_po_refresh_status(old.order_id);
  end if;
  if tg_op in ('INSERT', 'UPDATE') and (tg_op = 'INSERT' or new.order_id <> old.order_id) then
    perform public.inventory_po_refresh_status(new.order_id);
  end if;
  return null;
end;
$$;

create trigger inventory_purchase_order_lines_refresh_status
  after insert or update or delete on public.inventory_purchase_order_lines
  for each row execute function public.inventory_po_lines_refresh_status();

-- ---------------------------------------------------------------------------
-- 6. Receiving, and taking a receipt back
-- ---------------------------------------------------------------------------

-- Receive `p_quantity` on one order line: records the receipt, adds it to the
-- item's stock, writes the history row, and moves the order's status, in one
-- transaction. With a suggestion id it is idempotent: a second call for the
-- same suggestion and line returns the first receipt without posting again.
-- More than was ordered may arrive (vendors over-ship); it is all stock.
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
  if v_line.item_id is null then
    raise exception '% is no longer on the inventory list, so it cannot be received',
      v_line.item_name using errcode = 'P0001';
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

-- Take back a receipt entered by mistake: subtracts it from the item's
-- stock, writes the history row, and moves the order's status back. Refused
-- when the stock on record is now below what the receipt added (it has been
-- counted or used since; count the item instead).
create or replace function public.inventory_po_undo_receipt(
  p_receipt_id uuid,
  p_by text
)
returns jsonb
language plpgsql
as $$
declare
  v_receipt public.inventory_purchase_order_receipts;
  v_line public.inventory_purchase_order_lines;
  v_item public.inventory;
  v_after numeric;
begin
  select * into v_receipt from public.inventory_purchase_order_receipts
  where id = p_receipt_id for update;
  if not found then
    raise exception 'That delivery is not on record (already taken back?)' using errcode = 'P0001';
  end if;
  select * into v_line from public.inventory_purchase_order_lines
  where id = v_receipt.line_id for update;

  if v_line.item_id is not null then
    select * into v_item from public.inventory where id = v_line.item_id for update;
    v_after := v_item.in_stock - v_receipt.quantity;
    if v_after < 0 then
      raise exception '% has % on record, less than the % this delivery added; count it instead',
        v_item.name, v_item.in_stock, v_receipt.quantity using errcode = 'P0001';
    end if;
    update public.inventory set in_stock = v_after where id = v_item.id;
    insert into public.inventory_history (
      item_id, action, changes, in_stock, changed_by, purchase_order_id
    )
    values (
      v_item.id,
      'receive',
      jsonb_build_object('in_stock', jsonb_build_object('from', v_item.in_stock, 'to', v_after)),
      v_after,
      lower(btrim(p_by)),
      v_line.order_id
    );
  end if;

  delete from public.inventory_purchase_order_receipts where id = v_receipt.id;
  update public.inventory_purchase_order_lines
  set received_quantity = greatest(received_quantity - v_receipt.quantity, 0)
  where id = v_line.id;

  return jsonb_build_object(
    'order_id', v_line.order_id, 'line_id', v_line.id, 'item_id', v_line.item_id,
    'quantity', v_receipt.quantity, 'stock_before', v_item.in_stock, 'stock_after', v_after
  );
end;
$$;

-- Only the app's service role calls these; they trust the email they are given.
revoke all on function public.inventory_po_receive(uuid, numeric, text, timestamptz, uuid)
  from public, anon, authenticated;
revoke all on function public.inventory_po_undo_receipt(uuid, text)
  from public, anon, authenticated;
revoke all on function public.inventory_po_refresh_status(uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Suggestion and Pyre Agent action kinds
-- ---------------------------------------------------------------------------

-- inventory_order.receive: a delivery a shift note reports, on an open order line.
alter table public.agent_suggestions
  drop constraint agent_suggestions_kind_check;
alter table public.agent_suggestions
  add constraint agent_suggestions_kind_check
  check (kind in (
    'board_card.create',
    'board_card.comment',
    'sop.edit',
    'sop.create',
    'shift_assignment.update',
    'inventory.count',
    'inventory.create',
    'inventory_order.receive',
    'message.create',
    'message.edit'
  ));

-- Orders Pyre Agent proposes in a conversation: a new order, a change to one
-- (fields, lines, cancelling), and receiving a delivery.
alter table public.pyre_agent_actions
  drop constraint pyre_agent_actions_kind_check;
alter table public.pyre_agent_actions
  add constraint pyre_agent_actions_kind_check
  check (kind in (
    'board.create',
    'board_card.create',
    'board_card.update',
    'board_card.comment',
    'goal_kpi.measure',
    'inventory.update',
    'inventory.create',
    'inventory_order.create',
    'inventory_order.update',
    'inventory_order.receive',
    'schedule.review'
  ));

-- ---------------------------------------------------------------------------
-- 8. RLS
-- ---------------------------------------------------------------------------

-- App access is service-role (bypasses RLS), gated in-route by the
-- /admin/inventory page grant (viewing and receiving) and inventory:manage
-- (placing and changing orders); these policies are the forward-looking
-- convention, same as public.inventory.
alter table public.inventory_purchase_orders enable row level security;
alter table public.inventory_purchase_order_lines enable row level security;
alter table public.inventory_purchase_order_receipts enable row level security;

create policy "admins can select inventory orders"
  on public.inventory_purchase_orders for select using (public.is_admin());
create policy "admins can insert inventory orders"
  on public.inventory_purchase_orders for insert with check (public.is_admin());
create policy "admins can update inventory orders"
  on public.inventory_purchase_orders for update
  using (public.is_admin()) with check (public.is_admin());
create policy "admins can delete inventory orders"
  on public.inventory_purchase_orders for delete using (public.is_admin());

create policy "admins can select inventory order lines"
  on public.inventory_purchase_order_lines for select using (public.is_admin());
create policy "admins can insert inventory order lines"
  on public.inventory_purchase_order_lines for insert with check (public.is_admin());
create policy "admins can update inventory order lines"
  on public.inventory_purchase_order_lines for update
  using (public.is_admin()) with check (public.is_admin());
create policy "admins can delete inventory order lines"
  on public.inventory_purchase_order_lines for delete using (public.is_admin());

create policy "admins can select inventory order receipts"
  on public.inventory_purchase_order_receipts for select using (public.is_admin());
create policy "admins can insert inventory order receipts"
  on public.inventory_purchase_order_receipts for insert with check (public.is_admin());
create policy "admins can update inventory order receipts"
  on public.inventory_purchase_order_receipts for update
  using (public.is_admin()) with check (public.is_admin());
create policy "admins can delete inventory order receipts"
  on public.inventory_purchase_order_receipts for delete using (public.is_admin());
