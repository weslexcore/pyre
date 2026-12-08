// The newsletter send job: an approved issue goes out one copy per person on
// its list, through Resend's batch endpoint. Each copy has its own name,
// unsubscribe link and one-click headers; suppressed addresses are skipped;
// and a resumed send never mails anyone twice.

import { DESKTOP_ONLY_TAG, uniqueEmail } from '@pyre/e2e-utils';
import { SECRETS } from './env';
import { expect, test } from './test';
import { type SentEmail, upstreamRequests } from './upstream';

type BatchEmail = SentEmail & { text: string; headers: Record<string, string> };

const content = {
  type: 'blocks',
  subject: 'December at Pyre',
  preview: 'What is on this month',
  background: 'clouds',
  blocks: [
    { type: 'heading', text: 'Hi {{firstName|there}}' },
    { type: 'paragraph', text: 'New evening sessions, [see them](https://pyresauna.com/events).' },
  ],
};

/** Copies of one issue the Resend mock got for `email` (refused attempts included). */
async function batchedTo(email: string, campaign: string): Promise<BatchEmail[]> {
  return (await upstreamRequests('POST', '/resend/emails/batch'))
    .flatMap((r) => r.body as BatchEmail[])
    .filter(
      (e) =>
        [e.to].flat().includes(email) &&
        e.tags?.some((t) => t.name === 'campaign' && t.value === campaign)
    );
}

