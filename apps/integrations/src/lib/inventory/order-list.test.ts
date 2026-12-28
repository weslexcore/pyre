import { describe, expect, it } from 'vitest';
import {
  listOrders,
  type OrderListQuery,
  ordersPrintHref,
  parseOrdersPrintQuery,
} from './order-list';
import type { Order, OrderStatus } from './orders';

const order = (vendor: string, status: OrderStatus, item: string) =>
  ({ id: vendor, vendor, status, lines: [{ item_name: item }] }) as Order;

const ORDERS = [
  order('Uline', 'ordered', 'Towels'),
  order('Log Co', 'partial', 'Birch logs'),
  order('Salt Co', 'received', 'Sea salt'),
  order('Old Co', 'cancelled', 'Towels'),
];

const vendors = (query: OrderListQuery) => listOrders(ORDERS, query).map((o) => o.vendor);

describe('listOrders', () => {
  it('open is anything still waiting on a delivery', () => {
    expect(vendors({ view: 'open', search: '' })).toEqual(['Uline', 'Log Co']);
    expect(vendors({ view: 'received', search: '' })).toEqual(['Salt Co']);
  });

  it('searches the items on an order, within the view', () => {
    expect(vendors({ view: 'open', search: 'towel' })).toEqual(['Uline']);
    expect(vendors({ view: 'all', search: 'towel' })).toEqual(['Uline', 'Old Co']);
  });
});

describe('the print URL', () => {
  it.each<OrderListQuery>([
    { view: 'open', search: '' },
    { view: 'all', search: 'salt & co' },
  ])('reads back what the list asked for: %j', (query) => {
    const url = new URL(ordersPrintHref(query), 'https://x.test');
    expect(parseOrdersPrintQuery(url.searchParams)).toEqual(query);
  });

  it('falls back to open orders', () => {
    expect(parseOrdersPrintQuery(new URLSearchParams('view=huh')).view).toBe('open');
  });
});
