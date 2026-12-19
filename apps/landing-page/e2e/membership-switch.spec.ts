// The founding-to-regular Unlimited switch (src/lib/membershipPhase.ts).
// The pages are rendered during the founding sale; the browser clock is set on
// either side of the cutoff and the visible page is checked, so this covers the
// inline head script and the [data-phase] CSS, not only the helpers.

import type { Page } from '@playwright/test';
import { FOUNDING_ENDS_AT } from '../src/lib/membershipPhase';
import { expect, test } from './test';

const CUTOFF = new Date(FOUNDING_ENDS_AT).getTime();
const FOUNDING_CHECKOUT = 'a[href*="momence.com/m/943595"]:visible';
const REGULAR_CHECKOUT = 'a[href*="momence.com/m/1012456"]:visible';

// These start from the founding phase, which the server renders only before the
// cutoff by its own clock. After that they can't run; #403 deletes the spec.
const SERVER_FOUNDING_ONLY = 'the server renders the regular phase after the cutoff';

const PAGES = ['/', '/unlimited', '/intro', '/hi', '/events', '/bft', '/embody', '/humble-haven'];

async function visibleText(page: Page) {
  return page.locator('body').innerText();
}

test.describe('after the founding cutoff', () => {
  for (const path of PAGES) {
    test(`${path} shows no founding offer`, async ({ page }) => {
      await page.clock.install({ time: CUTOFF + 5_000 });
      await page.goto(path);
      await expect(page.locator('html')).toHaveAttribute('data-membership', 'regular');
      expect(await visibleText(page)).not.toMatch(/founding/i);
      await expect(page.locator(FOUNDING_CHECKOUT)).toHaveCount(0);
    });
  }

  test('/unlimited checks out with the regular membership', async ({ page }) => {
    await page.clock.install({ time: CUTOFF + 5_000 });
    await page.goto('/unlimited');
    await expect(page.locator(REGULAR_CHECKOUT)).toHaveCount(1);
  });
});

test('before the cutoff, /unlimited still sells the founding membership', async ({ page }) => {
  test.skip(Date.now() >= CUTOFF, SERVER_FOUNDING_ONLY);
  await page.clock.install({ time: CUTOFF - 60 * 60 * 1000 });
  await page.goto('/unlimited');
  await expect(page.locator(FOUNDING_CHECKOUT)).toHaveCount(1);
  await expect(page.locator(REGULAR_CHECKOUT)).toHaveCount(0);
});

test('a page left open over midnight switches without a reload', async ({ page }) => {
  test.skip(Date.now() >= CUTOFF, SERVER_FOUNDING_ONLY);
  await page.clock.install({ time: CUTOFF - 30_000 });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-membership', 'founding');
  await page.clock.runFor(60_000);
  await expect(page.locator('html')).toHaveAttribute('data-membership', 'regular');
  expect(await visibleText(page)).not.toMatch(/founding/i);
});
