// Pyre Agent taking the person to a page: "show me next week's schedule".
// The agent's open_page tool asks, the app checks the person may open the
// address (/api/agent/pyre), and the chat they asked in goes there: the dock
// stays beside the page on desktop and steps aside on a phone, and from the
// full chat page the conversation comes along in the dock.
//
// The agent is the mock Eve app (mock-server/eve.ts): a turn is scripted as
// tool calls carried out through the app's real /api/agent/pyre. So which
// page the model would choose is not tested here; what the app does with the
// choice is.

import type { Page } from '@playwright/test';
import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import { eve, expect, openChat, pyreOp, test } from './pyre-agent-helpers';
import { ADMIN, SCHEDULE_VIEWER, SCHEDULER, STAFF, STAFF_2 } from './roles';
import { open } from './test';

test.describe.configure({ mode: 'parallel' });

const launcherOf = (page: Page) => page.getByRole('button', { name: 'Pyre Agent' });
const dockOf = (page: Page) => page.getByRole('dialog', { name: 'Pyre Agent' });
const weekPill = (page: Page) => page.getByRole('button', { name: 'Week', exact: true });

/** The board is on `week`, in its week view. */
async function expectBoardOnWeek(page: Page, week: string): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`/admin/schedule\\?view=week&date=${week}`), {
    timeout: 30_000,
  });
  await expect(weekPill(page)).toHaveAttribute('aria-pressed', 'true');
}

test.describe('show me a page', () => {
  test.use({ storageState: SCHEDULER.storageState as string });

  test('from the dock: the page opens and the chat stays with the answer', async ({
    page,
    isMobile,
    marker,
    week,
  }) => {
    const answer = `The schedule for that week is open ${marker}.`;
    await eve.script(marker, [
      {
        calls: [{ tool: 'open_page', input: { url: `/admin/schedule?view=week&date=${week}` } }],
        answer,
      },
    ]);

    // Already on the board, in the view it opens on: the address the agent
    // opens differs only in its view, and the board must follow it.
    await open(page, '/admin/schedule');
    await expect(weekPill(page)).toHaveAttribute('aria-pressed', 'false');
    const dock = dockOf(page);
    await launcherOf(page).click();
    await expect(dock).toBeVisible();
    await dock.getByLabel('Your question').fill(`Show me the schedule for that week ${marker}`);
    await dock.getByRole('button', { name: 'Send', exact: true }).click();

    await expectBoardOnWeek(page, week);
    if (isMobile) {
      // The modal would cover the page they asked to see.
      await expect(dock).toBeHidden();
      await launcherOf(page).click();
    }
    await expect(dock.getByText(answer)).toBeVisible({ timeout: 30_000 });
    // The same chat, not a fresh one: the question is still above the answer.
    await expect(
      dock
        .getByRole('paragraph')
        .filter({ hasText: `Show me the schedule for that week ${marker}` })
    ).toBeVisible();
  });

  test('from the full page: the conversation comes along in the dock', async ({
    page,
    isMobile,
    marker,
    week,
  }) => {
    const answer = `Opened the schedule ${marker}.`;
    await eve.script(marker, [
      {
        calls: [{ tool: 'open_page', input: { url: `/admin/schedule?view=week&date=${week}` } }],
        answer,
      },
    ]);

    await openChat(page);
    await page.getByLabel('Your question').fill(`Take me to the schedule ${marker}`);
    await page.getByRole('button', { name: 'Send', exact: true }).click();

    await expectBoardOnWeek(page, week);
    const dock = dockOf(page);
    if (isMobile) {
      await expect(dock).toBeHidden();
      await launcherOf(page).click();
    }
    await expect(dock.getByText(answer)).toBeVisible({ timeout: 30_000 });
  });
});

/** The words the page has highlighted (lib/client/markText), once it has any. */
async function expectMarked(page: Page, words: RegExp): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const registry = (CSS as unknown as { highlights?: Map<string, Iterable<Range>> })
            .highlights;
          const marked = registry?.get('pyre-mark');
          return marked ? [...marked].map((range) => range.toString()).join('|') : '';
        }),
      { timeout: 15_000 }
    )
    .toMatch(words);
}

test.describe('pointing at words on a page', () => {
  test.use({ storageState: SCHEDULER.storageState as string });

  test('the agent opens a page scrolled to the words, highlighted', async ({
    page,
    isMobile,
    marker,
  }) => {
    const answer = `The timesheet is open ${marker}.`;
    await eve.script(marker, [
      {
        calls: [
          {
            tool: 'open_page',
            input: { url: '/admin/schedule/timesheet', highlight: '**Timesheet**' },
          },
        ],
        answer,
      },
    ]);

    await open(page, '/admin/schedule');
    const dock = dockOf(page);
    await launcherOf(page).click();
    await dock.getByLabel('Your question').fill(`Show me the timesheet ${marker}`);
    await dock.getByRole('button', { name: 'Send', exact: true }).click();

    await expect(page).toHaveURL(/\/admin\/schedule\/timesheet\?mark=Timesheet/, {
      timeout: 30_000,
    });
    await expectMarked(page, /^timesheet$/i);
    if (isMobile) await launcherOf(page).click();
    await expect(dock.getByText(answer)).toBeVisible({ timeout: 30_000 });
  });

  test('a link with ?mark= highlights on a fresh load, and the board keeps it', async ({
    page,
    week,
  }) => {
    await open(page, `/admin/schedule?view=week&date=${week}&mark=Week`);
    await expectMarked(page, /^week$/i);
    await expect(page).toHaveURL(new RegExp(`view=week&date=${week}&mark=Week`));
  });
});

