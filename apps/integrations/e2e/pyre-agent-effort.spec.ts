// The Intelligence choice in the Pyre Agent composer: picked from an icon
// beside the microphone, or beside the paperclip in voice chat, sent with
// each question, and kept for next time.

import { eve, expect, test } from './pyre-agent-helpers';
import { ADMIN } from './roles';
import { open } from './test';

test.use({ storageState: ADMIN.storageState as string });

test('each question goes at the chosen intelligence, and the choice is kept', async ({
  page,
  marker,
}) => {
  await eve.script(marker, [{ answer: `First ${marker}.` }, { answer: `Second ${marker}.` }]);
  await open(page, '/admin/ask');
  const main = page.getByRole('main');
  const ask = async (text: string) => {
    await main.getByLabel('Your question').fill(text);
    await main.getByRole('button', { name: 'Send', exact: true }).click();
  };

  await ask(`One ${marker}`);
  await expect(main.getByText(`First ${marker}.`)).toBeVisible({ timeout: 30_000 });
  const { id } = await eve.knowledgeSession(marker);
  expect((await eve.session(id)).effort).toBe('low');

  // Escape closes the menu and changes nothing.
  await main.getByRole('button', { name: 'Intelligence: Low' }).click();
  const menu = page.getByRole('menu', { name: 'Intelligence' });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole('menuitemradio', { name: /^Low/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  await main.getByRole('button', { name: 'Intelligence: Low' }).click();
  await menu.getByRole('menuitemradio', { name: /^High/ }).click();
  await expect(menu).toBeHidden();
  await expect(main.getByRole('button', { name: 'Intelligence: High' })).toBeVisible();

  await ask(`Two ${marker}`);
  await expect(main.getByText(`Second ${marker}.`)).toBeVisible({ timeout: 30_000 });
  expect((await eve.session(id)).effort).toBe('high');

  await page.reload();
  await expect(main.getByRole('button', { name: 'Intelligence: High' })).toBeVisible();
});

test('voice chat has the same choice beside the paperclip, clear of the panel', async ({
  page,
}) => {
  // A microphone that hears nothing.
  await page.addInitScript(() => {
    Object.defineProperty(MediaDevices.prototype, 'getUserMedia', {
      configurable: true,
      value: async () => new AudioContext().createMediaStreamDestination().stream,
    });
  });
  await open(page, '/admin/ask');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Voice chat', exact: true }).click();
  const bar = main.getByTestId('voice-bar');
  await expect(bar.getByRole('button', { name: 'Attach files' })).toBeVisible();
  await bar.getByRole('button', { name: 'Intelligence: Low' }).click();
  const menu = page.getByRole('menu', { name: 'Intelligence' });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await menu.getByRole('menuitemradio', { name: /^Medium/ }).click();
  await expect(bar.getByRole('button', { name: 'Intelligence: Medium' })).toBeVisible();

  // The text box shows it too.
  await bar.getByRole('button', { name: 'End voice chat' }).click();
  await expect(
    main.getByTestId('text-composer').getByRole('button', { name: 'Intelligence: Medium' })
  ).toBeVisible();
});
