import { describe, expect, it, vi } from 'vitest';
import type { Order, OrderLine } from '@/lib/inventory/orders';

vi.mock('@/lib/db', () => ({ getDb: () => null }));

const ORDER = '44444444-4444-4444-8444-444444444444';
const LINE_A = '33333333-3333-4333-8333-333333333333';
const LINE_B = '55555555-5555-4555-8555-555555555555';
const ITEM_A = '11111111-1111-4111-8111-111111111111';
const ITEM_B = '22222222-2222-4222-8222-222222222222';

function line(patch: Partial<OrderLine> = {}): OrderLine {
  return {
    id: LINE_A,
    order_id: ORDER,
    item_id: ITEM_A,
    item_name: 'Towels',
    quantity: 50,
    unit_cost_cents: null,
    received_quantity: 0,
    cancelled: false,
    position: 0,
    receipts: [],
    ...patch,
  };
}

let current: Order;
function setOrder(lines: OrderLine[]) {
  current = {
    id: ORDER,
    vendor: 'Uline',
    reference: 'A-12',
    note: null,
    ordered_on: '2026-12-01',
    expected_on: null,
    status: 'ordered',
    created_by: 'a@x.com',
    created_at: '',
    updated_at: '',
    lines,
  };
}

vi.mock('@/lib/inventory/order-store', () => ({
  loadOrder: async (_db: unknown, id: string) => (id === ORDER ? current : null),
  loadOrders: async () => [current],
  orderEmails: () => [],
}));

const { proposeOrderCreate, proposeOrderReceive, proposeOrderUpdate } = await import('./orders');
const { readRequest } = await import('./actions');

const MANAGER = { isAdmin: true, pages: ['/admin/inventory'] };
const STAFF = { isAdmin: false, pages: ['/admin/inventory'] };

/** A client whose inventory select answers with the given items. */
function db(items: { id: string; name: string }[] = []) {
  return {
    from: () => ({
      select: () => ({
        in: async () => ({
          data: items.map((i) => ({ ...i, active: true, unit_cost_cents: 450 })),
          error: null,
        }),
      }),
    }),
  } as never;
}

