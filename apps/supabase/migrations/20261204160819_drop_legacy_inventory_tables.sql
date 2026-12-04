-- Drop the first inventory's tables, unused since the flat list.
--
-- 20261026192124_inventory_simple_list.sql replaced the first inventory
-- (storage areas, spots, a stock ledger, count rounds, orders, deliveries,
-- rejects, products with variants, units) with public.inventory, copied the
-- active items across, and left the old tables in place "so nothing is
-- lost; a later migration can drop them once the new list has been
-- checked". The list has been in use since, nothing in the apps reads or
-- writes the old tables, and orders now live in inventory_purchase_orders
-- (20261204155418), so this is that later migration.
--
-- Dropped: the inventory_stock_drift view, the old tables (their triggers,
-- policies and indexes go with them), and the functions that only served
-- them. public.inventory, inventory_history and the purchase-order tables
-- are untouched; none of them reference anything dropped here.

-- ---------------------------------------------------------------------------
-- 1. The view over the old stock ledger
-- ---------------------------------------------------------------------------

drop view if exists public.inventory_stock_drift;

-- ---------------------------------------------------------------------------
-- 2. The old tables (cascade covers the foreign keys between them)
-- ---------------------------------------------------------------------------

drop table if exists
  public.inventory_rejects,
  public.inventory_orders,
  public.inventory_count_lines,
  public.inventory_counts,
  public.inventory_settings,
  public.inventory_movements,
  public.inventory_stock,
  public.inventory_item_spots,
  public.inventory_items,
  public.inventory_products,
  public.inventory_units,
  public.inventory_categories,
  public.inventory_areas
  cascade;

-- ---------------------------------------------------------------------------
-- 3. Functions that only served the old tables
-- ---------------------------------------------------------------------------

drop function if exists public.inventory_apply_movement();
drop function if exists public.inventory_movements_append_only();
drop function if exists public.inventory_record_count(uuid, uuid, uuid, numeric, text);
drop function if exists public.inventory_record_delivery(
  uuid, uuid, numeric, numeric, text[], text, uuid, uuid[], text
);
drop function if exists public.inventory_items_sync_variant();
drop function if exists public.inventory_products_cascade();
drop function if exists public.inventory_create_product(text, uuid, text[], jsonb, uuid[], text);
drop function if exists public.inventory_add_variant(uuid, text, text);
drop function if exists public.inventory_items_sync_units();
drop function if exists public.inventory_units_cascade();
