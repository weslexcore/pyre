// Ordering stock: a manager places an order, staff receive it when it comes,
// and what arrived is added to the item's count.

import { uniqueTag } from '@pyre/e2e-utils';
import { MANAGER, STAFF } from './roles';
import { expect, open, test } from './test';

test.use({ storageState: MANAGER.storageState as string });

test('an order placed by a manager is received by staff into stock', async ({
  page,
  pageAs,
  db,
}, testInfo) => {
  const name = uniqueTag(testInfo, 'Birch logs');
  const vendor = uniqueTag(testInfo, 'Log Co');
  const { data: item } = await db
    .from('inventory')
    .insert({ name, in_stock: 3, active: true, created_by: 'e2e' })
    .select('id')
    .single()
    .throwOnError();
  const stock = async () =>
    (await db.from('inventory').select('in_stock').eq('id', item.id).single().throwOnError()).data
      .in_stock;

  try {
    await open(page, '/admin/inventory/orders');
    await page.getByRole('button', { name: 'New order' }).click();
    await page.getByLabel('Vendor', { exact: true }).selectOption({ label: 'New vendor…' });
    await page.getByPlaceholder("New vendor's name").fill(vendor);
    await page.getByRole('combobox', { name: 'Item' }).selectOption(item.id);
    await page.getByLabel('Quantity').fill('5');
    await page.getByRole('button', { name: 'Place order' }).click();
    await expect(page.getByText(vendor)).toBeVisible();
    expect(await stock()).toBe(3);

    // The filter menu and the printed checklist, narrowed to this order.
    await page.getByLabel('Search orders').fill(vendor);
    await page.getByRole('button', { name: 'Filter: Open' }).click();
    await page.getByRole('menuitemradio', { name: /^Delivered/ }).click();
    await expect(page.getByText(vendor)).toHaveCount(0);
    await page.getByRole('button', { name: 'Filter: Delivered' }).click();
    await page.getByRole('menuitemradio', { name: /^All/ }).click();
    const print = page.getByRole('link', { name: 'Print orders' });
    await expect(print).toHaveAttribute('href', /search=.*view=all/);
    await open(page, (await print.getAttribute('href')) as string);
    await expect(page.getByRole('rowheader')).toHaveCount(1);
    await expect(page.getByRole('rowheader')).toContainText(vendor);
    await expect(page.getByRole('row').filter({ hasText: name })).toContainText('5');

    const staff = await pageAs(STAFF);
    await open(staff, '/admin/inventory/orders');
    await staff.getByLabel('Search orders').fill(vendor);
    await staff.getByRole('button', { name: 'Received', exact: true }).click();
    // Two of the five came.
    await staff.getByLabel('How many arrived').fill('2');
    await staff.getByRole('button', { name: 'Add to stock' }).click();
    await expect(staff.getByText(/^\+2 received by/)).toBeVisible();
    await expect.poll(stock).toBe(5);

    // A miscount is taken back out, after the browser's own confirm().
    staff.on('dialog', (dialog) => void dialog.accept());
    await staff.getByRole('button', { name: 'Undo' }).click();
    await expect(staff.getByText(/^\+2 received by/)).toHaveCount(0);
    await expect.poll(stock).toBe(3);

    // All of it at once, after the same confirm().
    await staff.getByRole('button', { name: 'Everything arrived' }).click();
    await expect.poll(stock).toBe(8);
  } finally {
    // An order can't be deleted while it has deliveries on it.
    const { data: lines } = await db
      .from('inventory_purchase_order_lines')
      .select('id')
      .eq('item_id', item.id)
      .throwOnError();
    await db
      .from('inventory_purchase_order_receipts')
      .delete()
      .in(
        'line_id',
        lines.map((l) => l.id)
      )
      .throwOnError();
    await db.from('inventory_purchase_orders').delete().eq('vendor', vendor).throwOnError();
    await db.from('inventory').delete().eq('id', item.id).throwOnError();
  }
});
