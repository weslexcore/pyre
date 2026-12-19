// The header bell's popover: it slides out from behind the header, its
// controls are icons (mark all read, and a gear to the preferences), and a
// row can be thrown away with a sideways drag of the mouse as well as a
// finger. One role keeps this to itself: marking everything read in a shared
// inbox would pull rows out from under the other specs.

import { DESKTOP_ONLY_TAG, uniqueTag } from '@pyre/e2e-utils';
import { WATER_STAFF } from './roles';
import { expect, open, test } from './test';

test.describe('the notification bell', () => {
  test.use({ storageState: WATER_STAFF.storageState as string });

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
});
