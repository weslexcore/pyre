// On a phone no page slides sideways, even with a row on it that does.
// admin-smoke checks every page as it stands; this one fills the dashboard's
// "Up next" row past the edge of the screen first. Its repeating cards carry
// a label only a screen reader sees, which once escaped the row and widened
// the whole page.

import { MOBILE_ONLY_TAG, uniqueTag } from '@pyre/e2e-utils';
import { ADMIN } from './roles';
import { expect, expectNoSidewaysScroll, open, test } from './test';

test.use({ storageState: ADMIN.storageState as string });

test(
  'a full Up next row scrolls by itself, not with the page',
  {
    tag: MOBILE_ONLY_TAG,
  },
  async ({ page, db }, testInfo) => {
    const name = uniqueTag(testInfo, 'Sideways');
    const { data: board } = await db
      .from('boards')
      .insert({
        slug: `e2e-${name.split(' ').pop()}`,
        name,
        card_noun: 'task',
        include_in_all_tasks: false,
      })
      .select('id')
      .single()
      .throwOnError();

    try {
      const { data: column } = await db
        .from('board_columns')
        .insert({ board_id: board.id, key: 'todo', label: 'To do', kind: 'open', sort_order: 0 })
        .select('id')
        .single()
        .throwOnError();
      // Long overdue, so they come first in the row whatever else is on the admin.
      await db
        .from('board_cards')
        .insert(
          [1, 2, 3, 4].map((day) => ({
            board_id: board.id,
            column_id: column.id,
            created_by: ADMIN.email,
            title: `${name} ${day}`,
            assignee_emails: [ADMIN.email],
            due_date: `2020-01-0${day}`,
            repeat_every: 1,
            repeat_unit: 'week',
          }))
        )
        .throwOnError();

      await open(page, '/admin');
      const last = page.getByRole('link', { name: `${name} 4` });
      await expect(last).toBeVisible();
      await expect(last).not.toBeInViewport();
      await expectNoSidewaysScroll(page);

      // The row itself still scrolls.
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport();
      expect(await page.evaluate(() => window.scrollX), 'the page stayed put').toBe(0);
    } finally {
      await db.from('boards').delete().eq('id', board.id).throwOnError();
    }
  }
);
