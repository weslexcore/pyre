// Working a board: a task is added, moved along and commented on, and is
// where it was left when the page is opened again.

import { uniqueTag } from '@pyre/e2e-utils';
import { ADMIN, STAFF } from './roles';
import { expect, expectSameRowOnceSaved, holdSave, open, test } from './test';

test.use({ storageState: ADMIN.storageState as string });

test('a task is added, finished and commented on, and stays that way', async ({
  page,
  db,
}, testInfo) => {
  const title = uniqueTag(testInfo, 'Order towels');
  const slug = `e2e-${title.split(' ').pop()}`;
  const { data: board } = await db
    .from('boards')
    .insert({ slug, name: title, card_noun: 'task', include_in_all_tasks: false })
    .select('id')
    .single()
    .throwOnError();

  try {
    await db
      .from('board_columns')
      .insert([
        { board_id: board.id, key: 'todo', label: 'To do', kind: 'open', sort_order: 0 },
        { board_id: board.id, key: 'done', label: 'Done', kind: 'done', sort_order: 1 },
      ])
      .throwOnError();

    const { save } = await holdSave(page, '/api/admin/board-cards');

    await open(page, `/admin/boards/${slug}`);
    await page.getByRole('textbox', { name: 'Add a task', exact: true }).fill(title);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    // Opened the moment it shows, before it has been saved: it opens once it
    // is, and saving leaves the row a finger may still be on where it was.
    const row = await page.getByRole('button', { name: `To do ${title}` }).elementHandle();
    await row?.click();
    save();
    const card = page.getByRole('dialog', { name: title });
    await expect(card).toBeVisible();
    expect(await row?.evaluate((el) => el.isConnected), 'the same row, not a new one').toBe(true);

    await card.getByRole('button', { name: 'Status: To do' }).click();
    await page
      .getByRole('dialog', { name: 'Status: To do' })
      .getByRole('button', { name: /Done/ })
      .click();
    await expect(card.getByRole('button', { name: 'Status: Done' })).toBeVisible();
    await card.getByRole('textbox', { name: 'Add a comment' }).fill('Came in blue.');
    const posting = await holdSave(page, '/api/admin/board-events');
    await card.getByRole('button', { name: 'Comment', exact: true }).click();
    const comment = card.getByRole('listitem').filter({ hasText: 'Came in blue.' });
    await expect(comment).toHaveClass(/opacity-60/);
    // A colleague's comment arriving meanwhile doesn't take it away.
    const { data: saved } = await db
      .from('board_cards')
      .select('id')
      .eq('board_id', board.id)
      .single()
      .throwOnError();
    await db
      .from('board_events')
      .insert({
        card_id: saved.id,
        action: 'comment',
        actor: STAFF.email,
        detail: {},
        note: 'Put them by the door.',
      })
      .throwOnError();
    await expect(card.getByText('Put them by the door.')).toBeVisible();
    await expect(comment).toHaveClass(/opacity-60/);
    await expectSameRowOnceSaved(comment, posting.save, (row) =>
      expect(row).not.toHaveClass(/opacity-60/)
    );
    await expect(card.getByText('All changes saved')).toBeVisible();

    await open(page, `/admin/boards/${slug}`);
    // A new column takes tasks from the start, and stays put as it is saved.
    const adding = await holdSave(page, '/api/admin/boards');
    await page.getByRole('button', { name: 'Add column' }).click();
    await page.getByRole('textbox', { name: 'Column name' }).fill('Later');
    await page.getByRole('textbox', { name: 'Column name' }).press('Enter');
    await expectSameRowOnceSaved(
      page.getByRole('button', { name: 'Add a task to Later' }),
      adding.save,
      () => expect(page.getByRole('button', { name: 'Add column' })).toBeVisible()
    );

    await page.getByRole('button', { name: `Done ${title}` }).click();
    await expect(card.getByText('Came in blue.')).toBeVisible();
  } finally {
    await db.from('boards').delete().eq('id', board.id).throwOnError();
  }
});
