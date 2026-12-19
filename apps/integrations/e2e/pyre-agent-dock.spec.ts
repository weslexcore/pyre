// Pyre Agent from any admin page: the dock (PyreAgentDock) in the corner
// opens the chat as a window on desktop and a full-screen modal on a phone.
// Closing it and changing pages must not lose the chat. The island is
// persisted across ClientRouter navigations, and a draft typed but never
// sent only lives in its React state, so seeing that draft again after a
// navigation proves it was the same chat and not a fresh one restored from
// storage.
//
// The agent is the mock Eve app (mock-server/eve.ts), scripted per question.
// While it answers, the chat can stop the reply, queue follow-ups (one turn
// each, in order, kept across page loads) and steer one into the reply.

import type { Locator, Page } from '@playwright/test';
import { allowConsole } from '@pyre/e2e-utils';
import { eve, expect, test } from './pyre-agent-helpers';
import { ADMIN, STAFF } from './roles';
import { open, openAdminMenu } from './test';

test.describe.configure({ mode: 'parallel' });

test.describe('the Pyre Agent dock', () => {
  test.use({ storageState: ADMIN.storageState as string });

  test.describe('changing pages', () => {
    // A known issue apart from the dock: an island that hydrates onto a
    // cache entry warmed by the link hover (lib/client/cachedJson reads it
    // during the first render) does not match its server HTML, and React
    // re-renders it on the client. Page loads by URL never warm, so only a
    // spec that follows a link sees it.
    test.use({
      consoleAllowlist: allowConsole(
        /Hydration failed because the server rendered[\s\S]*<InventoryList>/
      ),
    });

    test('ask from any page; closing it or changing pages keeps the chat', async ({
      page,
      isMobile,
      marker,
    }) => {
      const answer = `Dock answer ${marker}`;
      await eve.script(marker, [{ answer }]);

      await open(page, '/admin/water');
      const launcher = page.getByRole('button', { name: 'Pyre Agent' });
      const dock = page.getByRole('dialog', { name: 'Pyre Agent' });
      await launcher.click();
      await expect(dock).toBeVisible();

      const question = `What is ${marker}?`;
      await dock.getByLabel('Your question').fill(question);
      await expect(dock.getByLabel('Your question')).toHaveValue(question);
      await expect(dock.getByRole('button', { name: 'Send' })).toBeEnabled();
      await dock.getByRole('button', { name: 'Send' }).click();
      await expect(dock.getByText(answer)).toBeVisible({ timeout: 30_000 });
      // The dock never writes the conversation into another page's URL.
      expect(new URL(page.url()).searchParams.has('c')).toBe(false);

      // Close and reopen: the same conversation, nothing reloaded.
      await dock.getByRole('button', { name: 'Close' }).click();
      await expect(dock).toBeHidden();
      await launcher.click();
      await expect(dock.getByText(answer)).toBeVisible();

      // An unsent draft, then a page change through the menu. The phone modal
      // covers the header, so it is closed first there.
      await dock.getByLabel('Your question').fill('an unsent draft');
      if (isMobile) await dock.getByRole('button', { name: 'Close' }).click();
      const menu = await openAdminMenu(page);
      await menu.locator('a[href="/admin/inventory"]').first().click();
      await expect(page).toHaveURL(/\/admin\/inventory/);

      if (isMobile) {
        await expect(dock).toBeHidden();
        await launcher.click();
      }
      // Desktop: the window stayed open beside the new page.
      await expect(dock).toBeVisible();
      await expect(dock.getByText(answer)).toBeVisible();
      await expect(dock.getByLabel('Your question')).toHaveValue('an unsent draft');

      // One question asked, one session at the agent.
      expect(await eve.knowledgeSessions(marker)).toHaveLength(1);
    });
  });

  test('on the Pyre Agent page the dock steps aside and the page has the chat', async ({
    page,
    marker,
  }) => {
    const answer = `Full page answer ${marker}`;
    await eve.script(marker, [{ answer }]);

    await open(page, '/admin/water');
    const launcher = page.getByRole('button', { name: 'Pyre Agent' });
    const dock = page.getByRole('dialog', { name: 'Pyre Agent' });
    await launcher.click();
    await expect(dock).toBeVisible();
    const question = `Tell me about ${marker}`;
    await dock.getByLabel('Your question').fill(question);
    await expect(dock.getByLabel('Your question')).toHaveValue(question);
    await expect(dock.getByRole('button', { name: 'Send' })).toBeEnabled();
    await dock.getByRole('button', { name: 'Send' }).click();
    await expect(dock.getByText(answer)).toBeVisible({ timeout: 30_000 });

    // A fresh load: the page finds the conversation in storage, not in the dock.
    await open(page, '/admin/ask');

    await expect(launcher).toHaveCount(0);
    await expect(dock).toBeHidden();
    // The page reopened the conversation the dock had open.
    await expect(page.getByRole('main').getByText(answer)).toBeVisible({ timeout: 15_000 });
  });
});

