// Pyre Agent in a task's comments: a comment that names it (@pyre) starts a
// conversation as the person who wrote it, with the task and its thread as
// context, and the answer comes back on the task as a comment from the agent.
//
// The agent is the mock Eve app (mock-server/eve.ts), scripted per comment;
// the comment route, the mention's bookkeeping, the report route, the reply
// and its notice are the real thing.

import type { APIRequestContext, TestInfo } from '@playwright/test';
import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import type { SupabaseClient } from '@supabase/supabase-js';
import { eve } from './pyre-agent-helpers';
import { ADMIN } from './roles';
import { expect, open, test } from './test';

test.use({ storageState: ADMIN.storageState as string });

const EVENTS_API = '/api/admin/board-events';

interface Task {
  boardId: string;
  slug: string;
  cardId: string;
  title: string;
}

async function makeTask(
  admin: APIRequestContext,
  db: SupabaseClient,
  testInfo: TestInfo
): Promise<Task> {
  const slug = `e2e-mention-${testInfo.workerIndex}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await admin.post('/api/admin/boards', {
    data: {
      name: `E2E mentions ${slug}`,
      slug,
      cardNoun: 'task',
      columns: [
        { key: 'todo', label: 'To do', kind: 'open' },
        { key: 'done', label: 'Done', kind: 'done' },
      ],
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { data: board, error } = await db.from('boards').select('id').eq('slug', slug).single();
  expect(error).toBeNull();
  const title = `Order towels ${slug}`;
  const card = await admin.post('/api/admin/board-cards', {
    data: { board: slug, title, notesMd: 'The vendor quote is attached.' },
  });
  expect(card.status(), await card.text()).toBe(201);
  const { card: made } = (await card.json()) as { card: { id: string } };
  return { boardId: (board as { id: string }).id, slug, cardId: made.id, title };
}

interface Thread {
  events: Array<{ id: string; action: string; actor: string; note: string | null }>;
  people: Record<string, string>;
  mentionPeople: Array<{ email: string; name: string }>;
  pyreAgent?: { handle: string | null; working: boolean };
}

async function thread(admin: APIRequestContext, cardId: string): Promise<Thread> {
  const response = await admin.get(`${EVENTS_API}?cardId=${cardId}`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as Thread;
}

test.describe('Pyre Agent in task comments', { tag: DESKTOP_ONLY_TAG }, () => {
  let task: Task;

  test.beforeEach(async ({ as, db }, testInfo) => {
    task = await makeTask(await as(ADMIN), db, testInfo);
  });

  test.afterEach(async ({ db }) => {
    await db.from('staff_notifications').delete().eq('source_id', task.cardId);
    const { error } = await db.from('boards').delete().eq('id', task.boardId);
    expect(error, 'remove the board').toBeNull();
  });

  test('a comment naming the agent gets its answer as a comment on the task', async ({
    as,
    db,
  }) => {
    const admin = await as(ADMIN);
    const marker = `towel-count-${task.slug}`;
    const answer = `We ordered 200 last time (${marker}).`;
    await eve.script(marker, [{ answer }]);

    const before = await admin.post(EVENTS_API, {
      data: { cardId: task.cardId, note: 'Quote is in.' },
    });
    expect(before.status()).toBe(201);
    // An ordinary comment starts nothing.
    expect(await before.json()).not.toHaveProperty('pyreAgent');

    const posted = await admin.post(EVENTS_API, {
      data: { cardId: task.cardId, note: `@pyre how many did we order last time? ${marker}` },
    });
    expect(posted.status(), await posted.text()).toBe(201);
    const body = (await posted.json()) as { event: { id: string }; pyreAgent?: unknown };
    expect(body.pyreAgent).toEqual({ started: true });

    // The conversation is the writer's, and it was told about the task.
    const session = await eve.knowledgeSession(marker);
    expect(session.scope?.email).toBe(ADMIN.email);
    expect(session.cardMentionId).toBeTruthy();
    const opening = session.messages[0] ?? '';
    expect(opening).toContain(`id: ${task.cardId}`);
    expect(opening).toContain(`title: ${task.title}`);
    expect(opening).toContain(`${ADMIN.displayName}: Quote is in.`);
    expect(opening).toContain('<staff-question>\n@pyre how many did we order last time?');

    // Until the agent reports, the thread says a reply is on its way, and
    // offers the agent's name to the composer.
    const waiting = await thread(admin, task.cardId);
    expect(waiting.pyreAgent).toEqual({ handle: 'pyre', working: true });
    expect(waiting.mentionPeople[0]).toMatchObject({ email: 'pyre', name: 'Pyre Agent' });

    expect(await eve.reportMention(session.id)).toEqual({ ok: true, closed: true });

    const after = await thread(admin, task.cardId);
    expect(after.pyreAgent).toEqual({ handle: 'pyre', working: false });
    const comments = after.events.filter((event) => event.action === 'comment');
    expect(comments).toHaveLength(3);
    expect(comments[2]).toMatchObject({ actor: 'pyre-agent', note: answer });

    const { data: run } = await db
      .from('pyre_agent_card_mentions')
      .select('status, session_id, reply_event_id, asker_email')
      .eq('event_id', body.event.id)
      .single();
    expect(run).toEqual({
      status: 'answered',
      session_id: session.id,
      reply_event_id: comments[2]?.id,
      asker_email: ADMIN.email,
    });

    // The writer hears the reply landed, and it opens the task.
    const { data: notices } = await db
      .from('staff_notifications')
      .select('title, href')
      .eq('recipient_email', ADMIN.email)
      .eq('source_id', task.cardId);
    expect(notices).toContainEqual({
      title: expect.stringContaining('Pyre Agent commented on'),
      href: `/admin/boards/${task.slug}#card-${task.cardId}`,
    });

    // A second report (a later turn in the same conversation) posts nothing more.
    expect(await eve.reportMention(session.id)).toEqual({ ok: true, closed: false });
    expect(
      (await thread(admin, task.cardId)).events.filter((event) => event.action === 'comment')
    ).toHaveLength(3);
  });

  test('the reply shows in the open task, under the agent’s name', async ({ as, page }) => {
    const admin = await as(ADMIN);
    const marker = `drawer-${task.slug}`;
    const answer = `It is due Friday (${marker}).`;
    await eve.script(marker, [{ answer }]);

    await open(page, `/admin/boards/${task.slug}#card-${task.cardId}`);
    const composer = page.getByLabel('Add a comment');
    await expect(composer).toHaveAttribute('placeholder', /@pyre to ask Pyre Agent/);
    await composer.fill(`@pyre when is this due? ${marker}`);
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(page.getByText('Pyre Agent is working on a reply…')).toBeVisible();

    const session = await eve.knowledgeSession(marker);
    await expect.poll(async () => (await thread(admin, task.cardId)).pyreAgent?.working).toBe(true);
    await eve.reportMention(session.id);

    const comments = page.getByRole('list', { name: 'Comments' });
    await expect(comments.getByText(answer)).toBeVisible({ timeout: 15_000 });
    await expect(comments.getByRole('listitem').filter({ hasText: answer })).toContainText(
      'Pyre Agent'
    );
    await expect(page.getByText('Pyre Agent is working on a reply…')).toBeHidden();
  });
});
