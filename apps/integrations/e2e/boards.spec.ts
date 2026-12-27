// Working a board: a task is added, moved along and commented on, and is
// where it was left when the page is opened again.

import { DESKTOP_ONLY_TAG, uniqueTag } from '@pyre/e2e-utils';
import { ADMIN, ONE_BOARD, STAFF } from './roles';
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

test('a quick pick someone adds for reminders is there on every card, until they remove it', async ({
  page,
  db,
}, testInfo) => {
  const title = uniqueTag(testInfo, 'Call the plumber');
  const slug = `e2e-${title.split(' ').pop()}`;
  // Picks are the person's, not the board's: each worker adds one of its own.
  const amount = 20 + testInfo.parallelIndex;
  const label = `In ${amount} days, 5:30 PM`;
  const { data: board } = await db
    .from('boards')
    .insert({ slug, name: title, card_noun: 'task', include_in_all_tasks: false })
    .select('id')
    .single()
    .throwOnError();
  const forgetPick = () =>
    db
      .from('board_reminder_presets')
      .delete()
      .eq('user_email', ADMIN.email)
      .eq('amount', amount)
      .throwOnError();

  try {
    await forgetPick();
    const { data: column } = await db
      .from('board_columns')
      .insert({ board_id: board.id, key: 'todo', label: 'To do', kind: 'open', sort_order: 0 })
      .select('id')
      .single()
      .throwOnError();
    const names = [`${title} today`, `${title} again`];
    await db
      .from('board_cards')
      .insert(
        names.map((name) => ({
          board_id: board.id,
          title: name,
          column_id: column.id,
          created_by: ADMIN.email,
        }))
      )
      .throwOnError();
    const menu = page.getByRole('dialog', { name: 'Reminder: none' });
    const openPicker = async (name: string) => {
      await open(page, `/admin/boards/${slug}`);
      await page.getByRole('button', { name: `To do ${name}` }).click();
      await page
        .getByRole('dialog', { name })
        .getByRole('button', { name: 'Reminder: none' })
        .click();
    };

    await openPicker(names[0]);
    await menu.getByRole('button', { name: 'Add a quick pick' }).click();
    await menu.getByRole('spinbutton', { name: 'How many' }).fill(String(amount));
    await menu.getByLabel('Time of day').fill('17:30');
    await menu.getByRole('button', { name: 'Save the quick pick' }).click();
    // Can be removed once it is saved.
    await expect(menu.getByRole('button', { name: `Remove "${label}"` })).toBeEnabled();

    await openPicker(names[1]);
    await menu.getByRole('button', { name: label, exact: true }).click();
    await expect(
      page.getByRole('dialog', { name: names[1] }).getByRole('button', { name: /5:30 PM/ })
    ).toBeVisible();

    await openPicker(names[0]);
    await menu.getByRole('button', { name: `Remove "${label}"` }).click();
    await expect(menu.getByRole('button', { name: label, exact: true })).toBeHidden();
    await expect
      .poll(async () => {
        const { data } = await db
          .from('board_reminder_presets')
          .select('id')
          .eq('user_email', ADMIN.email)
          .eq('amount', amount)
          .throwOnError();
        return data;
      })
      .toEqual([]);
  } finally {
    await forgetPick();
    await db.from('boards').delete().eq('id', board.id).throwOnError();
  }
});

test('a quick pick is its owner’s alone', { tag: DESKTOP_ONLY_TAG }, async ({ as, db }) => {
  const url = '/api/admin/reminder-presets';
  const pick = { amount: 77, unit: 'minute' };
  // Someone given a single board opens cards too, so they can add picks.
  const owner = await as(ONE_BOARD);
  const other = await as(ADMIN);
  const picksOf = async (who: typeof owner) =>
    (await (await who.get(url)).json()).presets as { id: string; amount: number }[];
  const forget = () =>
    db
      .from('board_reminder_presets')
      .delete()
      .eq('user_email', ONE_BOARD.email)
      .eq('amount', pick.amount)
      .throwOnError();

  try {
    await forget();
    const added = await owner.post(url, { data: pick });
    expect(added.status(), await added.text()).toBe(201);
    const { preset } = await added.json();
    expect((await owner.post(url, { data: pick })).status(), 'the same one twice').toBe(409);

    expect(await picksOf(other)).not.toContainEqual(expect.objectContaining({ id: preset.id }));
    await other.delete(`${url}?id=${preset.id}`);
    expect(await picksOf(owner)).toContainEqual(expect.objectContaining({ id: preset.id }));
  } finally {
    await forget();
  }
});
