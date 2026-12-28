// The founding membership ends by itself: pages built while it was on switch
// to the standard membership once the visitor's clock passes the deadline.
// Remove with src/lib/offer-phase.ts.

import { FOUNDING_ENDS_AT } from '../src/lib/offer-phase';
import { expect, test } from './test';

const PAGES = ['/', '/unlimited', '/intro', '/hi', '/events', '/bft'];

test('once the founding offer has ended, no page sells it', async ({ page }) => {
  await page.clock.setFixedTime(Date.parse(FOUNDING_ENDS_AT));

  for (const path of PAGES) {
    await page.goto(path);
    await expect(page.locator('html')).toHaveAttribute('data-offer-phase', 'standard');
    // What people can read: text that is hidden is not part of it.
    await expect(page.locator('body'), path).not.toHaveText(
      /founding unlimited|founding rate|become a founding|locked in for life|\$199|Jan 6/i,
      { useInnerText: true }
    );
  }

  await page.goto('/unlimited');
  await expect(page).not.toHaveTitle(/founding/i);
  const checkout = page.locator('#join');
  await expect(checkout).toContainText('$219', { useInnerText: true });
  await expect(checkout.getByRole('link', { name: /Join the Unlimited membership/ })).toBeVisible();
});
