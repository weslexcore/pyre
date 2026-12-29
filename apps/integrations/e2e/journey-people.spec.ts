// The People tab of a journey (/admin/journeys/<id>): someone is added by hand,
// their next email is sent without waiting for its day, and they are taken out
// again. The journey stays off, so no sign-up or hourly run in another spec
// touches it, and in test mode, so it only takes the whitelisted address.

import { DESKTOP_ONLY_TAG, uniqueEmail, uniqueTag } from '@pyre/e2e-utils';
import { ADMIN } from './roles';
import { expect, open, test } from './test';
import { emailsTo } from './upstream';

test.describe('the people in a journey', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('someone is added by hand, sent their next email, and taken out', async ({
    page,
    db,
  }, testInfo) => {
    const id = `e2e-people-${crypto.randomUUID().slice(0, 8)}`;
    const subject = uniqueTag(testInfo, 'Welcome');
    const guest = uniqueEmail(testInfo, 'by-hand');
    const outsider = uniqueEmail(testInfo, 'outsider');
    const admin = page.request;
    const step = (key: string, name: string, days: number) => ({
      key,
      name,
      timing: { anchor: 'trigger', offsetHours: days * 24 },
      content: { type: 'blocks', subject, blocks: [{ type: 'heading', text: name }] },
    });
    const enrollment = async () =>
      (
        await db
          .from('journey_enrollments')
          .select('email, status, current_step_key, exit_reason')
          .eq('journey_id', id)
          .throwOnError()
      ).data;

    const created = await admin.post('/api/admin/journeys', {
      data: {
        id,
        name: subject,
        definition: {
          trigger: { type: 'mailing-list-joined', list: 'newsletter', sources: [] },
          steps: [step('welcome', 'Welcome', 2), step('check-in', 'Check in', 5)],
        },
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    try {
      const listed = await admin.post('/api/admin/email-gate', {
        data: { action: 'add-whitelist', email: guest },
      });
      expect(listed.status(), await listed.text()).toBe(200);

      // In test mode, nobody else gets in.
      const refused = await admin.post(`/api/admin/journeys/${id}/enrollments`, {
        data: { action: 'enroll', email: outsider },
      });
      expect(refused.status()).toBe(409);
      expect(await enrollment()).toEqual([]);

      await open(page, `/admin/journeys/${id}`);
      await page.getByRole('button', { name: /^People/ }).click();
      await page.getByLabel('Or an address that is not a customer').fill(guest);
      await page.getByRole('button', { name: 'Add address' }).click();
      await expect(page.getByText(`Added ${guest}.`)).toBeVisible();
      const row = page.getByRole('listitem').filter({ hasText: guest });
      await expect(row).toContainText('Next: Welcome');

      // Two days early.
      await row.getByRole('button', { name: guest }).click();
      await row.getByRole('button', { name: 'Run next step now' }).click();
      await expect(row.getByText('Sent "Welcome".')).toBeVisible();
      await expect(row).toContainText('Next: Check in');
      expect((await emailsTo(guest, 'journey')).map((email) => email.subject)).toEqual([subject]);

      await row.getByRole('button', { name: 'Remove' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
      // Gone from who is in it now, and under who left.
      await expect(row).toHaveCount(0);
      await page.getByRole('button', { name: /^exited/ }).click();
      await expect(row).toContainText(`removed by ${ADMIN.email}`);
      expect(await enrollment()).toEqual([
        {
          email: guest,
          status: 'exited',
          current_step_key: 'check-in',
          exit_reason: `removed-by:${ADMIN.email}`,
        },
      ]);
    } finally {
      await admin.post('/api/admin/email-gate', {
        data: { action: 'remove-whitelist', email: guest },
      });
      await db.from('journey_step_events').delete().eq('journey_id', id);
      await db.from('journey_enrollments').delete().eq('journey_id', id);
      await db.from('journey_revisions').delete().eq('journey_id', id);
      await db.from('journeys').delete().eq('id', id);
    }
  });
});