describe('proposeOrderCreate', () => {
  it('records the request the orders route takes, for someone who manages inventory', async () => {
    const result = await proposeOrderCreate(db([{ id: ITEM_A, name: 'Towels' }]), MANAGER, {
      vendor: 'Uline',
      lines: [{ itemId: ITEM_A, quantity: 12 }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal.steps).toEqual([
      {
        method: 'POST',
        path: '/api/admin/inventory-orders',
        body: {
          vendor: 'Uline',
          reference: null,
          note: null,
          expectedOn: null,
          lines: [{ itemId: ITEM_A, quantity: 12, unitCostCents: null }],
        },
      },
    ]);
    expect(result.proposal.details[0]).toBe('12 × Towels at $4.50 each');
  });

  it('refuses without inventory:manage, and an item not on the list', async () => {
    expect(
      (await proposeOrderCreate(db(), STAFF, { lines: [{ itemId: ITEM_A, quantity: 1 }] })).ok
    ).toBe(false);
    expect(
      await proposeOrderCreate(db(), MANAGER, { lines: [{ itemId: ITEM_A, quantity: 1 }] })
    ).toMatchObject({ ok: false, error: expect.stringContaining('No inventory item') });
  });
});

describe('a line not on the inventory list', () => {
  it('is ordered by name and needs no item', async () => {
    const result = await proposeOrderCreate(db(), MANAGER, {
      vendor: 'Fire Co',
      lines: [{ name: 'Fire pit', quantity: 1, unitCostCents: 89900 }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal.steps[0].body.lines).toEqual([
      { itemId: null, name: 'Fire pit', quantity: 1, unitCostCents: 89900 },
    ]);
    expect(result.proposal.details[0]).toContain('not on the inventory list');
  });

  it('is received on the order, with no stock', async () => {
    setOrder([line({ item_id: null, item_name: 'Fire pit', quantity: 1 })]);
    const result = await proposeOrderReceive(db(), STAFF, { orderId: ORDER });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal.steps[0].body).toEqual({ receipts: [{ lineId: LINE_A, quantity: 1 }] });
    expect(result.proposal.details.at(-1)).toContain('no stock changes');
  });
});

describe('proposeOrderUpdate', () => {
  it('turns lineId into the route’s id and describes the change', async () => {
    setOrder([line(), line({ id: LINE_B, item_id: ITEM_B, item_name: 'Cups', quantity: 10 })]);
    const result = await proposeOrderUpdate(db(), MANAGER, {
      orderId: ORDER,
      updateLines: [{ lineId: LINE_B, cancelled: true }],
      rationale: 'out of stock at the vendor',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal.steps[0]).toEqual({
      method: 'PATCH',
      path: '/api/admin/inventory-orders',
      query: { id: ORDER },
      body: { updateLines: [{ id: LINE_B, cancelled: true }] },
    });
    expect(result.proposal.details).toEqual(['Cups: cancel what has not come (0 of 10 in)']);
  });

  it('refuses removing a line that has had a delivery, and a line from another order', async () => {
    setOrder([
      line({
        received_quantity: 5,
        receipts: [
          {
            id: 'r',
            line_id: LINE_A,
            quantity: 5,
            received_by: 'a@x.com',
            received_at: '',
            suggestion_id: null,
          },
        ],
      }),
    ]);
    expect(
      await proposeOrderUpdate(db(), MANAGER, { orderId: ORDER, removeLines: [LINE_A] })
    ).toMatchObject({ ok: false, error: expect.stringContaining('not removed') });
    expect(
      (
        await proposeOrderUpdate(db(), MANAGER, {
          orderId: ORDER,
          updateLines: [{ lineId: LINE_B, quantity: 3 }],
        })
      ).ok
    ).toBe(false);
  });
});

describe('proposeOrderReceive', () => {
  it('receives everything still to come when given only the order, for anyone with the page', async () => {
    setOrder([
      line({ received_quantity: 20 }),
      line({ id: LINE_B, item_id: ITEM_B, item_name: 'Cups', quantity: 10 }),
    ]);
    const result = await proposeOrderReceive(db(), STAFF, { orderId: ORDER });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal.summary).toBe('Mark Uline #A-12 delivered');
    expect(result.proposal.steps[0].body).toEqual({
      receipts: [
        { lineId: LINE_A, quantity: 30 },
        { lineId: LINE_B, quantity: 10 },
      ],
    });
  });

  it('takes part of one line when the order came piecemeal', async () => {
    setOrder([line(), line({ id: LINE_B, item_id: ITEM_B, item_name: 'Cups', quantity: 10 })]);
    const result = await proposeOrderReceive(db(), STAFF, {
      orderId: ORDER,
      receipts: [{ lineId: LINE_B, quantity: 6 }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal.details[0]).toBe('Cups: 6 arrived (6 of 10 in)');
    expect(result.proposal.summary).toContain('Delivery on Uline #A-12');
  });

  it('refuses a cancelled line and a line with nothing left to come', async () => {
    setOrder([line({ cancelled: true })]);
    expect(
      (await proposeOrderReceive(db(), STAFF, { orderId: ORDER, receipts: [{ lineId: LINE_A }] }))
        .ok
    ).toBe(false);
    setOrder([line({ received_quantity: 50 })]);
    expect((await proposeOrderReceive(db(), STAFF, { orderId: ORDER })).ok).toBe(false);
  });
});

describe('readRequest', () => {
  it('lets the order and receipt routes be replayed', () => {
    for (const step of [
      { method: 'POST', path: '/api/admin/inventory-orders', body: {} },
      { method: 'PATCH', path: '/api/admin/inventory-orders', query: { id: ORDER }, body: {} },
      { method: 'POST', path: '/api/admin/inventory-order-receipts', body: {} },
    ]) {
      expect(readRequest({ request: { steps: [step] } } as never)).not.toBeNull();
    }
    expect(
      readRequest({
        request: { steps: [{ method: 'DELETE', path: '/api/admin/inventory-orders', body: {} }] },
      } as never)
    ).toBeNull();
  });
});
