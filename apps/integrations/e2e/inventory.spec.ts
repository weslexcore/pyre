// Inventory: counting stock inline (the job staff do), the low-stock alert
// to admins, the due-for-count and re-order views, and who may configure.
// Each test seeds items of its own under a unique tag and searches for it.

import type { Page } from '@playwright/test';
import { DESKTOP_ONLY_TAG, expectNoSidewaysScroll, uniqueTag } from '@pyre/e2e-utils';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ADMIN, MANAGER, STAFF } from './roles';
import { expect, open, test } from './test';

test.use({ storageState: STAFF.storageState as string });

const DAY = 24 * 60 * 60 * 1000;

interface ItemInput {
  name: string;
  in_stock?: number;
  reorder_at?: number | null;
  count_every_days?: number | null;
  last_counted_at?: string | null;
  category?: string;
  location?: string;
  count_instructions?: string;
}

async function seedItem(db: SupabaseClient, input: ItemInput): Promise<string> {
  const { data, error } = await db
    .from('inventory')
    .insert({
      in_stock: 10,
      reorder_at: null,
      count_every_days: 7,
      last_counted_at: new Date().toISOString(),
      created_by: 'e2e',
      active: true,
      ...input,
    })
    .select('id')
    .single();
  expect(error).toBeNull();
  return (data as { id: string }).id;
}

/** Open the list narrowed to this test's items. */
async function openFiltered(page: Page, search: string, path = '/admin/inventory') {
  await open(page, path);
  await page
    .getByRole('searchbox', { name: 'Search inventory' })
    .or(page.getByLabel('Search inventory'))
    .first()
    .fill(search);
}

const row = (page: Page, name: string) => page.getByRole('row').filter({ hasText: name });

test('counting an item saves the count and its history', async ({ page, db }, testInfo) => {
  const name = uniqueTag(testInfo, 'Towels');
  const id = await seedItem(db, { name, in_stock: 10 });
  await openFiltered(page, name);

  await row(page, name)
    .getByRole('button', { name: `In stock for ${name}: 10. Edit` })
    .click();
  await row(page, name).getByLabel(`In stock for ${name}`, { exact: true }).fill('7');
  await page.keyboard.press('Enter');
  await expect(
    row(page, name).getByRole('button', { name: `In stock for ${name}: 7. Edit` })
  ).toBeVisible();

  await expect
    .poll(
      async () =>
        (await db.from('inventory').select('in_stock, last_counted_by').eq('id', id).single()).data
    )
    .toEqual({ in_stock: 7, last_counted_by: STAFF.email });
  await expect
    .poll(
      async () =>
        (await db.from('inventory_history').select('in_stock, changed_by').eq('item_id', id)).data
    )
    .toContainEqual({ in_stock: 7, changed_by: STAFF.email });
});

test(
  'dropping to the re-order level tells the admins, once per drop',
  { tag: DESKTOP_ONLY_TAG },
  async ({ page, db }, testInfo) => {
    const name = uniqueTag(testInfo, 'Electrolytes');
    const id = await seedItem(db, { name, in_stock: 10, reorder_at: 5 });
    const count = async (in_stock: number) => {
      const response = await page.request.patch(`/api/admin/inventory?id=${id}`, {
        data: { in_stock },
      });
      expect(response.status()).toBe(200);
    };
    // The admin's low-stock alerts for this item. The PATCH awaits the
    // notifier, so each answer is final when the count returns. A new alert
    // supersedes the unread old one, so a fresh alert shows as a new row id.
    const alertsToAdmin = async () => {
      const { data } = await db
        .from('staff_notifications')
        .select('id')
        .eq('source_id', id)
        .eq('kind', 'inventory_low')
        .eq('recipient_email', ADMIN.email);
      return (data ?? []).map((n) => n.id as string);
    };

    // Still above the level: nobody is told. Then it crosses: one alert.
    await count(8);
    expect(await alertsToAdmin()).toEqual([]);
    await count(4);
    const first = await alertsToAdmin();
    expect(first).toHaveLength(1);

    // Already low: a further drop is not news, and the alert is left as it was.
    await count(3);
    expect(await alertsToAdmin()).toEqual(first);

    // Restocked, then low again: that is news.
    await count(10);
    await count(2);
    const second = await alertsToAdmin();
    expect(second).toHaveLength(1);
    expect(second).not.toEqual(first);
  }
);

test('the due-for-count and re-order views, by button and by link', async ({
  page,
  db,
}, testInfo) => {
  const tag = uniqueTag(testInfo, 'Views');
  const due = `${tag} due`;
  const low = `${tag} low`;
  const fine = `${tag} fine`;
  await seedItem(db, {
    name: due,
    count_every_days: 7,
    last_counted_at: new Date(Date.now() - 30 * DAY).toISOString(),
  });
  await seedItem(db, { name: low, in_stock: 1, reorder_at: 5 });
  await seedItem(db, { name: fine, in_stock: 10, reorder_at: 2 });

  await openFiltered(page, tag);
  await expect(row(page, fine)).toBeVisible();
  await page.getByRole('button', { name: 'Filter: All' }).click();
  await page.getByRole('menuitemradio', { name: /^Due for a count/ }).click();
  await expect(row(page, due)).toBeVisible();
  await expect(row(page, fine)).toHaveCount(0);
  await page.getByRole('button', { name: 'Filter: Due for a count' }).click();
  await page.getByRole('menuitemradio', { name: /^Needs re-order/ }).click();
  await expect(row(page, low)).toBeVisible();
  await expect(row(page, due)).toHaveCount(0);

  // The low-stock alert links here.
  await openFiltered(page, tag, '/admin/inventory?filter=reorder');
  await expect(row(page, low)).toBeVisible();
  await expect(row(page, fine)).toHaveCount(0);
});

