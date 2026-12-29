// "Chat" on a newsletter and on a journey: the chat opens beside the editor on
// a new conversation about it, the agent is told which one, and the change it
// suggests, once approved in the chat, is what the editor then shows, so the
// person's next edit is made on top of it.
//
// The agent is the mock Eve app (mock-server/eve.ts): its turn is scripted, and
// its suggestion is filed through the app's real /api/agent/pyre.

import type { Page } from '@playwright/test';
import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import type { SupabaseClient } from '@supabase/supabase-js';
import { eve, expect, test } from './pyre-agent-helpers';
import { EMAIL_EDITOR } from './roles';
import { open } from './test';

const content = (subject: string, text: string) => ({
  type: 'blocks',
  subject,
  preview: '',
  background: 'clouds',
  blocks: [{ type: 'paragraph', text }],
});

const PRICES = 'Prices:\n\n| Session | Price |\n| --- | ---: |\n| Community | $35 |';

/** Ask in the window that opened, and approve what the agent suggests. */
async function askAndApprove(page: Page, about: string, question: string, answer: string) {
  const chat = page.getByRole('dialog', { name: 'Pyre Agent' });
  await expect(chat.getByText(about, { exact: true })).toBeVisible();
  await chat.getByLabel('Your question').fill(question);
  await chat.getByLabel('Your question').press('Enter');
  await expect(chat.getByText(answer).last()).toBeVisible({ timeout: 30_000 });
  await chat.getByRole('button', { name: 'Approve', exact: true }).click();
}

async function clearSuggestions(db: SupabaseClient, marker: string) {
  const sessions = (await eve.knowledgeSessions(marker)).map((s) => s.id);
  await db.from('agent_suggestions').delete().in('agent_session_id', sessions).throwOnError();
  await db.from('agent_suggestion_runs').delete().in('source_id', sessions).throwOnError();
}

test.describe('Chat on an email', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: EMAIL_EDITOR.storageState as string });

  test('changes the newsletter that is open, table and all', async ({ page, db, marker }) => {
    const subject = `Before ${marker}`;
    const revised = `After ${marker}`;
    const campaign = `e2e-chat-${crypto.randomUUID().slice(0, 8)}`;
    const { data: issue } = await db
      .from('newsletters')
      .insert({ campaign, list: 'newsletter', content: content(subject, 'As first written.') })
      .select('id')
      .single()
      .throwOnError();
    const id = (issue as { id: string }).id;
    try {
      await open(page, `/admin/newsletters/${id}`);
      // Typed a moment ago: the agent has to be given it, so it is saved first.
      const typed = `${subject} typed`;
      await page.getByPlaceholder(/How was your first session/).fill(typed);
      await page.getByRole('button', { name: 'Chat', exact: true }).click();
      const chat = page.getByRole('dialog', { name: 'Pyre Agent' });
      await expect(chat.getByText(`Newsletter: ${typed}`, { exact: true })).toBeVisible();
      const { data: saved } = await db
        .from('newsletters')
        .select('content, updated_at')
        .eq('id', id)
        .single()
        .throwOnError();
      expect((saved as { content: { subject: string } }).content.subject).toBe(typed);

      await eve.script(marker, [
        {
          calls: [
            {
              tool: 'suggest_newsletter_edit',
              input: {
                newsletterId: id,
                baseUpdatedAt: (saved as { updated_at: string }).updated_at,
                campaign,
                list: 'newsletter',
                content: content(revised, PRICES),
                rationale: 'Asked for in the chat',
              },
            },
          ],
          answer: `Suggested the prices ${marker}.`,
        },
      ]);
      await askAndApprove(
        page,
        `Newsletter: ${typed}`,
        `Add a price table ${marker}`,
        `Suggested the prices ${marker}.`
      );
      // Told which newsletter, ahead of the person's words.
      const [session] = await eve.knowledgeSessions(marker);
      expect(session.messages[0]).toContain('<about-newsletter>');
      expect(session.messages[0]).toContain(id);

      // The editor under the chat shows it without a reload, and so does the
      // preview, with the table drawn as one.
      await expect(page.getByPlaceholder(/How was your first session/)).toHaveValue(revised);
      const preview = page.frameLocator('iframe[title="Newsletter preview"]');
      await expect(preview.getByRole('cell', { name: 'Community' })).toBeVisible();
      await expect(page.getByText('All changes saved')).toBeVisible();
    } finally {
      await clearSuggestions(db, marker);
      await db.from('newsletters').delete().eq('id', id).throwOnError();
    }
  });

  test('changes the journey that is open, once nothing in it is unsaved', async ({
    page,
    db,
    marker,
  }) => {
    const id = `e2e-chat-${crypto.randomUUID().slice(0, 8)}`;
    const name = `Before ${marker}`;
    const revised = `After ${marker}`;
    const definition = {
      description: '',
      trigger: { type: 'manual' },
      steps: [
        {
          key: 'hello',
          name: 'Hello',
          timing: { anchor: 'trigger', offsetHours: 0 },
          content: content('Hello', 'The sauna is warm.'),
        },
      ],
    };
    await db.from('journeys').insert({ id, name, definition }).throwOnError();
    try {
      await open(page, `/admin/journeys/${id}`);
      const chatButton = page.getByRole('button', { name: 'Chat', exact: true });
      const nameField = page.getByLabel('Journey name');
      // The agent reads what is saved, so not while something isn't.
      await nameField.fill(`${name} typed`);
      await expect(chatButton).toBeDisabled();
      await page.getByRole('button', { name: 'Discard' }).click();
      await expect(nameField).toHaveValue(name);
      await chatButton.click();

      await eve.script(marker, [
        {
          calls: [
            {
              tool: 'suggest_journey_edit',
              input: {
                journeyId: id,
                baseRevision: 1,
                name: revised,
                definition,
                rationale: 'Asked for in the chat',
              },
            },
          ],
          answer: `Suggested the name ${marker}.`,
        },
      ]);
      await askAndApprove(
        page,
        `Journey: ${name}`,
        `Rename it ${marker}`,
        `Suggested the name ${marker}.`
      );
      const [session] = await eve.knowledgeSessions(marker);
      expect(session.messages[0]).toContain('<about-journey>');
      expect(session.messages[0]).toContain(id);

      // The editor is on the new revision, with nothing to save.
      await expect(nameField).toHaveValue(revised);
      await expect(page.getByText(/revision 2/)).toBeVisible();
      await expect(chatButton).toBeEnabled();
    } finally {
      await clearSuggestions(db, marker);
      await db.from('journey_revisions').delete().eq('journey_id', id).throwOnError();
      await db.from('journeys').delete().eq('id', id).throwOnError();
    }
  });
});