// While an answer is being written: Stop, a queue of follow-ups, and Send
// now. The mock holds a scripted turn open after its first words (hold),
// streaming live like a model still writing, until it is cancelled, steered
// or released.
test.describe('while Pyre Agent is answering', () => {
  test.use({ storageState: ADMIN.storageState as string });

  /** Open the dock on a page and ask `question` in it. */
  async function askInDock(page: Page, question: string): Promise<Locator> {
    await open(page, '/admin/water');
    const dock = page.getByRole('dialog', { name: 'Pyre Agent' });
    await page.getByRole('button', { name: 'Pyre Agent' }).click();
    await expect(dock).toBeVisible();
    await dock.getByLabel('Your question').fill(question);
    await expect(dock.getByLabel('Your question')).toHaveValue(question);
    await dock.getByRole('button', { name: 'Send', exact: true }).click();
    return dock;
  }

  test('placeholders stand in until the chat knows what it opens on', async ({ page }) => {
    // What the server sends, before the browser has looked for a conversation
    // to restore: the shape of a title and a conversation, not the examples.
    const html = await (await page.request.get('/admin/ask')).text();
    expect(html).toContain('data-testid="conversation-skeleton"');
    expect(html).toContain('data-testid="title-skeleton"');
    expect(html).not.toContain('Try asking');

    // Nothing to restore: a new chat, with its examples and no placeholders.
    await open(page, '/admin/ask');
    await expect(page.getByRole('heading', { name: 'Try asking' })).toBeVisible();
    await expect(page.getByTestId('conversation-skeleton')).toHaveCount(0);
    await expect(page.getByTestId('title-skeleton')).toHaveCount(0);
  });

  test('the history sidebar on the full page shuts to a bar of icons and comes back @desktop-only', async ({
    page,
  }) => {
    await open(page, '/admin/ask');
    const sidebar = page.getByRole('complementary');
    await expect(sidebar.getByRole('button', { name: '+ New chat' })).toBeVisible();

    // Shut, it is a bar of icons: open it, new chat, search.
    await sidebar.getByRole('button', { name: 'Close' }).click();
    const reopen = sidebar.getByRole('button', { name: 'Open history' });
    await expect(reopen).toBeVisible();
    await expect(sidebar.getByRole('button', { name: 'New chat', exact: true })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: '+ New chat' })).toHaveCount(0);
    // Remembered for the next visit.
    await page.reload();
    await expect(reopen).toBeVisible();

    // Search opens it with the cursor in the search field.
    await sidebar.getByRole('button', { name: 'Search conversations' }).click();
    await expect(sidebar.getByRole('searchbox')).toBeFocused();
    await expect(reopen).toHaveCount(0);

    await sidebar.getByRole('button', { name: 'Close' }).click();
    await reopen.click();
    await expect(sidebar.getByRole('button', { name: '+ New chat' })).toBeVisible();
  });

  test('Stop halts the reply; what it wrote stays, labelled Stopped, after a reload', async ({
    page,
    marker,
  }) => {
    const partial = `The first steps for ${marker} are`;
    await eve.script(marker, [{ answer: `Never sent ${marker}`, hold: { partial } }]);

    const dock = await askInDock(page, `How do I close ${marker}?`);
    await expect(dock.getByText(partial)).toBeVisible({ timeout: 30_000 });

    // While answering, Send is Stop, and it says what it does not undo.
    await expect(dock.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
    const stop = dock.getByRole('button', { name: 'Stop', exact: true });
    await expect(stop).toHaveAttribute('title', /Anything already done .* stays/);
    const saved = page.waitForResponse(
      (r) =>
        r.url().includes('/api/admin/knowledge-ask') &&
        r.request().method() === 'POST' &&
        (r.request().postData() ?? '').includes('"stopped"')
    );
    await stop.click();

    await expect(dock.getByText('Stopped', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(dock.getByText(partial)).toBeVisible();
    await expect(dock.getByText(`Never sent ${marker}`)).toHaveCount(0);
    await expect(dock.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
    expect((await saved).ok()).toBe(true);

    const session = await eve.knowledgeSession(marker);
    expect(session.cancels).toEqual(['turn-1']);

    // A fresh load of the full page reopens it from the log: still there, still Stopped.
    await open(page, '/admin/ask');
    const main = page.getByRole('main');
    await expect(main.getByText(partial)).toBeVisible({ timeout: 15_000 });
    await expect(main.getByText('Stopped', { exact: true })).toBeVisible();
  });

  test('queued messages each get their own reply, in order', async ({ page, marker }) => {
    const partial = `Looking into ${marker}`;
    await eve.script(marker, [
      { answer: `First answer ${marker}`, hold: { partial } },
      { answer: `Second answer ${marker}` },
      { answer: `Third answer ${marker}` },
    ]);

    await open(page, '/admin/ask');
    const main = page.getByRole('main');
    const composer = main.getByLabel('Your question');
    await composer.fill(`Opening question ${marker}`);
    await main.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(main.getByText(partial)).toBeVisible({ timeout: 30_000 });

    // Enter queues while answering; so does the Queue button.
    await composer.fill(`Follow-up one ${marker}`);
    await composer.press('Enter');
    await composer.fill(`Follow-up two ${marker}`);
    await main.getByRole('button', { name: 'Queue', exact: true }).click();
    const queued = main.getByRole('region', { name: 'Queued messages' });
    await expect(queued.getByRole('listitem')).toHaveCount(2);
    await expect(queued.getByRole('listitem').first()).toContainText(`Follow-up one ${marker}`);

    const session = await eve.knowledgeSession(marker);
    await eve.release(session.id);

    await expect(main.getByText(`Third answer ${marker}`)).toBeVisible({ timeout: 30_000 });
    await expect(main.getByText(`First answer ${marker}`)).toBeVisible();
    await expect(main.getByText(`Second answer ${marker}`)).toBeVisible();
    await expect(queued).toHaveCount(0);
    // One turn per message, in the order they were queued.
    const { messages } = await eve.session(session.id);
    expect(messages).toHaveLength(3);
    expect(messages[1]).toContain(`Follow-up one ${marker}`);
    expect(messages[2]).toContain(`Follow-up two ${marker}`);
  });

  test('a queued message survives leaving the page and sends when the answer ends', async ({
    page,
    marker,
  }) => {
    const partial = `Checking ${marker}`;
    await eve.script(marker, [
      { answer: `First answer ${marker}`, hold: { partial } },
      { answer: `Queued answer ${marker}` },
    ]);

    const dock = await askInDock(page, `Where is ${marker}?`);
    await expect(dock.getByText(partial)).toBeVisible({ timeout: 30_000 });
    const stored = page.waitForResponse(
      (r) =>
        r.url().includes('/api/admin/knowledge-queue') &&
        r.request().method() === 'POST' &&
        r.status() === 201
    );
    await dock.getByLabel('Your question').fill(`And after that, ${marker}?`);
    await dock.getByLabel('Your question').press('Enter');
    await expect(
      dock.getByRole('region', { name: 'Queued messages' }).getByRole('listitem')
    ).toHaveCount(1);
    await stored;

    // A full page load elsewhere: the dock's React state is gone.
    await open(page, '/admin/ask');
    const main = page.getByRole('main');
    const queued = main.getByRole('region', { name: 'Queued messages' });
    await expect(queued.getByText(`And after that, ${marker}?`)).toBeVisible({ timeout: 15_000 });

    const session = await eve.knowledgeSession(marker);
    await eve.release(session.id);
    await expect(main.getByText(`Queued answer ${marker}`)).toBeVisible({ timeout: 30_000 });
    await expect(queued).toHaveCount(0);
    const { messages } = await eve.session(session.id);
    expect(messages).toHaveLength(2);
    expect(messages[1]).toContain(`And after that, ${marker}?`);
  });

  test('Send now steers a queued message into the running reply', async ({ page, db, marker }) => {
    const partial = `Drafting ${marker}`;
    const question = `Which tub for ${marker}?`;
    const steer = `Only the left tub, ${marker}`;
    await eve.script(marker, [{ answer: `Left tub answer ${marker}`, hold: { partial } }]);

    const dock = await askInDock(page, question);
    await expect(dock.getByText(partial)).toBeVisible({ timeout: 30_000 });
    await dock.getByLabel('Your question').fill(steer);
    await dock.getByLabel('Your question').press('Enter');
    const queued = dock.getByRole('region', { name: 'Queued messages' });
    await queued.getByRole('button', { name: 'Send now', exact: true }).click();

    // It joins the running turn: shown inside it, and the answer takes it in.
    await expect(queued).toHaveCount(0);
    await expect(dock.getByText(steer)).toBeVisible();
    await expect(dock.getByText('Sent while answering')).toBeVisible();
    await expect(dock.getByText(`Left tub answer ${marker}`)).toBeVisible({ timeout: 30_000 });
    const session = await eve.knowledgeSession(marker);
    expect(session.messages).toHaveLength(2);
    expect(session.messages[1]).toContain('While you were answering');
    expect(session.messages[1]).toContain(steer);

    // The log keeps the original question; the steer is recorded with the turn.
    await expect
      .poll(async () => {
        const { data } = await db
          .from('knowledge_queries')
          .select('question, steers, status')
          .eq('session_id', session.id);
        return data;
      })
      .toEqual([
        {
          question,
          steers: [expect.objectContaining({ text: steer })],
          status: 'answered',
        },
      ]);

    // Reopened from the history, the steer still shows inside its turn.
    await open(page, '/admin/ask');
    const main = page.getByRole('main');
    await expect(main.getByText(`Left tub answer ${marker}`)).toBeVisible({ timeout: 15_000 });
    await expect(main.getByText(steer, { exact: true })).toBeVisible();
    await expect(main.getByText('Sent while answering')).toBeVisible();
  });
});

test.describe('without the Pyre Agent page', () => {
  test.use({ storageState: STAFF.storageState as string });

  test('there is no dock', async ({ page }) => {
    await open(page, '/admin/water');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pyre Agent' })).toHaveCount(0);
  });
});
