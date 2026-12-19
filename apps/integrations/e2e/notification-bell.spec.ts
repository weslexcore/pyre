// The header bell's popover and the inbox page behind it. The popover: it slides out from behind the header, its
// controls are icons (mark all read, and a gear to the preferences), and a
// row can be thrown away with a sideways drag of the mouse as well as a
// finger. One role keeps this to itself: marking everything read in a shared
// inbox would pull rows out from under the other specs.

import { DESKTOP_ONLY_TAG, uniqueTag } from '@pyre/e2e-utils';
import { WATER_STAFF } from './roles';
import { expect, open, test } from './test';

test.describe('the notification bell', () => {
  test.use({ storageState: WATER_STAFF.storageState as string });
  // One inbox between them: marking all read in one test would reach the
  // rows the other has just seeded.
  test.describe.configure({ mode: 'serial' });

  test(
    'icons mark all read and open preferences; a row is swiped away',
    { tag: DESKTOP_ONLY_TAG },
    async ({ page, db }, testInfo) => {
      const tag = uniqueTag(testInfo, 'bell');
      const titles = [`${tag} first`, `${tag} second`];
      const { error: seedError } = await db.from('staff_notifications').insert(
        titles.map((title, i) => ({
          recipient_email: WATER_STAFF.email,
          kind: 'schedule_change',
          title,
          body: 'Seeded for the bell.',
          href: null,
          source_type: 'e2e_bell',
          source_id: `${tag}-${i}`,
        }))
      );
      expect(seedError).toBeNull();

      try {
        await open(page, '/admin/water');
        await page.getByRole('button', { name: /^Notifications, \d+ unread$/ }).click();
        const panel = page.locator('#notification-panel');
        await expect(panel).toBeVisible();
        await expect(panel.getByText(titles[0])).toBeVisible();

        // Behind the header: pulled back up over it, the header is what a
        // point inside both of them hits.
        const coveredByHeader = await panel.evaluate((el) => {
          const node = el as HTMLElement;
          node.style.animation = 'none';
          node.style.transform = 'translateY(-40px)';
          const box = node.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + 10);
          node.style.transform = '';
          return !!hit && !node.contains(hit) && !!hit.closest('header');
        });
        expect(coveredByHeader).toBe(true);

        // Drag the first row left with the mouse: it is dismissed.
        const row = panel.getByRole('listitem').filter({ hasText: titles[0] });
        const box = await row.boundingBox();
        if (!box) throw new Error('row has no box');
        const y = box.y + box.height / 2;
        await page.mouse.move(box.x + box.width - 40, y);
        await page.mouse.down();
        await page.mouse.move(box.x + 20, y, { steps: 12 });
        await page.mouse.up();
        await expect(panel.getByText(titles[0])).toHaveCount(0);
        await expect
          .poll(async () => {
            const { data } = await db
              .from('staff_notifications')
              .select('dismissed_at')
              .eq('source_id', `${tag}-0`)
              .single();
            return data?.dismissed_at ?? null;
          })
          .not.toBeNull();

        // Mark all read is an icon: named for a screen reader, no words drawn.
        const markAll = panel.getByRole('button', { name: 'Mark all read' });
        await expect(markAll).toHaveText('');
        await markAll.click();
        await expect(page.getByTestId('unread-badge')).toHaveCount(0);
        await expect(panel.getByText('All caught up')).toBeVisible();

        // The gear opens the inbox with its preferences showing.
        await panel.getByRole('link', { name: 'Notification preferences' }).click();
        await expect(page).toHaveURL(/\/admin\/notifications#notification-prefs$/);
        await expect(page.getByRole('heading', { name: 'What reaches your inbox' })).toBeVisible();
      } finally {
        await db
          .from('staff_notifications')
          .delete()
          .eq('source_type', 'e2e_bell')
          .like('source_id', `${tag}-%`);
      }
    }
  );

  test(
    'the inbox searches, and filters by several types at once from the filter menu',
    { tag: DESKTOP_ONLY_TAG },
    async ({ page, db }, testInfo) => {
      const tag = uniqueTag(testInfo, 'inbox');
      const seeded = [
        { kind: 'schedule_change', title: `${tag} schedule`, read_at: null },
        { kind: 'sop_updated', title: `${tag} sop`, read_at: new Date().toISOString() },
        { kind: 'mention', title: `${tag} mention`, read_at: null },
      ];
      const { error: seedError } = await db.from('staff_notifications').insert(
        seeded.map((row, i) => ({
          ...row,
          recipient_email: WATER_STAFF.email,
          body: 'Seeded for the inbox.',
          href: null,
          source_type: 'e2e_bell',
          source_id: `${tag}-${i}`,
        }))
      );
      expect(seedError).toBeNull();

      try {
        await open(page, '/admin/notifications');
        const row = (title: string) => page.getByRole('listitem').filter({ hasText: title });
        await expect(row(seeded[0].title)).toBeVisible();

        // The search box narrows by the words typed.
        const search = page.getByRole('textbox', { name: 'Search', exact: true });
        await search.fill(`${tag} mention`);
        await expect(row(seeded[2].title)).toBeVisible();
        await expect(row(seeded[0].title)).toHaveCount(0);
        await search.fill('');
        await expect(row(seeded[0].title)).toBeVisible();

        // Two types ticked: both show, the third does not, and the URL says so.
        await page.getByRole('button', { name: 'Filter notifications' }).click();
        const menu = page.locator('#notification-filter');
        await menu.getByRole('checkbox', { name: /Schedule/ }).check();
        await menu.getByRole('checkbox', { name: /SOP/ }).check();
        await expect(row(seeded[0].title)).toBeVisible();
        await expect(row(seeded[1].title)).toBeVisible();
        await expect(row(seeded[2].title)).toHaveCount(0);
        await expect(page).toHaveURL(/\?type=sop_updated,schedule_change$/);

        // Unread only on top of them leaves the one unread row of those types.
        await menu.getByRole('checkbox', { name: /Unread only/ }).check();
        await expect(row(seeded[0].title)).toBeVisible();
        await expect(row(seeded[1].title)).toHaveCount(0);
        await expect(
          page.getByRole('button', { name: 'Filter notifications, 3 on' })
        ).toBeVisible();

        // A reload lands on the same view; clearing shows everything again.
        await open(page, page.url());
        await expect(row(seeded[0].title)).toBeVisible();
        await expect(row(seeded[2].title)).toHaveCount(0);
        await page.getByRole('button', { name: 'Filter notifications, 3 on' }).click();
        await page.getByRole('button', { name: 'Clear filters' }).click();
        await expect(row(seeded[2].title)).toBeVisible();
        await expect(row(seeded[1].title)).toBeVisible();

        // Rows swipe with the mouse here too: right flips read and unread,
        // left removes the row for good.
        const drag = async (title: string, by: number) => {
          await row(title).scrollIntoViewIfNeeded();
          const box = await row(title).boundingBox();
          if (!box) throw new Error('row has no box');
          const x = box.x + box.width / 2;
          const y = box.y + box.height / 2;
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x + by, y, { steps: 12 });
          await page.mouse.up();
        };
        const stored = async (index: number) => {
          const { data } = await db
            .from('staff_notifications')
            .select('read_at, dismissed_at')
            .eq('source_id', `${tag}-${index}`)
            .single();
          return data;
        };
        // The SOP row was seeded read: a right swipe makes it unread again.
        await drag(seeded[1].title, 200);
        await expect(row(seeded[1].title)).toHaveAttribute('data-unread', 'true');
        await expect.poll(async () => (await stored(1))?.read_at ?? null).toBeNull();
        await drag(seeded[1].title, -200);
        await expect(row(seeded[1].title)).toHaveCount(0);
        await expect.poll(async () => (await stored(1))?.dismissed_at ?? null).not.toBeNull();
      } finally {
        await db
          .from('staff_notifications')
          .delete()
          .eq('source_type', 'e2e_bell')
          .like('source_id', `${tag}-%`);
      }
    }
  );
});
