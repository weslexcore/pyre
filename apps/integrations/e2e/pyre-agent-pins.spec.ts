// Pinning a Pyre Agent conversation: it moves to the Pinned section at the
// top of the person's own history, and stays there. The conversations are
// written straight into the log the history is read from.

import type { Page } from '@playwright/test';
import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import type { SupabaseClient } from '@supabase/supabase-js';
import { expect, test } from './pyre-agent-helpers';
import { ADMIN } from './roles';
import { open } from './test';

const HISTORY = '/api/admin/knowledge-history';
const HOUR = 60 * 60 * 1000;

/** Log one question per entry, each its own conversation unless they share a session id. */
async function logQuestions(
  db: SupabaseClient,
  email: string,
  questions: { sessionId: string; question: string; hoursAgo: number }[]
) {
  await db
    .from('knowledge_queries')
    .insert(
      questions.map(({ sessionId, question, hoursAgo }, index) => ({
        session_id: sessionId,
        turn_id: `turn-${index}`,
        asked_by: email,
        question,
        answer: 'Done.',
        status: 'answered',
        asked_at: new Date(Date.now() - hoursAgo * HOUR).toISOString(),
      }))
    )
    .throwOnError();
}

async function clear(db: SupabaseClient, marker: string) {
  await db.from('pyre_agent_conversation_pins').delete().like('conversation_id', `${marker}%`);
  await db.from('pyre_agent_conversation_states').delete().like('conversation_id', `${marker}%`);
  await db.from('pyre_agent_conversation_shares').delete().like('conversation_id', `${marker}%`);
  await db.from('knowledge_queries').delete().like('session_id', `${marker}%`);
}

test.describe('in the history', () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('a pinned conversation goes to the top, and stays until it is unpinned', async ({
    page,
    db,
    marker,
    isMobile,
  }) => {
    await logQuestions(db, ADMIN.email, [
      { sessionId: `${marker}-old`, question: `Older ${marker}`, hoursAgo: 24 * 5 },
      { sessionId: `${marker}-new`, question: `Newer ${marker}`, hoursAgo: 24 * 4 },
    ]);
    /** The history, narrowed to this test's own conversations. */
    const openHistory = async (on: Page) => {
      await open(on, '/admin/ask');
      const main = on.getByRole('main');
      if (isMobile) await main.getByRole('button', { name: 'History', exact: true }).click();
      await main.getByRole('searchbox', { name: 'Search conversations' }).fill(marker);
      return main.getByRole('navigation', { name: 'Previous conversations' });
    };
    try {
      let list = await openHistory(page);
      const rows = () => list.getByRole('listitem');
      const pinnedSection = () =>
        list.locator('section').filter({ has: page.getByRole('heading', { name: 'Pinned' }) });
      await expect(rows()).toHaveText([/Newer/, /Older/]);
      await expect(pinnedSection()).toHaveCount(0);

      await rows().filter({ hasText: 'Older' }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
      await expect(pinnedSection().getByRole('listitem')).toHaveText([/Older/]);
      await expect(rows()).toHaveText([/Older/, /Newer/]);
      const saved = async () =>
        (
          await db
            .from('pyre_agent_conversation_pins')
            .select('user_email')
            .eq('conversation_id', `${marker}-old`)
            .throwOnError()
        ).data;
      await expect.poll(saved).toEqual([{ user_email: ADMIN.email }]);

      list = await openHistory(page);
      await expect(pinnedSection().getByRole('listitem')).toHaveText([/Older/]);
      await pinnedSection()
        .getByRole('button', { name: `Unpin Older ${marker}` })
        .click();
      await expect(rows()).toHaveText([/Newer/, /Older/]);
      await expect(pinnedSection()).toHaveCount(0);
      await expect.poll(saved).toEqual([]);
    } finally {
      await page.close();
      await clear(db, marker);
    }
  });
});

test("a pin is the person's own, outlasts newer questions, and goes when it is archived", {
  tag: DESKTOP_ONLY_TAG,
}, async ({ db, as, marker, revocableScheduler: owner }) => {
  const id = `${marker}-kept`;
  const listed = async (client: typeof owner.client) => {
    const response = await client.get(HISTORY);
    expect(response.status(), await response.text()).toBe(200);
    const { conversations } = (await response.json()) as {
      conversations: { sessionId: string; pinned?: boolean; archived?: boolean }[];
    };
    return conversations.find((c) => c.sessionId === id);
  };
  const change = (client: typeof owner.client, action: string, more = {}) =>
    client.post(HISTORY, { data: { sessionId: id, action, ...more } });
  try {
    await logQuestions(db, owner.email, [
      { sessionId: id, question: `Keep ${marker}`, hoursAgo: 24 * 30 },
    ]);
    const admin = await as(ADMIN);
    // Somebody else's conversation cannot be pinned until it is shared.
    expect((await change(admin, 'pin')).status()).toBe(404);
    expect((await change(owner.client, 'share', { email: ADMIN.email })).status()).toBe(200);
    expect((await change(admin, 'pin')).status()).toBe(200);
    expect((await listed(admin))?.pinned).toBe(true);
    expect(await listed(owner.client)).toBeTruthy();
    expect((await listed(owner.client))?.pinned).toBeUndefined();

    // More newer questions than the list reads back: only a pin keeps it listed.
    await logQuestions(
      db,
      owner.email,
      Array.from({ length: 610 }, (_, i) => ({
        sessionId: `${marker}-newer-${i}`,
        question: `Newer ${i}`,
        hoursAgo: 1 + i / 100,
      }))
    );
    expect(await listed(owner.client)).toBeUndefined();
    expect((await change(owner.client, 'pin')).status()).toBe(200);
    expect((await listed(owner.client))?.pinned).toBe(true);

    // Archived, the owner's pin is gone and the other person's is not.
    expect((await change(owner.client, 'archive')).status()).toBe(200);
    const { data: left } = await db
      .from('pyre_agent_conversation_pins')
      .select('user_email')
      .eq('conversation_id', id)
      .throwOnError();
    expect(left).toEqual([{ user_email: ADMIN.email }]);
    expect((await change(owner.client, 'delete')).status()).toBe(200);
    expect(await listed(admin)).toBeUndefined();
    expect((await change(admin, 'pin')).status()).toBe(404);
  } finally {
    await clear(db, marker);
  }
});
