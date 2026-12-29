// The composer's options menu, where the paperclip was: files, how this
// chat's proposals are approved, and tools switched off for it. The choices
// are the conversation's own, go with each question in its knowledge scope,
// and stay with it when it is opened again; a new chat starts from the
// defaults. Files can also be dropped anywhere on the chat. And what is said in
// it, however long its words, stays inside it.

import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import { eve, expect, test } from './pyre-agent-helpers';
import { ADMIN } from './roles';
import { open } from './test';

test.use({ storageState: ADMIN.storageState as string });

test("a chat's own approvals and tools go with each question, and stay with the conversation", async ({
  page,
  marker,
  isMobile,
}) => {
  await eve.script(marker, [{ answer: `First ${marker}.` }, { answer: `Second ${marker}.` }]);
  await open(page, '/admin/ask');
  const main = page.getByRole('main');
  const ask = async (text: string) => {
    await main.getByLabel('Your question').fill(text);
    await main.getByRole('button', { name: 'Send', exact: true }).click();
  };

  await main.getByRole('button', { name: 'Chat options', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'Chat options' });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole('menuitem', { name: 'Attach files' })).toBeVisible();
  await expect(menu.getByRole('menuitemradio', { name: /^Your settings/ })).toHaveAttribute(
    'aria-checked',
    'true'
  );
  await menu.getByRole('menuitemradio', { name: /^Ask first/ }).click();
  const schedule = menu.getByRole('menuitemcheckbox', { name: /^Schedule/ });
  await expect(schedule).toHaveAttribute('aria-checked', 'true');
  await schedule.click();
  await expect(schedule).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  const changed = main.getByRole('button', { name: 'Chat options (changed for this chat)' });
  await expect(changed).toBeVisible();

  await ask(`One ${marker}`);
  await expect(main.getByText(`First ${marker}.`)).toBeVisible({ timeout: 30_000 });
  const { id } = await eve.knowledgeSession(marker);
  const first = (await eve.session(id)).lastScope;
  expect(first).toMatchObject({ approval: 'ask', toolsOff: ['schedule'], schedule: false });
  expect(first).toMatchObject({ scheduleManage: false, boards: true });

  // A new chat starts from the defaults. On a phone its button is in the history drawer.
  if (isMobile) await main.getByRole('button', { name: 'History', exact: true }).click();
  await main.getByRole('button', { name: 'New chat' }).click();
  await expect(main.getByRole('button', { name: 'Chat options', exact: true })).toBeVisible();

  // The conversation keeps its own when it is opened again.
  await open(page, `/admin/ask?c=${encodeURIComponent(id)}`);
  await expect(main.getByText(`First ${marker}.`)).toBeVisible({ timeout: 30_000 });
  await expect(changed).toBeVisible();
  await ask(`Two ${marker}`);
  await expect(main.getByText(`Second ${marker}.`)).toBeVisible({ timeout: 30_000 });
  expect((await eve.session(id)).lastScope).toMatchObject({
    approval: 'ask',
    toolsOff: ['schedule'],
  });
});

test('long web addresses wrap inside the conversation, and a wide table scrolls on its own', async ({
  page,
  marker,
}) => {
  const long = `https://example.test/${'orders-and-receipts'.repeat(12)}`;
  const cells = (text: string) => `|${` ${text} |`.repeat(12)}`;
  const answer = [
    `See ${long} and \`${'x'.repeat(200)}\`.`,
    `- ${long}`,
    [cells('Heading'), cells('---'), cells('Temperature')].join('\n'),
    `Done ${marker}.`,
  ].join('\n\n');
  await eve.script(marker, [{ answer }]);
  await open(page, '/admin/ask');
  const main = page.getByRole('main');
  await main.getByLabel('Your question').fill(`${marker} ${long}`);
  await main.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(main.getByText(`Done ${marker}.`)).toBeVisible({ timeout: 30_000 });

  const overflow = (el: Element) => el.scrollWidth - el.clientWidth;
  expect(await page.locator('.ask-conversation').evaluate(overflow)).toBeLessThanOrEqual(0);
  // The table's words are left whole: it is wider than its own scroller.
  const table = main.getByRole('table').locator('..');
  expect(await table.evaluate(overflow)).toBeGreaterThan(0);
});

/** A 1x1 PNG. */
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('photos dragged onto the chat go with the next question', {
  tag: DESKTOP_ONLY_TAG,
}, async ({ page, marker }) => {
  await eve.script(marker, [{ answer: `Seen ${marker}.` }]);
  await open(page, '/admin/ask');
  const main = page.getByRole('main');
  const chat = main.getByRole('heading', { name: 'Try asking' });
  await expect(chat).toBeVisible();
  await expect(main.getByLabel('Your question')).toBeEnabled();

  const dragged = await page.evaluateHandle((png) => {
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'count-sheet.png', { type: 'image/png' }));
    data.items.add(new File([bytes], 'towel-log.png', { type: 'image/png' }));
    return data;
  }, PNG);
  const overlay = main.getByTestId('drop-files');

  // Dragged across and out again: nothing is attached.
  await chat.dispatchEvent('dragover', { dataTransfer: dragged });
  await expect(overlay).toBeVisible();
  await overlay.dispatchEvent('dragleave', { dataTransfer: dragged });
  await expect(overlay).toBeHidden();
  const files = main.getByRole('list', { name: 'Attached files' });
  await expect(files).toHaveCount(0);

  await chat.dispatchEvent('dragover', { dataTransfer: dragged });
  await overlay.dispatchEvent('drop', { dataTransfer: dragged });
  await expect(overlay).toBeHidden();
  await expect(files.getByRole('listitem')).toHaveText([/count-sheet\.png/, /towel-log\.png/]);

  await main.getByLabel('Your question').fill(`What do these say? ${marker}`);
  await main.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(main.getByText(`Seen ${marker}.`)).toBeVisible({ timeout: 30_000 });
  await expect(files.getByRole('img', { name: 'count-sheet.png' })).toBeVisible();
  await expect(files.getByRole('img', { name: 'towel-log.png' })).toBeVisible();
  // The agent got the pictures themselves, not only their names.
  const [message] = (await eve.knowledgeSession(marker)).messages;
  expect(message).toContain('[file count-sheet.png image/png]');
  expect(message).toContain('[file towel-log.png image/png]');
});
