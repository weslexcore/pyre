// The founding membership ends by itself at the end of January 6; credit prices
// and opening hours change by themselves at the start of that day. Pages built
// before then switch once the visitor's clock gets there. Remove with
// src/lib/offer-phase.ts.

import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import { FOUNDING_ENDS_AT, NEW_RATES_AT } from '../src/lib/offer-phase';
import { expect, test } from './test';

test.beforeEach(({ page }) => page.clock.setFixedTime(Date.parse(FOUNDING_ENDS_AT)));

// One page to a test: leaving a page while it is still fetching logs an error.
// The device makes no difference to which copy is on, so these run on one.
for (const path of ['/', '/intro', '/hi', '/events', '/bft']) {
  test(`once the founding offer has ended, ${path} no longer sells it`, {
    tag: DESKTOP_ONLY_TAG,
  }, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator('html')).toHaveAttribute('data-offer-phase', 'standard');
    // What people can read: text that is hidden is not part of it.
    await expect(page.locator('body')).not.toHaveText(
      /founding unlimited|founding rate|become a founding|locked in for life|\$199|Jan 6/i,
      { useInnerText: true }
    );
  });
}

test('once the founding offer has ended, the new membership is on sale', async ({ page }) => {
  await page.goto('/unlimited');
  await expect(page).not.toHaveTitle(/founding/i);
  await expect(page.locator('body')).not.toHaveText(/founding|\$199|Jan 6/i, {
    useInnerText: true,
  });
  const checkout = page.locator('#join');
  await expect(checkout).toContainText('$219', { useInnerText: true });
  // Its own Momence product, not the founding one.
  await expect(
    checkout.getByRole('link', { name: /Join the Unlimited membership/ })
  ).toHaveAttribute('href', /momence\.com\/m\/1012456/);
});

test('on the last day of the founding offer, the new hours are already on', async ({ page }) => {
  await page.clock.setFixedTime(Date.parse(NEW_RATES_AT));
  await page.goto('/hi');
  const body = page.locator('body');
  await expect(body).toContainText('Founding Unlimited', { useInnerText: true });
  await expect(body).toContainText('10AM–9PM', { useInnerText: true });
  await expect(body).not.toContainText('8AM–12PM', { useInnerText: true });
});

test('on the last day of the founding offer, credits already sell at the new prices only', {
  tag: DESKTOP_ONLY_TAG,
}, async ({ page }) => {
  await page.clock.setFixedTime(Date.parse(NEW_RATES_AT));
  await page.goto('/');
  const credits = page.locator('#sessions');
  await expect(credits).toContainText('$185', { useInnerText: true });
  await expect(credits).not.toContainText('$165', { useInnerText: true });
});
