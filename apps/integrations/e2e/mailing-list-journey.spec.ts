// A journey that starts when someone joins the mailing list. A website
// sign-up (relayed by the landing page to /api/mailing-list/subscribe) with an
// address new to the list enrolls it, by email (the Momence mock has no
// customer at these addresses), and the journey's first step goes out once.
// A repeat sign-up starts nothing, and a suppressed address gets nothing.
//
// The journey email is not live under test (EMAIL_LIVE_TEMPLATES is blank)
// and new journeys start in test mode, so every address here is whitelisted
// first; what stops the suppressed one is the suppression list.

import type { APIRequestContext } from '@playwright/test';
import { DESKTOP_ONLY_TAG, uniqueEmail, uniqueTag } from '@pyre/e2e-utils';
import { SECRETS } from './env';
import { ADMIN } from './roles';
import { expect, open, test } from './test';
import { emailsTo } from './upstream';

const subscribe = (request: APIRequestContext, email: string, source = 'website_form') =>
  request.post('/api/mailing-list/subscribe', {
    headers: { Authorization: `Bearer ${SECRETS.mailingList}` },
    data: { email, list: 'newsletter', source },
  });

test.describe.configure({ mode: 'serial' });
test.describe('a mailing-list journey', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('sends a new sign-up its first email once, and nothing to a repeat or suppressed address', async ({
    page,
    request,
    db,
  }, testInfo) => {
    const subject = uniqueTag(testInfo, 'Welcome to Pyre');
    const id = `e2e-welcome-${Date.now().toString(36)}`;
    const fresh = uniqueEmail(testInfo, 'fresh');
    const optedOut = uniqueEmail(testInfo, 'opted-out');
    const admin = page.request;
    const gate = (action: string, email: string) =>
      admin.post('/api/admin/email-gate', { data: { action, email } });

    const created = await admin.post('/api/admin/journeys', {
      data: {
        id,
        name: subject,
        definition: {
          trigger: { type: 'mailing-list-joined', list: 'newsletter', sources: [] },
          steps: [
            {
              key: 'welcome',
              name: 'Welcome',
              timing: { anchor: 'trigger', offsetHours: 0 },
              sendImmediately: true,
              content: {
                type: 'blocks',
                subject,
                blocks: [{ type: 'heading', text: 'Hi {{firstName|there}}' }],
              },
            },
          ],
        },
      },
    });
    expect(created.status(), await created.text()).toBe(201);

    try {
      for (const email of [fresh, optedOut]) {
        expect((await gate('add-whitelist', email)).status()).toBe(200);
      }
      const enabled = await admin.patch(`/api/admin/journeys/${id}`, { data: { enabled: true } });
      expect(enabled.status(), await enabled.text()).toBe(200);

      // The editor shows the trigger it was built with.
      await open(page, `/admin/journeys/${id}`);
      await expect(page.getByText('Joins the mailing list on the website')).toBeVisible();
      await page.getByRole('button', { name: 'Settings' }).click();
      await expect(page.getByRole('radio', { name: /Joins the mailing list/ })).toBeChecked();

      // A new address: enrolled by email, first email sent once.
      expect((await subscribe(request, fresh)).status()).toBe(200);
      const sentTo = async (email: string) =>
        (await emailsTo(email, 'journey')).filter((e) => e.subject === subject);
      await expect.poll(async () => (await sentTo(fresh)).length, { timeout: 15_000 }).toBe(1);
      // The enrollment is marked done just after its last email goes out.
      await expect
        .poll(
          async () =>
            (
              await db
                .from('journey_enrollments')
                .select('member_id, email, status')
                .eq('journey_id', id)
                // Only this test's people: while the journey is on, a
                // sign-up made by another spec starts it too.
                .in('email', [fresh, optedOut])
                .throwOnError()
            ).data
        )
        .toEqual([{ member_id: null, email: fresh, status: 'completed' }]);

      // The same address again, from another form: already on the list, so
      // nothing starts.
      expect((await subscribe(request, fresh, 'promo_popup')).status()).toBe(200);

      // A suppressed address: turned away before anything is sent.
      await db
        .from('email_suppressions')
        .insert({ email: optedOut, reason: 'unsubscribe', source: 'e2e' })
        .throwOnError();
      expect((await subscribe(request, optedOut)).status()).toBe(200);
      await expect
        .poll(
          async () => {
            const { data } = await db
              .from('journey_step_events')
              .select('detail')
              .eq('journey_id', id)
              .eq('kind', 'not-enrolled')
              .eq('email', optedOut);
            return data?.map((r) => r.detail);
          },
          { timeout: 15_000 }
        )
        .toEqual(['suppressed']);

      // By now the repeat sign-up (sent before the suppressed one) has had
      // its chance to send too.
      expect(await sentTo(fresh)).toHaveLength(1);
      expect(await sentTo(optedOut)).toHaveLength(0);
      // ...and was never dispatched: the database reports a repeat as adding
      // no lists, which is what stops the dispatch.
      const { data: addedAgain } = await db
        .rpc('newsletter_subscribe', {
          p_email: fresh,
          p_lists: ['newsletter'],
          p_source: 'website_form',
          p_first_name: null,
          p_last_name: null,
        })
        .throwOnError();
      expect(addedAgain).toEqual([]);
      // A repeat dispatched anyway runs in the background and would be turned
      // away as already-enrolled, possibly after the suppressed row above. So
      // the row has to stay absent for a while, not just be absent once.
      const refusedFresh = async () => {
        const { data } = await db
          .from('journey_step_events')
          .select('detail')
          .eq('journey_id', id)
          .eq('kind', 'not-enrolled')
          .eq('email', fresh)
          .throwOnError();
        return data;
      };
      for (const deadline = Date.now() + 3_000; Date.now() < deadline; ) {
        expect(await refusedFresh()).toEqual([]);
        await page.waitForTimeout(250);
      }
      const { data: sends } = await db
        .from('email_sends')
        .select('email, send_key')
        .eq('journey_id', id)
        .in('email', [fresh, optedOut])
        .throwOnError();
      expect(sends).toEqual([{ email: fresh, send_key: `journey:${id}:email:${fresh}:welcome` }]);
    } finally {
      for (const email of [fresh, optedOut]) await gate('remove-whitelist', email);
      await db.from('journey_step_events').delete().eq('journey_id', id);
      await db.from('journey_enrollments').delete().eq('journey_id', id);
      await db.from('journey_revisions').delete().eq('journey_id', id);
      await db.from('journeys').delete().eq('id', id);
    }
  });
});
