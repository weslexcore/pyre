// Every dashboard page opens for an admin: each tool, the pages nested under
// them (calendar, timesheet, plunges, check-ins, ...), home, messages and
// notifications. The list is the admin's own page search (searchablePages),
// so a new page is covered without touching this file.
//
// Each page must stay where it was opened (no redirect to another page), show
// the heading its title names (and, for some, a section that only it renders),
// finish loading — no "Loading…" left, no "Failed to load" — with no browser
// errors, and on a phone nothing scrolls sideways.

import { ADMIN_TOOLS, searchablePages } from '../src/components/admin/adminTools';
import { ADMIN } from './roles';
import { expect, expectNoSidewaysScroll, test, waitForHydration } from './test';

test.use({ storageState: ADMIN.storageState as string });

/** A section heading only that page renders, present whatever the data. Optional. */
const SECTIONS: Record<string, RegExp> = {
  '/admin/schedule-lint': /^Built-in rules$/i,
  '/admin/water': /^Log$/i,
  '/admin/ask': /^Try asking$/i,
  '/admin/referrals': /^Discount tiers$/i,
  '/admin/email': /^Daily sends$/i,
  '/admin/webhooks': /^Health$/i,
  '/admin/business': /^Revenue vs total cost$/i,
  '/admin/settings': /^Page visibility$/i,
  '/admin/schedule/calendar': /^Subscribe to your shifts$/i,
  '/admin/schedule/timesheet': /^Stipend hours$/i,
  '/admin/schedule/availability': /^Add time off$/i,
  '/admin/schedule/settings': /^Hours & shifts$/i,
  '/admin/schedule/insights': /^Weekly labor cost$/i,
  '/admin/incidents/new': /^Take care of the incident first\.$/i,
  '/admin/lost-found/new': /^Photo or video$/i,
  '/admin/campaigns/shortlinks': /^New short link$/i,
  '/admin/guests/check-ins': /^Checked in · \d+$/i,
  '/admin/boards/goals': /^To do$/i,
  '/admin/ask/settings': /^Voice$/i,
};

/** A tool with no page of its own: it opens on its first view. */
const OPENS_ON: Record<string, string> = { '/admin/emails': '/admin/newsletters' };

/** A page still fetching, or one whose fetch failed. */
const LOADING = /^Loading\b/;
const LOAD_FAILED = /^(Failed to load|Couldn.t load|Could not load|Something went wrong)/;

const HREFS = [
  ...new Set(
    searchablePages(ADMIN_TOOLS, { isAdmin: true, pages: ADMIN.pages }).map((page) => page.href)
  ),
];

for (const href of HREFS) {
  test.describe(href, () => {
    test('opens', async ({ page, isMobile }) => {
      const response = await page.goto(href);
      expect(response?.status()).toBe(200);
      // Still on this page: a redirect to another admin page would pass the
      // rest. (Some pages put their view in the query string, like ?month=.)
      await expect(page).toHaveURL((url) => url.pathname === (OPENS_ON[href] ?? href));
      await expect(page.getByRole('heading', { name: 'Unauthorized' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Open admin menu' })).toBeVisible();
      // Its own heading, the one its title names. Home has neither.
      const heading = (await page.title()).replace(/\s*— Pyre Admin$/, '').trim();
      if (href !== '/admin') {
        expect(heading, 'the page title').not.toBe('');
        await expect(
          page.getByRole('heading', { level: 1, name: heading, exact: true })
        ).toBeVisible();
      }
      await waitForHydration(page);
      const section = SECTIONS[href];
      if (section) {
        await expect(page.getByRole('heading', { name: section })).toBeVisible();
      }

      // Loaded: whatever the page fetches has arrived (a list or its empty
      // state), and nothing failed.
      await expect(page.getByText(LOADING), 'still loading').toHaveCount(0, { timeout: 15_000 });
      await expect(page.getByText(LOAD_FAILED), 'a load failed').toHaveCount(0);
      if (isMobile) await expectNoSidewaysScroll(page);
    });
  });
}
