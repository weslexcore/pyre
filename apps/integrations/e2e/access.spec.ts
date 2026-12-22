// Who can open what: page grants decide the nav and the pages. The admin API
// checks the same grants on its own (api-access.spec.ts).

import { WATER_STAFF } from './roles';
import { expect, open, openAdminMenu, test } from './test';

test.describe('staff with one page', () => {
  test.use({ storageState: WATER_STAFF.storageState as string });

  test('see only that tool in the menu', async ({ page }) => {
    await open(page, '/admin/water');
    await expect(page).toHaveTitle(/Pyre Admin/);
    const menu = await openAdminMenu(page);
    // The tool they hold, and what everyone has.
    const hrefs = await menu
      .locator('a[href^="/admin"]')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    expect(new Set(hrefs)).toEqual(
      new Set([
        '/admin',
        '/admin/messages',
        '/admin/notifications',
        '/admin/account',
        '/admin/water',
      ])
    );
  });

  test('are told a page they lack is unauthorized', async ({ page }) => {
    await page.goto('/admin/settings');
    await expect(page.getByRole('heading', { name: 'Unauthorized' })).toBeVisible();
    await expect(page.getByText(`Signed in as ${WATER_STAFF.email}`)).toBeVisible();
  });
});
