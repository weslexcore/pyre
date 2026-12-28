// The printable delivery checklist for /admin/inventory/orders/print: each
// order with what was ordered and what is still to come, and blank Arrived
// and Notes boxes to fill in as a delivery is unpacked.
import { orderDate } from '@/lib/inventory/order-list';
import {
  isOpenStatus,
  lineRemaining,
  lineState,
  ORDER_STATUS_LABELS,
  type Order,
  orderLabel,
} from '@/lib/inventory/orders';
import { formatQuantity } from '@/lib/inventory/rules';
import { PrintGroupRow, PrintHeader, PrintRow, PrintTable, printCell } from './PrintSheet';

const COLUMNS = [
  { label: 'Item', width: '34%' },
  { label: 'Ordered', width: '10%' },
  { label: 'Already in', width: '10%' },
  { label: 'Still to come', width: '12%' },
  { label: 'Arrived', width: '12%' },
  { label: 'Notes', width: '22%' },
];

export function InventoryOrdersPrint({
  orders,
  printedOn,
}: {
  orders: Order[];
  printedOn: string;
}) {
  return (
    <>
      <PrintHeader title="Inventory orders" printedOn={printedOn} byLabel="Received by" />
      <PrintTable columns={COLUMNS}>
        {orders.map((order) => (
          <tbody key={order.id}>
            <PrintGroupRow span={COLUMNS.length}>
              {orderLabel(order)}{' '}
              <span className="text-[8.5pt] font-normal">
                {ORDER_STATUS_LABELS[order.status]} · ordered {orderDate(order.ordered_on)}
                {order.expected_on &&
                  isOpenStatus(order.status) &&
                  ` · expected ${orderDate(order.expected_on)}`}
              </span>
              {order.note && (
                <span className="block text-[8.5pt] font-normal whitespace-pre-wrap">
                  {order.note}
                </span>
              )}
            </PrintGroupRow>
            {order.lines.map((line) => (
              <PrintRow key={line.id}>
                <td className={`${printCell} font-semibold`}>{line.item_name}</td>
                <td className={printCell}>{formatQuantity(line.quantity)}</td>
                <td className={printCell}>{formatQuantity(line.received_quantity)}</td>
                <td className={printCell}>
                  {lineState(line) === 'cancelled'
                    ? 'Cancelled'
                    : formatQuantity(lineRemaining(line))}
                </td>
                <td className={printCell} />
                <td className={printCell} />
              </PrintRow>
            ))}
          </tbody>
        ))}
      </PrintTable>
    </>
  );
}
