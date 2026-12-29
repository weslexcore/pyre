// Which orders a list shows, on /admin/inventory/orders and on the sheet its
// Print button opens (/admin/inventory/orders/print), and that sheet's URL.
// Pure and client-bundle-safe.

import { INVENTORY_ORDERS_HREF, isOpenStatus, type Order } from './orders';

export const ORDERS_PRINT_PATH = `${INVENTORY_ORDERS_HREF}/print`;

export const ORDER_VIEWS = ['open', 'received', 'cancelled', 'all'] as const;
export type OrderView = (typeof ORDER_VIEWS)[number];

export const ORDER_VIEW_LABELS: Record<OrderView, string> = {
  open: 'Open',
  received: 'Delivered',
  cancelled: 'Cancelled',
  all: 'All',
};

export interface OrderListQuery {
  view: OrderView;
  search: string;
}

export function inView(order: Pick<Order, 'status'>, view: OrderView): boolean {
  if (view === 'all') return true;
  if (view === 'open') return isOpenStatus(order.status);
  return order.status === view;
}

function matches(order: Order, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (!q) return true;
  return [order.vendor, order.reference, order.note, ...order.lines.map((l) => l.item_name)].some(
    (s) => s?.toLowerCase().includes(q)
  );
}

export function listOrders(orders: readonly Order[], query: OrderListQuery): Order[] {
  return orders.filter((o) => inView(o, query.view) && matches(o, query.search));
}

/** The sheet for what the list is showing; defaults are left out of the URL. */
export function ordersPrintHref({ view, search }: OrderListQuery): string {
  const params = new URLSearchParams();
  if (search.trim()) params.set('search', search.trim());
  if (view !== 'open') params.set('view', view);
  const qs = params.toString();
  return qs ? `${ORDERS_PRINT_PATH}?${qs}` : ORDERS_PRINT_PATH;
}

/** What a print URL asks for; an unknown view falls back to the open orders. */
export function parseOrdersPrintQuery(params: URLSearchParams): OrderListQuery {
  const view = params.get('view');
  return {
    view: ORDER_VIEWS.find((v) => v === view) ?? 'open',
    search: params.get('search') ?? '',
  };
}

/** 'Dec 4, 2026' for an order's YYYY-MM-DD. */
export function orderDate(ymd: string): string {
  return new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
