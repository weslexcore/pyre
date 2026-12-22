// A row staff have just added is on the page before it is saved. Saving it
// must not swap it for a new one, or a tap in progress on it is lost. The
// other lists that add rows this way check it in their own specs.

import { DESKTOP_ONLY_TAG, uniqueTag } from '@pyre/e2e-utils';
import { addDays, todayEastern } from '@pyre/schedule-core';
import { ADMIN } from './roles';
import { test } from './schedule-helpers';
import { uniqueSlug } from './sops-helpers';
import { expect, expectSameRowOnceSaved, holdSave, open } from './test';

test.use({ storageState: ADMIN.storageState as string });
test.describe.configure({ mode: 'parallel' });

// The device can't change the outcome.
test.describe('a row just added stays put as it is saved', { tag: DESKTOP_ONLY_TAG }, () => {
  test('time off', async ({ page, db, days, staffId }, testInfo) => {
    const note = uniqueTag(testInfo, 'Lake trip');
    try {
      await open(page, '/admin/schedule/time-off');
      await page.getByLabel('Person', { exact: true }).selectOption(await staffId(ADMIN));
      await page.getByLabel('First day').fill(addDays(todayEastern(), days.ahead()));
      await page.getByLabel('Note', { exact: true }).fill(note);
      // The saved entry looks like the pending one, so its note is changed on the way.
      const { save } = await holdSave(page, '/api/admin/schedule-time-off', ({ entry }) => {
        entry.note = `${note} (saved)`;
      });
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      const row = page.getByRole('listitem').filter({ hasText: note });
      await expectSameRowOnceSaved(row.getByRole('button', { name: 'edit' }), save, () =>
        expect(row).toContainText('(saved)')
      );
    } finally {
      await db.from('time_off').delete().eq('note', note).throwOnError();
    }
  });

  test('a partner', async ({ page, db }, testInfo) => {
    const slug = uniqueSlug(testInfo, 'partner');
    try {
      await open(page, '/admin/partners');
      await page.getByRole('button', { name: 'Add partner' }).click();
      await page.getByLabel('Name', { exact: true }).fill(slug);
      await page.getByLabel('Slug').fill(slug);
      await page.getByLabel('Momence tag').fill(`${slug}-tag`);
      await page.getByLabel('Discount %').fill('10');
      await page.getByRole('button', { name: 'Accepting requests' }).click();
      const { save } = await holdSave(page, '/api/admin/partners');
      await page.getByRole('button', { name: 'Add partner' }).click();
      // The re-read that follows the save is what says the tag is missing.
      await expectSameRowOnceSaved(page.getByText(`/${slug}`, { exact: true }), save, () =>
        expect(page.getByText(`Tag “${slug}-tag” not in Momence`)).toBeVisible()
      );
    } finally {
      await db.from('partners').delete().eq('slug', slug).throwOnError();
    }
  });
});
