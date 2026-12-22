// The composer's options menu, where the paperclip was: files, how this
// chat's proposals are approved, and tools switched off for it. The choices
// are the conversation's own, go with each question in its knowledge scope,
// and stay with it when it is opened again; a new chat starts from the
// defaults.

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
