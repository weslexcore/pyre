// The promo popup is pre-dismissed for every other spec (the suite's storage
// seeding in ./test.ts). Here the seeding is off, so it starts fresh.
//
// Time is controlled with page.clock: the popup's idle-time setup and its
// delay are timers, so the test holds the clock still and moves it by hand,
// instead of sleeping, and can say exactly when the popup may and may not be
// open however slowly the page loads.

import type { Page } from '@playwright/test';
import { uniqueEmail } from '@pyre/e2e-utils';
import promoPopups from '../src/lib/promoPopup';
import { expect, test, upstreamRequests, waitForFormReady } from './test';

test.use({ seedLocalStorage: {} });

// The popup the page picks: the first enabled one whose date window is live.
const now = new Date();
const popup = promoPopups.find(
  (p) =>
    p.enabled &&
    (!p.starts || now >= new Date(p.starts)) &&
    (!p.expires || now <= new Date(p.expires))
);
const delayMs = popup?.delayMs ?? 1_500;
// The popup sets itself up once the browser is idle: requestIdleCallback
// with a 2s timeout, or a 1.5s timer where there's none (WebKit).
const SETUP_MS = 2_000;

/** Load the page and let it finish loading, with the clock still held. */
async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('load');
}

test('appears after its delay, folds into a tab when closed, and reopens from it after a reload', async ({
  page,
}) => {
  test.skip(!popup?.promoText, 'No popup with promo text is live');
  if (!popup?.promoText) return; // narrows the type; test.skip has already ended the test

  // Installed, the fake clock still runs in real time; pausing it means a
  // slow page load can't use up the delay before the first check.
  const start = Date.now();
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start + 1_000);
  // Landing pages like /intro hide promos; the blog shows them.
  await open(page, '/blog');
  const container = page.locator('[data-component="promo-popup"]');
  const headline = container.getByText(popup.headline);
  const tab = page.getByRole('button', { name: `Reopen: ${popup.promoText}` });

  // However early setup ran, the delay hasn't passed yet.
  await page.clock.runFor(delayMs - 1);
  await expect(headline).toBeHidden();
  // Setup has certainly run and the delay has passed.
  await page.clock.runFor(SETUP_MS + 1);
  await expect(headline).toBeVisible();

  await container.getByRole('button', { name: 'Close popup' }).click();
  await page.clock.runFor(400); // the close animation
  await expect(headline).toBeHidden();
  await expect(tab).toBeVisible();

  // After a reload the popup stays closed, but the tab comes back...
  await page.reload();
  await page.waitForLoadState('load');
  await page.clock.runFor(SETUP_MS + delayMs + 1);
  await expect(tab).toBeVisible();
  await expect(headline).toBeHidden();

  // ...and brings the popup back.
  await tab.click();
  await page.clock.runFor(300); // the tab's exit animation
  await expect(headline).toBeVisible();
  // Focus moves into the popup as it opens (the clock is held). Any later, and
  // it is taken from the email field of someone who has started on it.
  await expect(container.getByRole('button', { name: 'Close popup' })).toBeFocused();
});

test('an offer shows until it ends, and not after', async ({ page }) => {
  test.skip(!popup, 'No popup is live');
  if (!popup) return; // narrows the type; test.skip has already ended the test

  // The same popup, given an end date.
  const ends = Date.now() + 60 * 60 * 1000;
  await page.route('**/blog', async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    const body = html.replace(
      / data-expires(="[^"]*")?(?=[\s>])/g,
      ` data-expires="${new Date(ends).toISOString()}"`
    );
    expect(body === html, 'the popup carries an end date').toBe(false);
    await route.fulfill({ response, body });
  });
  const headline = page.locator('[data-component="promo-popup"]').getByText(popup.headline);

  await page.clock.install({ time: ends - 60_000 });
  await page.clock.pauseAt(ends - 50_000);
  await open(page, '/blog');
  await page.clock.runFor(SETUP_MS + delayMs + 1);
  await expect(headline).toBeVisible();

  await page.clock.pauseAt(ends + 1_000);
  await page.evaluate(() => localStorage.clear());
  await open(page, '/blog');
  await page.clock.runFor(SETUP_MS + delayMs + 1);
  await expect(headline).toBeHidden();
});

test('its form signs the visitor up through the mailing-list route', async ({ page }, testInfo) => {
  test.skip(!popup?.form, 'No popup with a form is live');
  const address = uniqueEmail(testInfo, 'popup');

  await open(page, '/blog');
  const container = page.locator('[data-component="promo-popup"]');
  const form = container.locator('[data-popup-form]').filter({ visible: true });
  await expect(form).toBeVisible({ timeout: SETUP_MS + delayMs + 5_000 });

  await form.getByLabel('Email').fill(address);
  await waitForFormReady(form);
  await form.getByRole('button', { name: popup!.form!.submitLabel }).click();

  await expect(form.locator('[data-popup-success]')).toHaveText(popup!.form!.successMessage);
  const sent = await upstreamRequests(
    '/integrations/api/mailing-list/subscribe',
    (body) => body.email === address
  );
  expect(sent.map((r) => r.body)).toEqual([
    { email: address, list: 'newsletter', source: 'promo_popup' },
  ]);
});
