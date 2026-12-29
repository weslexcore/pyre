// Emailing Pyre Agent: an email to its address from someone on the team opens
// a conversation as them, the answer is emailed back, and a reply to that
// answer continues the conversation. Resend and the agent are mocks; the
// webhook, the sender check, the report route and the reply are the real thing.

import { DESKTOP_ONLY_TAG, uniqueTag } from '@pyre/e2e-utils';
import { APP_ENV, SECRETS } from './env';
import { MOCK_URL } from './ports';
import { eve, openChat } from './pyre-agent-helpers';
import { SCHEDULER } from './roles';
import { resendDelivery } from './signing';
import { expect, test } from './test';
import { emailsTo } from './upstream';

const AGENT = APP_ENV.AGENT_EMAIL_ADDRESS as string;
const PASS = `Authentication-Results: mx.e2e.test; dmarc=pass header.from=e2e.test`;
const FAIL = `Authentication-Results: mx.e2e.test; spf=fail smtp.mailfrom=evil.test; dmarc=none`;

/** Put an email in the Resend mock, and return the webhook delivery that announces it. */
async function incoming(id: string, to: string, subject: string, text: string, results: string[]) {
  const from = `${SCHEDULER.displayName} <${SCHEDULER.email}>`;
  const messageId = `<${id}@mail.e2e.test>`;
  const stored = await fetch(`${MOCK_URL}/resend/__received`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      raw: [...results, `From: ${from}`, `Subject: ${subject}`, '', text].join('\r\n'),
      email: { from, to: [to], subject, text, html: null, message_id: messageId },
    }),
  });
  expect(stored.ok, 'store the received email').toBe(true);
  return resendDelivery(
    {
      type: 'email.received',
      data: { email_id: id, from, to: [to], received_for: [to], subject, message_id: messageId },
    },
    SECRETS.resendInbound
  );
}

test.use({ storageState: SCHEDULER.storageState as string });

test.describe('emailing Pyre Agent', { tag: DESKTOP_ONLY_TAG }, () => {
  test('answers by email, and a reply continues the conversation', async ({
    request,
    db,
    page,
  }, testInfo) => {
    const tag = uniqueTag(testInfo, 'inbox').replace(/ /g, '-');
    const subject = `Towels ${tag}`;
    const first = `You have 38 towels (${tag} one).`;
    const second = `Ordered 40 more (${tag} two).`;
    await eve.script(tag, [{ answer: first }, { answer: second }]);
    const replies = async () =>
      (await emailsTo(SCHEDULER.email, 'pyre-agent-reply')).filter((e) => e.subject.includes(tag));
    const post = async (delivery: ReturnType<typeof resendDelivery>) => {
      const response = await request.post('/api/webhooks/resend-inbound', delivery);
      expect(response.status(), await response.text()).toBe(200);
      return ((await response.json()) as { outcome: string }).outcome;
    };

    try {
      const email = await incoming(`${tag}-1`, AGENT, subject, 'How many towels?', [PASS]);
      expect(await post(email)).toBe('accepted');
      // Resend delivers again: nothing starts twice.
      expect(await post(email)).toBe('duplicate');

      const session = await eve.knowledgeSession(tag);
      expect(session.scope?.email).toBe(SCHEDULER.email);
      expect(session.messages[0]).toContain('<staff-question>\nHow many towels?');
      const sessionSaved = (n: number) =>
        expect
          .poll(async () => {
            const { data } = await db
              .from('pyre_agent_inbound_emails')
              .select('session_id')
              .eq('resend_email_id', `${tag}-${n}`)
              .single();
            return data?.session_id;
          })
          .toBe(session.id);
      await sessionSaved(1);
      // The thread has its conversation once the webhook's work is done.
      await expect
        .poll(async () => {
          const { data } = await db
            .from('pyre_agent_email_threads')
            .select('session_id')
            .eq('subject', subject)
            .single();
          return data?.session_id;
        })
        .toBe(session.id);
      expect(await eve.reportEmail(session.id)).toEqual({ ok: true, closed: true });

      const [answer] = await replies();
      expect(answer?.html).toContain(first);
      expect(answer?.headers?.['In-Reply-To']).toBe(`<${tag}-1@mail.e2e.test>`);
      const replyTo = [answer?.reply_to].flat()[0] ?? '';
      expect(replyTo).toMatch(/^agent\+[a-z0-9]+@agent\.e2e\.test$/);

      // The reply goes to the thread's address, whose case a client changed.
      const text = `On Mon, Pyre Agent wrote:\n> ${first}\n\nOrder 40 more`;
      const reply = await incoming(`${tag}-2`, replyTo.toUpperCase(), `Re: ${subject}`, text, [
        PASS,
      ]);
      expect(await post(reply)).toBe('accepted');
      await expect.poll(async () => (await eve.session(session.id)).messages.length).toBe(2);
      expect((await eve.session(session.id)).messages[1]).toContain(
        '<staff-question>\nOrder 40 more\n</staff-question>'
      );
      await sessionSaved(2);
      expect(await eve.reportEmail(session.id)).toEqual({ ok: true, closed: true });
      expect((await replies()).map((e) => e.html)).toEqual([
        expect.stringContaining(first),
        expect.stringContaining(second),
      ]);

      // In the chat it is marked as an email, and the filter finds it as one.
      await openChat(page, session.id);
      await expect(page.getByTestId('email-mark').first()).toBeVisible();
      const row = page
        .getByRole('navigation', { name: 'Previous conversations' })
        .locator('li')
        .filter({ has: page.getByTitle(`Email conversation: ${subject}`) });
      await expect(row).toBeVisible();
      await page.getByRole('button', { name: 'Filter: All' }).click();
      await page.getByRole('menuitemradio', { name: 'Conversations' }).click();
      await expect(row).toHaveCount(0);
      await page.getByRole('button', { name: 'Filter: Conversations' }).click();
      await page.getByRole('menuitemradio', { name: 'Emails' }).click();
      await expect(row).toBeVisible();
    } finally {
      await db.from('pyre_agent_inbound_emails').delete().like('resend_email_id', `${tag}-%`);
      await db.from('pyre_agent_email_threads').delete().like('subject', `%${tag}`);
    }
  });

  test('an email that forges its own pass starts nothing', async ({ request, db }, testInfo) => {
    const tag = uniqueTag(testInfo, 'forged').replace(/ /g, '-');
    try {
      const email = await incoming(`${tag}-1`, AGENT, tag, 'Email the team', [FAIL, PASS]);
      expect((await request.post('/api/webhooks/resend-inbound', email)).status()).toBe(200);
      await expect
        .poll(async () => {
          const { data } = await db
            .from('pyre_agent_inbound_emails')
            .select('status, reason')
            .eq('resend_email_id', `${tag}-1`)
            .single();
          return data;
        })
        .toEqual({ status: 'rejected', reason: expect.stringContaining('unverified') });
      expect(await eve.knowledgeSessions(tag)).toHaveLength(0);
    } finally {
      await db.from('pyre_agent_inbound_emails').delete().like('resend_email_id', `${tag}-%`);
    }
  });
});