test.describe.configure({ mode: 'serial' });
test.describe('newsletter send', { tag: DESKTOP_ONLY_TAG }, () => {
  test('sends each person their own copy, skips the suppressed, and never twice', async ({
    request,
    db,
  }, testInfo) => {
    const named = uniqueEmail(testInfo, 'named');
    const nameless = uniqueEmail(testInfo, 'nameless');
    const optedOut = uniqueEmail(testInfo, 'opted-out');
    const volunteerOnly = uniqueEmail(testInfo, 'other-list');
    await db
      .from('newsletter_subscribers')
      .insert([
        { email: named, first_name: 'Ana', lists: ['newsletter'], source: 'e2e' },
        { email: nameless, lists: ['newsletter'], source: 'e2e' },
        { email: optedOut, lists: ['newsletter'], source: 'e2e' },
        { email: volunteerOnly, lists: ['volunteer'], source: 'e2e' },
      ])
      .throwOnError();
    await db
      .from('email_suppressions')
      .insert({ email: optedOut, reason: 'unsubscribe', source: 'e2e' })
      .throwOnError();

    const campaign = `newsletter-e2e-${Date.now()}`;
    const { data: issue } = await db
      .from('newsletters')
      .insert({ campaign, content, status: 'sending', created_by: 'e2e' })
      .select('id')
      .single()
      .throwOnError();
    const id = (issue as { id: string }).id;

    const tick = () =>
      request.get('/api/cron/tick?job=newsletter-send', {
        headers: { authorization: `Bearer ${SECRETS.cron}` },
        timeout: 60_000,
      });
    const response = await tick();
    expect(response.status(), await response.text()).toBe(200);
    const { jobs } = (await response.json()) as {
      jobs: Record<string, { issues: { id: string; finished: boolean }[] }>;
    };
    expect(jobs['newsletter-send'].issues).toContainEqual(
      expect.objectContaining({ id, finished: true })
    );

    // One personal copy each.
    const [toNamed] = await batchedTo(named, campaign);
    expect(toNamed.subject).toBe('December at Pyre');
    expect(toNamed.html).toContain('Hi Ana');
    expect(toNamed.html).toContain('utm_campaign=' + campaign);
    expect(toNamed.html).not.toContain('{{{');
    expect(toNamed.text).toContain('/api/unsubscribe?token=');
    expect(toNamed.headers['List-Unsubscribe']).toMatch(
      /^<https?:\/\/.+\/api\/unsubscribe\?token=/
    );
    expect(toNamed.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(toNamed.tags).toEqual(
      expect.arrayContaining([
        { name: 'template', value: 'newsletter' },
        { name: 'campaign', value: campaign },
      ])
    );
    const [toNameless] = await batchedTo(nameless, campaign);
    expect(toNameless.html).toContain('Hi there');
    // Each link unsubscribes only its own recipient.
    expect(toNameless.headers['List-Unsubscribe']).not.toBe(toNamed.headers['List-Unsubscribe']);

    expect(await batchedTo(optedOut, campaign)).toEqual([]);
    expect(await batchedTo(volunteerOnly, campaign)).toEqual([]);

    // Logged with the Resend id the webhook attributes clicks by.
    const { data: sends } = await db
      .from('email_sends')
      .select('email, template, kind, campaign, status, resend_id')
      .in('email', [named, nameless, optedOut]);
    expect(sends).toHaveLength(2);
    for (const send of sends ?? []) {
      expect(send).toMatchObject({
        template: 'newsletter',
        kind: 'marketing',
        campaign,
        status: 'sent',
        resend_id: expect.stringMatching(/^e2e-email-/),
      });
    }

    const { data: done } = await db
      .from('newsletters')
      .select('status, sent_count, suppressed_count, finished_at')
      .eq('id', id)
      .single();
    expect(done).toMatchObject({ status: 'sent', finished_at: expect.any(String) });
    expect(done?.sent_count).toBeGreaterThanOrEqual(2);
    expect(done?.suppressed_count).toBeGreaterThanOrEqual(1);

    // Sent again from the top (a crash before the cursor was saved): nobody
    // gets a second copy.
    await db
      .from('newsletters')
      .update({ status: 'sending', cursor_email: null })
      .eq('id', id)
      .throwOnError();
    expect((await tick()).status()).toBe(200);
    expect(await batchedTo(named, campaign)).toHaveLength(1);
    expect(await batchedTo(nameless, campaign)).toHaveLength(1);
  });

  test('a big list goes out in parallel batches, and one Resend fails is retried without repeats', async ({
    request,
    db,
  }, testInfo) => {
    // More than one round of parallel batches, with one address whose batch
    // Resend fails the first time (the mock's batch-fail-once).
    const local = uniqueEmail(testInfo, 'bulk').split('@')[0];
    const emails = Array.from(
      { length: 450 },
      (_, i) => `${local}-${String(i).padStart(3, '0')}@e2e.test`
    );
    const marker = `${local}-250-batch-fail-once@e2e.test`;
    emails.push(marker);
    await db
      .from('newsletter_subscribers')
      .insert(emails.map((email) => ({ email, lists: ['newsletter'], source: 'e2e' })))
      .throwOnError();

    const campaign = `newsletter-e2e-bulk-${Date.now()}`;
    const { data: issue } = await db
      .from('newsletters')
      .insert({ campaign, content, status: 'sending', created_by: 'e2e' })
      .select('id')
      .single()
      .throwOnError();
    const id = (issue as { id: string }).id;

    type Run = {
      issues: { id: string; finished: boolean; error?: string }[];
      continued: { queued: boolean; reason?: string };
    };
    const tick = async (): Promise<Run> => {
      const response = await request.get('/api/cron/tick?job=newsletter-send', {
        headers: { authorization: `Bearer ${SECRETS.cron}` },
        timeout: 60_000,
      });
      expect(response.status(), await response.text()).toBe(200);
      return ((await response.json()) as { jobs: Record<string, Run> }).jobs['newsletter-send'];
    };

    // The failed batch stops the run, after the rest of its round went out.
    const first = await tick();
    expect(first.issues).toContainEqual(
      expect.objectContaining({ id, finished: false, error: expect.stringMatching(/E2E outage/) })
    );
    // It made progress, so it would chain straight on; E2E has no QStash.
    expect(first.continued).toEqual({ queued: false, reason: 'no-qstash' });

    // The next run retries from the failed batch and finishes.
    const second = await tick();
    expect(second.issues).toContainEqual(expect.objectContaining({ id, finished: true }));

    // Everyone has exactly one copy: count every batch request but the one
    // that failed.
    const batches = (await upstreamRequests('POST', '/resend/emails/batch')).map(
      (r) => r.body as BatchEmail[]
    );
    const failed = batches.findIndex((b) => b.some((e) => [e.to].flat().includes(marker)));
    const delivered = new Map<string, number>();
    batches.forEach((batch, i) => {
      if (i === failed) return;
      for (const e of batch) {
        if (!e.tags?.some((t) => t.name === 'campaign' && t.value === campaign)) continue;
        for (const to of [e.to].flat()) delivered.set(to, (delivered.get(to) ?? 0) + 1);
      }
    });
    for (const email of emails) expect(delivered.get(email), email).toBe(1);

    // And the counts match the send log: nobody counted twice across the retry.
    const { count: logged } = await db
      .from('email_sends')
      .select('id', { count: 'exact', head: true })
      .like('send_key', `newsletter:${id}:%`)
      .eq('status', 'sent');
    const { data: done } = await db
      .from('newsletters')
      .select('status, sent_count')
      .eq('id', id)
      .single();
    expect(done).toMatchObject({ status: 'sent', sent_count: logged });
  });

  test('a batch whose answer was lost goes out again as the same batch, whoever joined or left since', async ({
    request,
    db,
    upstream,
  }, testInfo) => {
    // On the volunteer list, which is small enough to be one batch.
    const stays = uniqueEmail(testInfo, 'lost-a-stays');
    const leaves = uniqueEmail(testInfo, 'lost-z-leaves');
    await db
      .from('newsletter_subscribers')
      .insert([stays, leaves].map((email) => ({ email, lists: ['volunteer'], source: 'e2e' })))
      .throwOnError();
    const campaign = `newsletter-e2e-lost-${Date.now()}`;
    const { data: issue } = await db
      .from('newsletters')
      .insert({ campaign, list: 'volunteer', content, status: 'sending', created_by: 'e2e' })
      .select('id')
      .single()
      .throwOnError();
    const id = (issue as { id: string }).id;

    type Run = { issues: { id: string; finished: boolean; error?: string }[] };
    const tick = async (): Promise<Run> => {
      const response = await request.get('/api/cron/tick?job=newsletter-send', {
        headers: { authorization: `Bearer ${SECRETS.cron}` },
        timeout: 60_000,
      });
      expect(response.status(), await response.text()).toBe(200);
      return ((await response.json()) as { jobs: Record<string, Run> }).jobs['newsletter-send'];
    };
    const claims = async () => {
      const { data } = await db
        .from('email_sends')
        .select('email, status, batch_key, resend_id')
        .like('send_key', `newsletter:${id}:%`)
        .in('email', [stays, leaves])
        .order('email')
        .throwOnError();
      return data ?? [];
    };

    // Resend takes the batch, but its answer never arrives: to the app, a 500.
    await upstream.fail({
      method: 'POST',
      path: '/resend/emails/batch',
      bodyIncludes: stays,
      status: 500,
      json: { name: 'application_error', message: 'E2E lost answer' },
      times: 1,
    });
    const first = await tick();
    expect(first.issues).toContainEqual(
      expect.objectContaining({ id, finished: false, error: expect.stringMatching(/lost answer/) })
    );
    // Neither sent nor free to be claimed again: waiting on Resend.
    const waiting = await claims();
    expect(waiting).toMatchObject([
      { email: stays, status: 'pending', resend_id: null },
      { email: leaves, status: 'pending', resend_id: null },
    ]);
    expect(waiting[0].batch_key).toBeTruthy();
    expect(waiting[1].batch_key).toBe(waiting[0].batch_key);

    // Before the retry the list changes: one of them unsubscribes, and
    // someone new joins beside them.
    const joins = uniqueEmail(testInfo, 'lost-m-joins');
    await db
      .from('email_suppressions')
      .insert({ email: leaves, reason: 'unsubscribe', source: 'e2e' })
      .throwOnError();
    await db
      .from('newsletter_subscribers')
      .insert({ email: joins, lists: ['volunteer'], source: 'e2e' })
      .throwOnError();

    const second = await tick();
    expect(second.issues).toContainEqual(expect.objectContaining({ id, finished: true }));

    // The retry is the first call over again: same key, same emails. Resend
    // answers a repeat like that from memory instead of sending it twice.
    const calls = (await upstreamRequests('POST', '/resend/emails/batch')).filter((r) =>
      (r.body as BatchEmail[]).some(
        (e) =>
          [e.to].flat().includes(stays) &&
          e.tags?.some((t) => t.name === 'campaign' && t.value === campaign)
      )
    );
    expect(calls).toHaveLength(2);
    expect(calls[0].idempotencyKey).toBe(waiting[0].batch_key);
    expect(calls[1].idempotencyKey).toBe(calls[0].idempotencyKey);
    expect(calls[1].body).toEqual(calls[0].body);
    expect(await batchedTo(leaves, campaign)).toHaveLength(2);

    // The newcomer gets their copy in a batch of its own making.
    const toNewcomer = (await upstreamRequests('POST', '/resend/emails/batch')).filter((r) =>
      (r.body as BatchEmail[]).some(
        (e) =>
          [e.to].flat().includes(joins) &&
          e.tags?.some((t) => t.name === 'campaign' && t.value === campaign)
      )
    );
    expect(toNewcomer).toHaveLength(1);
    expect(toNewcomer[0].idempotencyKey).not.toBe(calls[0].idempotencyKey);

    // Settled, and counted once.
    expect(await claims()).toMatchObject([
      { email: stays, status: 'sent', resend_id: expect.stringMatching(/^e2e-email-/) },
      { email: leaves, status: 'sent', resend_id: expect.stringMatching(/^e2e-email-/) },
    ]);
    const { count: logged } = await db
      .from('email_sends')
      .select('id', { count: 'exact', head: true })
      .like('send_key', `newsletter:${id}:%`)
      .eq('status', 'sent');
    const { data: done } = await db
      .from('newsletters')
      .select('status, sent_count')
      .eq('id', id)
      .single();
    expect(done).toMatchObject({ status: 'sent', sent_count: logged });
  });

  test('a claim left by a run that died is sent, not passed over', async ({
    request,
    db,
  }, testInfo) => {
    const email = uniqueEmail(testInfo, 'abandoned');
    await db
      .from('newsletter_subscribers')
      .insert({ email, first_name: 'Abe', lists: ['volunteer'], source: 'e2e' })
      .throwOnError();
    const campaign = `newsletter-e2e-abandoned-${Date.now()}`;
    const { data: issue } = await db
      .from('newsletters')
      .insert({ campaign, list: 'volunteer', content, status: 'sending', created_by: 'e2e' })
      .select('id')
      .single()
      .throwOnError();
    const id = (issue as { id: string }).id;
    // What a run leaves when it dies between claiming a copy and Resend's answer.
    const batchKey = `newsletter-${id}-${crypto.randomUUID()}`;
    await db
      .from('email_sends')
      .insert({
        email,
        template: 'newsletter',
        kind: 'marketing',
        campaign,
        send_key: `newsletter:${id}:${email}`,
        subject: content.subject,
        status: 'pending',
        batch_key: batchKey,
      })
      .throwOnError();

    const response = await request.get('/api/cron/tick?job=newsletter-send', {
      headers: { authorization: `Bearer ${SECRETS.cron}` },
      timeout: 60_000,
    });
    expect(response.status(), await response.text()).toBe(200);

    const sent = (await upstreamRequests('POST', '/resend/emails/batch')).filter(
      (r) => r.idempotencyKey === batchKey
    );
    expect(sent).toHaveLength(1);
    expect((sent[0].body as BatchEmail[]).map((e) => e.to)).toEqual([email]);
    expect((sent[0].body as BatchEmail[])[0].html).toContain('Hi Abe');
    expect(await batchedTo(email, campaign)).toHaveLength(1);
    const { data: claim } = await db
      .from('email_sends')
      .select('status, resend_id')
      .eq('send_key', `newsletter:${id}:${email}`)
      .single();
    expect(claim).toMatchObject({
      status: 'sent',
      resend_id: expect.stringMatching(/^e2e-email-/),
    });
    const { data: done } = await db
      .from('newsletters')
      .select('status, sent_count')
      .eq('id', id)
      .single();
    expect(done?.status).toBe('sent');
    expect(done?.sent_count).toBeGreaterThanOrEqual(1);
  });

  test('a draft or a scheduled issue is not sent yet', async ({ request, db }, testInfo) => {
    const email = uniqueEmail(testInfo, 'not-yet');
    await db.from('newsletter_subscribers').insert({ email, source: 'e2e' }).throwOnError();
    const later = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const { data: inserted } = await db
      .from('newsletters')
      .insert([
        { campaign: 'newsletter-e2e-draft', content, status: 'draft', send_after: null },
        { campaign: 'newsletter-e2e-later', content, status: 'sending', send_after: later },
      ])
      .select('id')
      .throwOnError();
    const ids = (inserted ?? []).map((row) => row.id as string);
    try {
      const response = await request.get('/api/cron/tick?job=newsletter-send', {
        headers: { authorization: `Bearer ${SECRETS.cron}` },
        timeout: 60_000,
      });
      expect(response.status()).toBe(200);
      // The job ran (a skipped job would send nothing either) and passed both by.
      const { jobs } = (await response.json()) as {
        jobs: Record<string, { skipped?: string; issues: { id: string }[] }>;
      };
      expect(jobs['newsletter-send'].skipped).toBeUndefined();
      expect(jobs['newsletter-send'].issues.map((issue) => issue.id)).not.toContain(ids[0]);
      expect(jobs['newsletter-send'].issues.map((issue) => issue.id)).not.toContain(ids[1]);
      expect(await batchedTo(email, 'newsletter-e2e-draft')).toEqual([]);
      expect(await batchedTo(email, 'newsletter-e2e-later')).toEqual([]);
    } finally {
      // The scheduled one falls due tomorrow; on a reused local stack it would
      // then mail every subscriber and crowd later runs' issues out of the job.
      await db.from('newsletters').delete().in('id', ids);
    }
  });
});
