// Emailing Pyre Agent: an email to its address from someone on the team opens
// a conversation as them, the answer is emailed back, and a reply to that
// answer continues the conversation. Resend and the agent are mocks; the
// webhook, the sender check, the report route and the reply are the real thing.

import { DESKTOP_ONLY_TAG, uniqueTag } from '@pyre/e2e-utils';
import { APP_ENV, SECRETS } from './env';
import { MOCK_URL } from './ports';
import { ask, eve, openChat, pyreOp } from './pyre-agent-helpers';
import { type Role, SCHEDULE_VIEWER, SCHEDULER, STAFF } from './roles';
import { resendDelivery } from './signing';
import { expect, test } from './test';
import { emailsTo } from './upstream';

const AGENT = APP_ENV.AGENT_EMAIL_ADDRESS as string;
const PASS = `Authentication-Results: mx.e2e.test; dmarc=pass header.from=e2e.test`;
/** A 1x1 PNG. */
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const FAIL = `Authentication-Results: mx.e2e.test; spf=fail smtp.mailfrom=evil.test; dmarc=none`;

/** Put an email in the Resend mock, and return the webhook delivery that announces it. */
async function incoming(
  id: string,
  to: string,
  subject: string,
  text: string,
  results: string[],
  files: { filename: string; content_type: string; content: string }[] = [],
  { sender = SCHEDULER, cc = [] }: { sender?: Role; cc?: string[] } = {}
) {
  const from = `${sender.displayName} <${sender.email}>`;
  const messageId = `<${id}@mail.e2e.test>`;
  const stored = await fetch(`${MOCK_URL}/resend/__received`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      raw: [...results, `From: ${from}`, `Subject: ${subject}`, '', text].join('\r\n'),
      email: { from, to: [to], cc, subject, text, html: null, message_id: messageId },
      files: files.map((file, i) => ({
        id: `file-${i}`,
        size: Buffer.from(file.content, 'base64').length,
        content_id: null,
        content_disposition: 'attachment',
        ...file,
      })),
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
      const email = await incoming(
        `${tag}-1`,
        AGENT,
        subject,
        'How many towels?',
        [PASS],
        [
          { filename: 'shelf.png', content_type: 'image/png', content: PNG },
          { filename: 'count.csv', content_type: 'text/csv', content: btoa('towels,38') },
          { filename: 'stock.xlsx', content_type: 'application/vnd.ms-excel', content: btoa('x') },
        ]
      );
      expect(await post(email)).toBe('accepted');
      // Resend delivers again: nothing starts twice.
      expect(await post(email)).toBe('duplicate');

      const session = await eve.knowledgeSession(tag);
      expect(session.scope?.email).toBe(SCHEDULER.email);
      expect(session.messages[0]).toContain('<staff-question>\nHow many towels?');
      // What it came with: the photo and the CSV to read, the spreadsheet only named.
      expect(session.messages[0]).toContain('[file shelf.png image/png]');
      expect(session.messages[0]).toMatch(/- shelf\.png \(ref: chat\//);
      expect(session.messages[0]).toContain('towels,38');
      expect(session.messages[0]).toContain('stock.xlsx: only JPEG');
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
      expect(answer?.text).toContain(first);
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
      expect((await replies()).map((e) => e.text)).toEqual([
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

  test('answers everyone on the email, and shares the chat with the team on it', async ({
    request,
    db,
  }, testInfo) => {
    const tag = uniqueTag(testInfo, 'everyone').replace(/ /g, '-');
    const subject = `Laundry ${tag}`;
    const vendor = `${tag}@laundry.test`.toLowerCase();
    const first = `Pickup is Friday (${tag} one).`;
    const second = `Moved to Monday (${tag} two).`;
    await eve.script(tag, [{ answer: first }, { answer: second }]);
    const post = async (delivery: ReturnType<typeof resendDelivery>) =>
      expect((await request.post('/api/webhooks/resend-inbound', delivery)).status()).toBe(200);
    const replyTo = async (person: Role) =>
      (await emailsTo(person.email, 'pyre-agent-reply')).filter((e) => e.subject.includes(tag));
    /** The email's run and its thread are both stored: the webhook's work is done. */
    const started = (n: number) =>
      expect
        .poll(async () => {
          const { data } = await db
            .from('pyre_agent_inbound_emails')
            .select('session_id')
            .eq('resend_email_id', `${tag}-${n}`)
            .single();
          return data?.session_id;
        })
        .toBeTruthy();

    try {
      const email = await incoming(`${tag}-1`, AGENT, subject, 'When is pickup?', [PASS], [], {
        cc: [`Viewer <${SCHEDULE_VIEWER.email}>`, vendor],
      });
      await post(email);
      const session = await eve.knowledgeSession(tag);
      expect(session.messages[0]).toContain(`${SCHEDULE_VIEWER.email} (on the team)`);
      expect(session.messages[0]).toContain(`${vendor} (outside the team)`);
      await started(1);
      // Shared with the one on the team, and nobody else.
      await expect
        .poll(async () => {
          const { data } = await db
            .from('pyre_agent_conversation_shares')
            .select('owner_email, shared_with_email')
            .eq('conversation_id', session.id);
          return data;
        })
        .toEqual([{ owner_email: SCHEDULER.email, shared_with_email: SCHEDULE_VIEWER.email }]);
      expect(await eve.reportEmail(session.id)).toEqual({ ok: true, closed: true });
      const [answer] = await replyTo(SCHEDULER);
      expect(answer?.text).toContain(first);
      expect(answer?.cc).toEqual([SCHEDULE_VIEWER.email, vendor]);
      expect(answer?.text).toContain('This conversation is shared');
      expect(answer?.text).toContain(SCHEDULE_VIEWER.displayName);

      // The colleague replies to all: the same conversation, as themselves.
      const thread = [answer?.reply_to].flat()[0] ?? '';
      const reply = await incoming(
        `${tag}-2`,
        thread,
        `Re: ${subject}`,
        'Make it Monday',
        [PASS],
        [],
        { sender: SCHEDULE_VIEWER, cc: [SCHEDULER.email, vendor] }
      );
      await post(reply);
      await expect.poll(async () => (await eve.session(session.id)).messages.length).toBe(2);
      expect((await eve.session(session.id)).messages[1]).toContain(
        `<sent-by>${SCHEDULE_VIEWER.email}</sent-by>`
      );
      await started(2);
      expect(await eve.reportEmail(session.id)).toEqual({ ok: true, closed: true });
      const [toColleague] = await replyTo(SCHEDULE_VIEWER);
      expect(toColleague?.text).toContain(second);
      expect(toColleague?.cc).toEqual([SCHEDULER.email, vendor]);
    } finally {
      await db.from('pyre_agent_inbound_emails').delete().like('resend_email_id', `${tag}-%`);
      await db.from('pyre_agent_email_threads').delete().like('subject', `%${tag}`);
    }
  });

  test('a reply to an email a chat sent comes back into that chat', async ({
    request,
    db,
    page,
  }, testInfo) => {
    const tag = uniqueTag(testInfo, 'sent').replace(/ /g, '-');
    const subject = `Digest ${tag}`;
    const body = `The tub was cold (${tag}).`;
    await eve.script(tag, [
      { answer: `Sent it (${tag} one).` },
      { answer: `It was 38 degrees (${tag} two).` },
      { answer: `Fixed on Tuesday (${tag} three).` },
    ]);
    const sentTo = async (person: Role) =>
      (await emailsTo(person.email, 'pyre-agent-email')).filter((e) => e.subject === subject);
    const sharedTo = async (conversationId: string) => {
      const { data, error } = await db
        .from('pyre_agent_conversation_shares')
        .select('shared_with_email')
        .eq('conversation_id', conversationId);
      expect(error).toBeNull();
      return (data ?? []).map((row) => row.shared_with_email);
    };
    const reply = async (n: number, to: string, text: string, sender: Role) => {
      const delivery = await incoming(`${tag}-${n}`, to, `Re: ${subject}`, text, [PASS], [], {
        sender,
      });
      expect((await request.post('/api/webhooks/resend-inbound', delivery)).status()).toBe(200);
      let session = '';
      await expect
        .poll(async () => {
          const { data } = await db
            .from('pyre_agent_inbound_emails')
            .select('session_id')
            .eq('resend_email_id', `${tag}-${n}`)
            .single();
          session = data?.session_id ?? '';
          return session;
        })
        .toBeTruthy();
      return session;
    };

    try {
      await openChat(page);
      await ask(page, `Email a digest ${tag}`, `Sent it (${tag} one).`);
      const chat = await eve.knowledgeSession(tag);
      const input = { to: [SCHEDULER.email, SCHEDULE_VIEWER.email, STAFF.email], subject };
      const result = await pyreOp(
        request,
        SCHEDULER.email,
        'email',
        { ...input, bodyMd: body },
        chat.id
      );
      expect(result.status, JSON.stringify(result.body)).toBe(200);

      // Nobody asked to share the chat, so they have the email alone.
      expect(result.body.chatSharedWith).toBeUndefined();
      expect(result.body.emailOnly).toHaveLength(2);

      const [mine] = await sentTo(SCHEDULER);
      const [theirs] = await sentTo(SCHEDULE_VIEWER);
      const thread = [mine?.reply_to].flat()[0] ?? '';
      expect(mine?.from).toContain(AGENT);
      expect(thread).toMatch(/^agent\+[a-z0-9]+@agent\.e2e\.test$/);
      // A colleague's reply reaches the agent and the person it was sent for.
      expect(theirs?.reply_to).toEqual([thread, SCHEDULER.email]);
      expect(theirs?.text).toContain('which you cannot see');
      // Plain text, with the way back only for someone who can open it.
      expect(mine?.html).toBeUndefined();
      expect(mine?.text).toContain(`/admin/ask?c=${chat.id}`);
      expect(theirs?.text).not.toContain('/admin/ask?c=');
      // Someone without Pyre Agent has only the person to reply to.
      const [other] = await sentTo(STAFF);
      expect([other?.reply_to].flat()).toEqual([SCHEDULER.email]);

      const answered = await reply(1, thread, 'How cold?', SCHEDULE_VIEWER);
      expect(answered).toBe(chat.id);
      const second = (await eve.session(chat.id)).messages[1];
      expect(second).toContain(`<sent-by>${SCHEDULE_VIEWER.email}</sent-by>`);
      expect(second).toContain(`answers the email "${subject}"`);
      expect(second).toContain('Do not reveal');
      expect(await eve.reportEmail(chat.id)).toEqual({ ok: true, closed: true });
      // Answered, and still not let in: no link, no share.
      const answers = await emailsTo(SCHEDULE_VIEWER.email, 'pyre-agent-reply');
      const answer = answers.find((e) => e.subject.includes(tag));
      expect(answer?.text).toContain(`(${tag} two)`);
      expect(answer?.text).not.toContain('Open the conversation');
      expect(await sharedTo(chat.id)).toEqual([]);

      // Only the one who started the chat may share it.
      const share = { to: [SCHEDULE_VIEWER.email], subject: `${subject} shared`, shareChat: true };
      const shared = await pyreOp(
        request,
        SCHEDULER.email,
        'email',
        { ...share, bodyMd: body },
        chat.id
      );
      expect(shared.body.chatSharedWith).toEqual([SCHEDULE_VIEWER.displayName]);
      expect(await sharedTo(chat.id)).toEqual([SCHEDULE_VIEWER.email]);
      const again = { ...share, to: [SCHEDULER.email], bodyMd: body };
      const refused = await pyreOp(request, SCHEDULE_VIEWER.email, 'email', again, chat.id);
      expect(refused.status).toBe(403);
      const unshared = await db
        .from('pyre_agent_conversation_shares')
        .delete()
        .eq('conversation_id', chat.id);
      expect(unshared.error).toBeNull();

      // Its session has ended: the same conversation goes on, with the email in it.
      await eve.setState(chat.id, 'gone');
      const next = await reply(2, thread, 'When was it fixed?', SCHEDULER);
      expect(next).not.toBe(chat.id);
      const opening = (await eve.session(next)).messages[0];
      expect(opening).toContain(`<email-you-sent>\n${body}`);
      expect(opening).toContain('How cold?');
      // Someone with only the email gets a conversation of their own, with that email alone.
      await eve.setState(next, 'gone');
      const theirOwn = await reply(3, thread, 'Any news?', SCHEDULE_VIEWER);
      const alone = (await eve.session(theirOwn)).messages[0];
      expect(alone).toContain(`<email-you-sent>\n${body}`);
      expect(alone).not.toContain('Email a digest');
      expect(await sharedTo(theirOwn)).toEqual([SCHEDULER.email]);
      expect(await sharedTo(chat.id)).toEqual([]);

      const { data: link } = await db
        .from('pyre_agent_session_links')
        .select('conversation_id')
        .eq('session_id', next)
        .single();
      expect(link?.conversation_id).toBe(chat.id);
    } finally {
      await db.from('pyre_agent_inbound_emails').delete().like('resend_email_id', `${tag}-%`);
      await db.from('pyre_agent_email_threads').delete().like('subject', `%${tag}%`);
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
