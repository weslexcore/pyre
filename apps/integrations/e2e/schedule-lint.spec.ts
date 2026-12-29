// The schedule lint's page: what an admin sets there is what the next check
// runs with. What each setting does is unit-tested in src/lib/schedule-lint.

import { allowConsole, DESKTOP_ONLY_TAG, uniqueTag } from '@pyre/e2e-utils';
import { ADMIN } from './roles';
import { expect, test } from './schedule-helpers';
import { takeTurn } from './take-turns';

test.use({
  storageState: ADMIN.storageState as string,
  // The save that is refused.
  consoleAllowlist: allowConsole(/status of 400 .*\/api\/admin\/schedule-lint/),
});

// One set of settings for the whole app, so one run at a time.
test(
  'tags, a rule and its severity are set from the page and kept',
  {
    tag: DESKTOP_ONLY_TAG,
  },
  async ({ page, db }, testInfo) => {
    const label = uniqueTag(testInfo, 'E2E lint');
    await takeTurn('schedule lint', async () => {
      try {
        await page.goto('/admin/schedule-lint');

        await page.getByRole('button', { name: 'Edit tags and timing' }).click();
        await page.getByRole('button', { name: 'Add a type' }).click();
        await page.getByLabel('Session type', { exact: true }).last().fill('Aufguss');
        // A tag another type already has is refused, and nothing typed is lost.
        await page.getByLabel('Tags for Aufguss').fill('Aufguss, HIIT');
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(page.getByRole('alert')).toContainText('under both fitness and aufguss');
        await page.getByLabel('Tags for Aufguss').fill('Aufguss, Ritual');
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(page.getByText('aufguss, ritual')).toBeVisible();

        // The new type is there to pick in a rule.
        await page.getByRole('button', { name: 'Expected capacity' }).click();
        await page.getByLabel('Label').fill(label);
        await page.getByLabel('Session type').selectOption('aufguss');
        await page.getByLabel('Report as').selectOption('notice');
        await page.getByRole('button', { name: 'Add rule' }).click();
        await expect(page.getByText(label)).toBeVisible();

        await page.reload();
        await expect(page.getByText('aufguss, ritual')).toBeVisible();
        const { data } = await db
          .from('schedule_lint_rules')
          .select('params, updated_by')
          .eq('label', label)
          .single()
          .throwOnError();
        expect(data).toMatchObject({
          params: { type: 'aufguss', severity: 'notice' },
          updated_by: ADMIN.email,
        });
      } finally {
        await db.from('schedule_lint_rules').delete().eq('label', label);
        await db.from('schedule_lint_rules').delete().eq('id', 'settings');
      }
    });
  }
);
