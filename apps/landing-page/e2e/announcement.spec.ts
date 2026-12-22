// The announcement bar over every public page.

import { expect, test } from './test';

const PAGE = '/privacy-policy';
const DAY_MS = 24 * 60 * 60 * 1000;

test('the page makes room for the announcement before it opens, and closes up for good once it is dismissed', async ({
  page,
  request,
}) => {
  // The announcement ends on a date, and this test must not: the browser is
  // set to three days before it.
  const html = await (await request.get(PAGE)).text();
  test.skip(!html.includes('data-banner-id='), 'no announcement is running');
  const ends = /data-banner-expires="([^"]+)"/.exec(html)?.[1];
  if (ends) await page.clock.setFixedTime(Date.parse(ends) - 3 * DAY_MS);

  // How much room the page has made at the moment the bar starts to open.
  // Made any later, everything on the page moves while people are using it.
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      const bar = document.querySelector<HTMLElement>('[data-component="announcement-banner"]');
      if (bar?.style.gridTemplateRows !== '1fr') return;
      observer.disconnect();
      const main = document.querySelector('body > main') as HTMLElement;
      (window as unknown as { __room: string }).__room = getComputedStyle(main).paddingTop;
    }).observe(document, { subtree: true, childList: true, attributeFilter: ['style'] });
  });
  const room = () =>
    page.evaluate(() => Number.parseFloat((window as unknown as { __room: string }).__room));

  await page.goto(PAGE);
  const bar = page.getByRole('region', { name: 'Announcement' });
  await expect(bar).toBeVisible();
  await expect.poll(room).toBeGreaterThan(0);
  const main = page.locator('body > main');
  const height = await bar.locator('[data-banner-inner] > *').evaluate((el) => el.clientHeight);
  await expect(main).toHaveCSS('padding-top', `${height}px`);

  await bar.getByRole('button', { name: 'Dismiss announcement' }).click();
  await expect(bar).toHaveCount(0);
  await expect(main).toHaveCSS('padding-top', '0px');

  await page.reload();
  await expect(bar).toHaveCount(0);
  await expect(main).toHaveCSS('padding-top', '0px');
});