test('the filter menu narrows by category and shows every field', async ({
  page,
  db,
}, testInfo) => {
  const tag = uniqueTag(testInfo, 'Menu');
  const soap = `${tag} soap`;
  const salt = `${tag} salt`;
  await seedItem(db, { name: soap, category: `${tag} cleaning` });
  await seedItem(db, { name: salt });

  await openFiltered(page, tag);
  await expect(row(page, salt)).toBeVisible();
  await page.getByRole('button', { name: 'Filter: All' }).click();
  await page.getByLabel('Filter by category').selectOption(`${tag} cleaning`);
  await expect(row(page, salt)).toHaveCount(0);
  await expect(row(page, soap)).toBeVisible();
  await expect(page.getByRole('button', { name: `Filter: All, ${tag} cleaning` })).toBeVisible();

  await page.getByRole('checkbox', { name: 'Show all fields' }).check();
  await expect(page.getByRole('columnheader', { name: /^Category/ })).toBeVisible();
  await expectNoSidewaysScroll(page);
});

test('the count sheet prints the items showing, area by area', async ({ page, db }, testInfo) => {
  const tag = uniqueTag(testInfo, 'Sheet');
  const cups = `${tag} cups`;
  const mops = `${tag} mops`;
  await seedItem(db, {
    name: cups,
    category: 'Bar',
    location: `${tag} front desk`,
    count_instructions: 'Count full sleeves only',
  });
  await seedItem(db, { name: mops, category: 'Cleaning', location: `${tag} storage` });
  const other = `${uniqueTag(testInfo, 'Elsewhere')}`;
  await seedItem(db, { name: other });

  await openFiltered(page, tag);
  await expect(row(page, cups)).toBeVisible();
  const link = page.getByRole('link', { name: 'Print count sheet' });
  await expect(link).toHaveAttribute('href', /search=/);
  await open(page, (await link.getAttribute('href')) as string);

  await expect(row(page, cups)).toContainText('Count full sleeves only');
  await expect(row(page, cups)).toContainText('Bar');
  await expect(page.getByRole('rowheader', { name: `${tag} front desk (1 item)` })).toBeVisible();
  await expect(page.getByRole('rowheader', { name: `${tag} storage (1 item)` })).toBeVisible();
  await expect(row(page, other)).toHaveCount(0);

  await page.getByRole('link', { name: 'No groups' }).click();
  await expect(page.getByRole('link', { name: 'No groups' })).toHaveAttribute(
    'aria-current',
    'true'
  );
  await expect(page.getByRole('rowheader')).toHaveCount(0);
  await expect(row(page, mops)).toBeVisible();
});

test.describe('staff', { tag: DESKTOP_ONLY_TAG }, () => {
  test('can count, but not configure, add or delete', async ({ page, db }, testInfo) => {
    const id = await seedItem(db, { name: uniqueTag(testInfo, 'Staff limits') });
    expect(
      (
        await page.request.patch(`/api/admin/inventory?id=${id}`, { data: { in_stock: 9 } })
      ).status()
    ).toBe(200);
    expect(
      (
        await page.request.patch(`/api/admin/inventory?id=${id}`, { data: { reorder_at: 3 } })
      ).status()
    ).toBe(403);
    expect(
      (await page.request.post('/api/admin/inventory', { data: { name: 'Nope' } })).status()
    ).toBe(403);
    expect((await page.request.delete(`/api/admin/inventory?id=${id}`)).status()).toBe(403);
  });
});

test.describe('a manager', () => {
  test.use({ storageState: MANAGER.storageState as string });

  test('adds an item, configures it, and deletes it', async ({ page, db }, testInfo) => {
    const name = uniqueTag(testInfo, 'Sea salt');
    await open(page, '/admin/inventory');
    await page.getByRole('button', { name: 'Add item', exact: true }).click();
    await page.getByLabel('New item name').fill(name);
    await page.keyboard.press('Enter');

    await expect
      .poll(async () => (await db.from('inventory').select('id').eq('name', name)).data?.length)
      .toBe(1);
    const { data: item } = await db.from('inventory').select('id').eq('name', name).single();
    const id = (item as { id: string }).id;

    const configure = await page.request.patch(`/api/admin/inventory?id=${id}`, {
      data: { reorder_at: 4, vendor: 'Salt Co' },
    });
    expect(configure.status()).toBe(200);

    // A page of its own, once its list has arrived: a list landing under an
    // open menu closes it.
    const listed = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/admin/inventory'
    );
    await open(page, '/admin/inventory');
    await (await listed).finished();
    await page.getByLabel('Search inventory').fill(name);
    await expect(row(page, name)).toHaveCount(1);
    // By keyboard, as the menu supports. Delete is last, so ArrowUp wraps to
    // it. Deleting asks with the browser's own confirm().
    page.on('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: `Options for ${name}` }).click();
    await expect(page.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(row(page, name)).toHaveCount(0);
    await expect
      .poll(async () => (await db.from('inventory').select('id').eq('id', id)).data)
      .toEqual([]);
  });
});