test.describe('opening a page with a filter applied', () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('lost and found opens on Due for donation, from the agent', async ({
    page,
    isMobile,
    marker,
  }) => {
    const answer = `What is due for donation is open ${marker}.`;
    await eve.script(marker, [
      {
        calls: [{ tool: 'open_page', input: { url: '/admin/lost-found?filter=due_for_donation' } }],
        answer,
      },
    ]);
    await open(page, '/admin/water');
    const dock = dockOf(page);
    await launcherOf(page).click();
    await dock.getByLabel('Your question').fill(`Show me what is due for donation ${marker}`);
    await dock.getByRole('button', { name: 'Send', exact: true }).click();

    await expect(page).toHaveURL(/\/admin\/lost-found\?filter=due_for_donation/, {
      timeout: 30_000,
    });
    await expect(
      page.getByRole('button', { name: 'Due for donation', exact: true })
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'In the bin', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    if (isMobile) await launcherOf(page).click();
    await expect(dock.getByText(answer)).toBeVisible({ timeout: 30_000 });
  });

  test('shift notes open with the filters a link names', async ({ page }) => {
    const filtered = page.waitForRequest(
      (request) => {
        const url = new URL(request.url());
        return (
          url.pathname === '/api/admin/shift-notes' &&
          url.searchParams.get('status') === 'resolved' &&
          url.searchParams.get('q') === 'heater'
        );
      },
      { timeout: 30_000 }
    );
    await open(page, '/admin/shift-notes?status=resolved&q=heater');
    await filtered;
  });
});

test.describe('the schedule with only some people', () => {
  test.use({ storageState: SCHEDULER.storageState as string });

  test('a link that names people shows only their shifts', async ({ page, seedShift }) => {
    const sams = await seedShift({ staff: [STAFF] });
    const caseys = await seedShift({ staff: [STAFF_2], startsAt: '12:00', endsAt: '13:00' });

    await open(page, `/admin/schedule?view=week&date=${sams.date}`);
    await expect(page.locator(`#shift-${sams.id}`)).toBeVisible();
    await expect(page.locator(`#shift-${caseys.id}`)).toBeVisible();

    // First name, as the agent would have it from the schedule tools.
    await open(page, `/admin/schedule?view=week&date=${sams.date}&people=Casey`);
    await expect(page.locator(`#shift-${caseys.id}`)).toBeVisible();
    await expect(page.locator(`#shift-${sams.id}`)).toHaveCount(0);
  });
});

test.describe('a page they do not hold', () => {
  test.use({ storageState: SCHEDULE_VIEWER.storageState as string });

  test('is not opened, and the agent is told why', async ({ page, marker }) => {
    const answer = `You do not have the Inventory page ${marker}.`;
    await eve.script(marker, [
      { calls: [{ tool: 'open_page', input: { url: '/admin/inventory' } }], answer },
    ]);

    await openChat(page);
    await page.getByLabel('Your question').fill(`Show me the inventory ${marker}`);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText(answer).last()).toBeVisible({ timeout: 30_000 });
    expect(new URL(page.url()).pathname).toBe('/admin/ask');

    const session = await eve.knowledgeSession(marker);
    expect(JSON.stringify(session.outputs)).toContain('does not hold that page');
  });
});

test.describe('what may be opened', { tag: DESKTOP_ONLY_TAG }, () => {
  test('only dashboard pages the person holds', async ({ request }) => {
    const openPage = (email: string, url: unknown) => pyreOp(request, email, 'open_page', { url });

    const board = await openPage(
      SCHEDULE_VIEWER.email,
      '/admin/schedule?view=week&date=2026-12-21'
    );
    expect(board.status, JSON.stringify(board.body)).toBe(200);
    expect(board.body.open).toEqual({
      url: '/admin/schedule?view=week&date=2026-12-21',
      title: 'Staff Schedule',
    });

    // A sub-page that asks for the manage side.
    expect((await openPage(SCHEDULE_VIEWER.email, '/admin/schedule/settings')).status).toBe(403);
    expect((await openPage(SCHEDULER.email, '/admin/schedule/settings')).status).toBe(200);
    expect((await openPage(SCHEDULER.email, '/admin/inventory')).status).toBe(403);

    // Words to point at ride in the address that comes back.
    const marked = await pyreOp(request, SCHEDULER.email, 'open_page', {
      url: '/admin/schedule/timesheet',
      highlight: 'Sam Rivera',
    });
    expect((marked.body.open as { url: string }).url).toBe(
      '/admin/schedule/timesheet?mark=Sam+Rivera'
    );

    for (const url of [
      'https://example.com/admin/schedule',
      '//example.com/admin',
      '/api/admin/users',
      '',
    ]) {
      expect((await openPage(SCHEDULER.email, url)).status, url).toBe(400);
    }
  });

  test('the directory lists the pages they hold, and the manage views only to a manager', async ({
    request,
  }) => {
    const pagesOf = async (email: string) => {
      const result = await pyreOp(request, email, 'pages', {});
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      return result.body.pages as Array<{ url: string; views?: string }>;
    };
    const viewer = await pagesOf(SCHEDULE_VIEWER.email);
    expect(viewer.map((p) => p.url)).toContain('/admin/schedule');
    expect(viewer.map((p) => p.url)).not.toContain('/admin/inventory');
    expect(viewer.map((p) => p.url)).not.toContain('/admin/schedule/settings');
    expect(viewer.find((p) => p.url === '/admin/schedule')?.views).not.toContain('uncovered');

    const manager = await pagesOf(SCHEDULER.email);
    expect(manager.map((p) => p.url)).toContain('/admin/schedule/settings');
    expect(manager.find((p) => p.url === '/admin/schedule')?.views).toContain('?view=uncovered');
  });
});
