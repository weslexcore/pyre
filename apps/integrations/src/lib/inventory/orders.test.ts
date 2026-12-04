import { describe, expect, it } from 'vitest';
import {
  lineProgress,
  lineRemaining,
  lineState,
  type Order,
  type OrderLine,
  onOrderByItem,
  orderLabel,
  orderStatus,
  orderTotalCents,
  parseOrderCreate,
  parseOrderPatch,
  parseReceipts,
} from './orders';

const ITEM_A = '11111111-1111-4111-8111-111111111111';
const ITEM_B = '22222222-2222-4222-8222-222222222222';
const LINE = '33333333-3333-4333-8333-333333333333';

function line(patch: Partial<OrderLine> = {}): OrderLine {
  return {
    id: LINE,
    order_id: 'o',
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

function order(lines: OrderLine[], patch: Partial<Order> = {}): Order {
  return {
    id: 'o',
    vendor: null,
    reference: null,
    note: null,
    ordered_on: '2026-12-04',
    expected_on: null,
    status: orderStatus(lines),
    created_by: 'a@x.com',
    created_at: '',
    updated_at: '',
    lines,
    ...patch,
  };
}

describe('lines and order status', () => {
  it('follows a line from waiting to partly in to all in', () => {
    expect(lineState(line())).toBe('waiting');
    expect(lineState(line({ received_quantity: 20 }))).toBe('partial');
    expect(lineRemaining(line({ received_quantity: 20 }))).toBe(30);
    expect(lineState(line({ received_quantity: 50 }))).toBe('received');
    // Vendors over-ship: still received, nothing left to come.
    expect(lineRemaining(line({ received_quantity: 60 }))).toBe(0);
    expect(lineProgress(line({ received_quantity: 20 }))).toBe('20 of 50 in');
  });

  it('treats a cancelled line as done, with nothing left to come', () => {
    expect(lineState(line({ cancelled: true }))).toBe('cancelled');
    expect(lineRemaining(line({ cancelled: true, received_quantity: 10 }))).toBe(0);
    expect(lineProgress(line({ cancelled: true, received_quantity: 10 }))).toBe(
      'cancelled (10 of 50 in)'
    );
  });

  it('mirrors the database rule for an order', () => {
    expect(orderStatus([line(), line()])).toBe('ordered');
    expect(orderStatus([line({ received_quantity: 50 }), line()])).toBe('partial');
    expect(orderStatus([line({ received_quantity: 50 }), line({ cancelled: true })])).toBe(
      'received'
    );
    expect(orderStatus([line({ cancelled: true }), line({ cancelled: true })])).toBe('cancelled');
    expect(orderStatus([line({ received_quantity: 5, cancelled: true })])).toBe('received');
  });

  it('adds up what is still on order per item across open orders', () => {
    const open = order([
      line({ received_quantity: 20 }),
      line({ item_id: ITEM_B, quantity: 5, cancelled: true }),
    ]);
    const another = order([line({ quantity: 10 })]);
    const done = order([line({ received_quantity: 50 })]);
    const map = onOrderByItem([open, another, done]);
    expect(map.get(ITEM_A)).toBe(40);
    expect(map.has(ITEM_B)).toBe(false);
  });

  it('values an order from its line costs, leaving out cancelled lines', () => {
    expect(orderTotalCents(order([line()]))).toBeNull();
    expect(
      orderTotalCents(
        order([line({ unit_cost_cents: 120 }), line({ unit_cost_cents: 999, cancelled: true })])
      )
    ).toBe(6000);
  });

  it('labels an order by vendor and number, else by date', () => {
    expect(orderLabel({ vendor: 'Uline', reference: 'A-12', ordered_on: '2026-12-04' })).toBe(
      'Uline #A-12'
    );
    expect(
      orderLabel({
        vendor: 'Uline',
        reference: 'https://track.example/1',
        ordered_on: '2026-12-04',
      })
    ).toBe('Uline');
    expect(orderLabel({ vendor: null, reference: null, ordered_on: '2026-12-04' })).toBe(
      'Order of Dec 4'
    );
  });
});

describe('request bodies', () => {
  it('takes a new order with lines', () => {
    const parsed = parseOrderCreate({
      vendor: ' Uline ',
      expectedOn: '2026-12-10',
      lines: [{ itemId: ITEM_A, quantity: '12', unitCostCents: 450 }],
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        vendor: 'Uline',
        reference: null,
        note: null,
        expectedOn: '2026-12-10',
        lines: [{ itemId: ITEM_A, quantity: 12, unitCostCents: 450 }],
      },
    });
  });

  it('refuses an order with no lines, a zero quantity, or the same item twice', () => {
    expect(parseOrderCreate({ lines: [] }).ok).toBe(false);
    expect(parseOrderCreate({ lines: [{ itemId: ITEM_A, quantity: 0 }] }).ok).toBe(false);
    expect(
      parseOrderCreate({
        lines: [
          { itemId: ITEM_A, quantity: 1 },
          { itemId: ITEM_A, quantity: 2 },
        ],
      }).ok
    ).toBe(false);
    expect(parseOrderCreate({ lines: [{ itemId: 'towels', quantity: 2 }] }).ok).toBe(false);
  });

  it('takes a line for something the list does not track, by name', () => {
    const parsed = parseOrderCreate({
      lines: [
        { name: '  New   fire pit ', quantity: 1, unitCostCents: 89900 },
        { itemId: ITEM_A, quantity: 2 },
      ],
    });
    expect(parsed.ok && parsed.value.lines).toEqual([
      { itemId: null, name: 'New fire pit', quantity: 1, unitCostCents: 89900 },
      { itemId: ITEM_A, quantity: 2, unitCostCents: null },
    ]);
    expect(parseOrderCreate({ lines: [{ name: '   ', quantity: 1 }] }).ok).toBe(false);
    expect(parseOrderCreate({ lines: [{ quantity: 1 }] }).ok).toBe(false);
    expect(parseOrderPatch({ addLines: [{ name: 'Heater element', quantity: 2 }] })).toEqual({
      ok: true,
      value: {
        addLines: [{ itemId: null, name: 'Heater element', quantity: 2, unitCostCents: null }],
      },
    });
  });

  it('leaves a line not on the list out of what is on order per item', () => {
    expect(
      onOrderByItem([order([line({ item_id: null, item_name: 'Fire pit', quantity: 1 })])]).size
    ).toBe(0);
  });

  it('takes a patch with only the keys given', () => {
    expect(parseOrderPatch({ note: 'call first' })).toEqual({
      ok: true,
      value: { note: 'call first' },
    });
    expect(
      parseOrderPatch({ updateLines: [{ id: LINE, cancelled: true }], removeLines: [] })
    ).toEqual({
      ok: true,
      value: { updateLines: [{ id: LINE, cancelled: true }], removeLines: [] },
    });
    expect(parseOrderPatch({}).ok).toBe(false);
    expect(parseOrderPatch({ updateLines: [{ id: LINE }] }).ok).toBe(false);
    expect(parseOrderPatch({ cancel: false }).ok).toBe(false);
  });

  it('takes receipts per line, or a whole order', () => {
    expect(parseReceipts({ receipts: [{ lineId: LINE, quantity: 6 }, { lineId: LINE }] })).toEqual({
      ok: true,
      value: {
        orderId: null,
        receipts: [
          { lineId: LINE, quantity: 6 },
          { lineId: LINE, quantity: null },
        ],
      },
    });
    expect(parseReceipts({ orderId: ITEM_A })).toEqual({
      ok: true,
      value: { orderId: ITEM_A, receipts: [] },
    });
    expect(parseReceipts({ receipts: [{ lineId: LINE, quantity: -1 }] }).ok).toBe(false);
    expect(parseReceipts({}).ok).toBe(false);
  });
});
