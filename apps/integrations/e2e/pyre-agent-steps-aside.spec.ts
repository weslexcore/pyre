// Pyre Agent out of the way: while a task's drawer or a dialog is open, the
// launcher (and, on desktop, the open chat window) stands beside it, still
// usable, and goes home after. Where each goes is dock-placement.test.ts's;
// this checks the real pages, that the move is a glide, and that the chat
// works while the dialog stays open.

import type { Locator, Page } from '@playwright/test';
import { DESKTOP_ONLY_TAG, MOBILE_ONLY_TAG } from '@pyre/e2e-utils';
import { expect, test } from './pyre-agent-helpers';
import { ADMIN } from './roles';
import { open } from './test';

test.describe.configure({ mode: 'parallel' });
test.use({ storageState: ADMIN.storageState as string });

const launcherOf = (page: Page) => page.getByRole('button', { name: 'Pyre Agent' });
const dockOf = (page: Page) => page.getByRole('dialog', { name: 'Pyre Agent' });

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('not on screen');
  return box;
}

/** Neither covers the other. */
async function expectApart(a: Locator, b: Locator) {
  await expect
    .poll(async () => {
      const [one, two] = [await boxOf(a), await boxOf(b)];
      return (
        one.x + one.width <= two.x ||
        two.x + two.width <= one.x ||
        one.y + one.height <= two.y ||
        two.y + two.height <= one.y
      );
    })
    .toBe(true);
}

/** What a tap on the middle of it would land on is it. */
async function expectOnTop(locator: Locator) {
  await expect
    .poll(() =>
      locator.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return !!hit && el.contains(hit);
      })
    )
    .toBe(true);
}

const taskTest = test.extend<{ taskPage: string }>({
  taskPage: async ({ as, db }, use) => {
    const admin = await as(ADMIN);
    const slug = `e2e-aside-${Math.random().toString(36).slice(2, 10)}`;
    const board = await admin.post('/api/admin/boards', {
      data: {
        name: `E2E aside ${slug}`,
        slug,
        cardNoun: 'task',
        columns: [
          { key: 'todo', label: 'To do', kind: 'open' },
          { key: 'done', label: 'Done', kind: 'done' },
        ],
      },
    });
    expect(board.status(), await board.text()).toBe(201);
    const made = await admin.post('/api/admin/board-cards', {
      data: { board: slug, title: 'Move me aside', notesMd: 'Line\n\n'.repeat(60) },
    });
    const { card } = (await made.json()) as { card: { id: string } };
    await use(`/admin/boards/${slug}#card-${card.id}`);
    const { data } = await db.from('boards').select('id').eq('slug', slug).maybeSingle();
    if (data) {
      await db.from('board_cards').delete().eq('board_id', data.id);
      await db.from('boards').delete().eq('id', data.id);
    }
  },
});

taskTest(
  'the launcher stands clear of an open task, and goes home after',
  async ({ page, taskPage }) => {
    await open(page, taskPage);
    const drawer = page.getByRole('dialog', { name: 'Move me aside' });
    await expect(drawer).toBeVisible();
    await expectApart(launcherOf(page), drawer);
    await expectOnTop(launcherOf(page));

    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(drawer).toBeHidden();
    const view = page.viewportSize();
    await expect
      .poll(async () => {
        const box = await boxOf(launcherOf(page));
        return [Math.round(box.x + box.width), Math.round(box.width)];
      })
      .toEqual([(view?.width ?? 0) - 16, 48]);
  }
);

taskTest('the chat opens from there with the task still open', async ({ page, taskPage }) => {
  await open(page, taskPage);
  const drawer = page.getByRole('dialog', { name: 'Move me aside' });
  await expect(drawer).toBeVisible();
  await launcherOf(page).click();
  const dock = dockOf(page);
  await expect(dock).toBeVisible();
  const question = dock.getByLabel('Your question');
  await question.fill('About this task');
  await expectOnTop(question);
  // Escape in the chat is not the task's.
  await question.press('Escape');
  await dock.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dock).toBeHidden();
  await expect(drawer).toBeVisible();
});

// On desktop the note is a small card.
test('in a note that fills a phone’s screen it covers nothing', { tag: MOBILE_ONLY_TAG }, async ({
  page,
}) => {
  await open(page, '/admin/water');
  await page.getByRole('button', { name: 'Add a shift note' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a shift note' });
  await expect(dialog).toBeVisible();
  const launcher = launcherOf(page);
  await expectOnTop(launcher);
  for (const control of await dialog.locator('button, textarea, a, input').all()) {
    if (await control.boundingBox()) await expectApart(launcher, control);
  }
});

test.describe('on desktop', { tag: DESKTOP_ONLY_TAG }, () => {
  taskTest('the open window glides beside the task and back', async ({ page, taskPage }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1280, height: 800 });
    const [board] = taskPage.split('#');
    await open(page, board);
    await launcherOf(page).click();
    const dock = dockOf(page);
    await dock.getByLabel('Your question').fill('half a thought');
    await expect(dock).not.toHaveAttribute('data-anim');
    const home = await boxOf(dock);

    // That it glides, rather than jumps: the browser says so when a move
    // begins. Counting the frames in between would measure the machine.
    await dock.evaluate((el) => {
      const glides: string[] = [];
      (window as unknown as { glides: string[] }).glides = glides;
      el.addEventListener('transitionrun', (event) => {
        if (event.target === el) glides.push((event as TransitionEvent).propertyName);
      });
    });
    await page.getByText('Move me aside', { exact: true }).first().click();
    const drawer = page.getByRole('dialog', { name: 'Move me aside' });
    await expect(drawer).toBeVisible();
    await expect.poll(async () => Math.round((await boxOf(dock)).x)).toBe(1280 - 512 - 16 - 420);
    await expectApart(dock, drawer);
    expect(await page.evaluate(() => (window as unknown as { glides: string[] }).glides)).toContain(
      'right'
    );
    await expect(dock.getByLabel('Your question')).toHaveValue('half a thought');

    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(drawer).toBeHidden();
    await expect.poll(async () => await boxOf(dock)).toEqual(home);
  });

  taskTest(
    'a window with no room tucks into the launcher, and comes back',
    async ({ page, taskPage }) => {
      await page.setViewportSize({ width: 820, height: 800 });
      const [board] = taskPage.split('#');
      await open(page, board);
      await launcherOf(page).click();
      const dock = dockOf(page);
      await dock.getByLabel('Your question').fill('half a thought');
      await page.getByText('Move me aside', { exact: true }).first().click();
      const drawer = page.getByRole('dialog', { name: 'Move me aside' });
      await expect(drawer).toBeVisible();
      await expect(dock).toBeHidden();
      await expectApart(launcherOf(page), drawer);

      await drawer.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(dock).toBeVisible();
      await expect(dock.getByLabel('Your question')).toHaveValue('half a thought');
    }
  );
});
