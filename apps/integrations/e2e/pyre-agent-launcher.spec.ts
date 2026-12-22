// The Pyre Agent launcher's two gestures (PyreAgentDock). A tap opens the
// window on the conversation that was open; pressing and holding opens it on
// a new one, and the one that was open stays in the history. Both are checked
// with the chat already mounted (the window was opened before on this page)
// and not yet mounted (a fresh page load), because the request for a new
// conversation reaches the chat by a different road in each.

import type { Locator, Page } from '@playwright/test';
import { eve, expect, test } from './pyre-agent-helpers';
import { ADMIN } from './roles';
import { open } from './test';

test.describe.configure({ mode: 'parallel' });
test.use({ storageState: ADMIN.storageState as string });

const launcherOf = (page: Page) => page.getByRole('button', { name: 'Pyre Agent' });
const dockOf = (page: Page) => page.getByRole('dialog', { name: 'Pyre Agent' });

/** Ask `question` in the dock and wait for `answer`; the window is left open. */
async function askInDock(page: Page, question: string, answer: string): Promise<Locator> {
  await open(page, '/admin/water');
  const dock = dockOf(page);
  await launcherOf(page).click();
  await expect(dock).toBeVisible();
  await dock.getByLabel('Your question').fill(question);
  await expect(dock.getByLabel('Your question')).toHaveValue(question);
  await dock.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(dock.getByText(answer)).toBeVisible({ timeout: 30_000 });
  return dock;
}

/** Press the launcher and keep it down until the window has opened. */
async function hold(page: Page): Promise<void> {
  const box = await launcherOf(page).boundingBox();
  if (!box) throw new Error('The launcher is not on screen');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(dockOf(page)).toBeVisible();
  await page.mouse.up();
}

test('a tap opens the conversation that was open, after a reload too', async ({ page, marker }) => {
  const answer = `Launcher answer ${marker}`;
  await eve.script(marker, [{ answer }]);
  const dock = await askInDock(page, `What is ${marker}?`, answer);

  await dock.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dock).toBeHidden();
  await launcherOf(page).click();
  await expect(dock.getByText(answer)).toBeVisible();

  // A fresh load: nothing is mounted, and the tap restores it from storage.
  await dock.getByRole('button', { name: 'Close', exact: true }).click();
  await open(page, '/admin/inventory');
  await expect(dock).toBeHidden();
  await launcherOf(page).click();
  await expect(dock.getByText(answer)).toBeVisible({ timeout: 15_000 });
});

test('pressing and holding opens a new chat, and a tap then stays in it', async ({
  page,
  marker,
}) => {
  const answer = `Held answer ${marker}`;
  await eve.script(marker, [{ answer }]);
  const dock = await askInDock(page, `What is ${marker}?`, answer);
  await dock.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dock).toBeHidden();

  // The chat is mounted behind the closed window: the hold starts a new one in it.
  await hold(page);
  await expect(dock.getByRole('heading', { name: 'Try asking' })).toBeVisible();
  await expect(dock.getByText(answer)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('pyre-agent:conversation'))).toBeNull();

  // The new chat is now the open one: a tap comes back to it, not to the old conversation.
  await dock.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dock).toBeHidden();
  await launcherOf(page).click();
  await expect(dock.getByRole('heading', { name: 'Try asking' })).toBeVisible();
  await expect(dock.getByText(answer)).toHaveCount(0);

  // The old one is still in the history, and opens from there.
  await dock.getByRole('button', { name: 'History' }).click();
  await dock
    .getByRole('button', { name: new RegExp(marker) })
    .first()
    .click();
  await expect(dock.getByText(answer)).toBeVisible({ timeout: 15_000 });
});

test('pressing and holding on a fresh page opens a new chat without restoring the old one', async ({
  page,
  marker,
}) => {
  const answer = `Fresh answer ${marker}`;
  await eve.script(marker, [{ answer }]);
  const dock = await askInDock(page, `What is ${marker}?`, answer);
  await dock.getByRole('button', { name: 'Close', exact: true }).click();

  await open(page, '/admin/inventory');
  await expect(dock).toBeHidden();
  await hold(page);
  await expect(dock.getByRole('heading', { name: 'Try asking' })).toBeVisible();
  await expect(dock.getByText(answer)).toHaveCount(0);
  await expect(dock.getByTestId('conversation-skeleton')).toHaveCount(0);
});
