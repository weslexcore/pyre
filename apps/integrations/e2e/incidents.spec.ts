// Reporting an incident: staff file a serious one through the form, and the
// managers are emailed and can read it. Who else may read it: private-data.spec.ts.

import { uniqueTag } from '@pyre/e2e-utils';
import { ADMIN, EVERY_PAGE } from './roles';
import { expect, open, test } from './test';
import { emailsTo } from './upstream';

test.use({ storageState: EVERY_PAGE.storageState as string });

test('staff file a severe incident, and a manager is emailed and reads it', async ({
  page,
  pageAs,
  db,
}, testInfo) => {
  const description = uniqueTag(testInfo, 'Guest slipped on wet decking');
  const next = page.getByRole('button', { name: 'Next', exact: true });

  await open(page, '/admin/incidents/new');
  // Nothing can be skipped that the report needs.
  await expect(next).toBeDisabled();
  await page.getByRole('button', { name: /^Slip \/ trip \/ fall/ }).click();
  await page.getByRole('button', { name: /^Severe/ }).click();
  await next.click();
  await expect(next).toBeDisabled();
  await page.getByRole('button', { name: 'Deck', exact: true }).click();
  await next.click();
  await next.click();
  await expect(next).toBeDisabled();
  await page.getByPlaceholder(/^Guest came out of the sauna/).fill(description);
  await page.getByPlaceholder(/^Helped them to the bench/).fill('Gave them ice.');
  await next.click();
  await next.click();

  try {
    await page.getByRole('button', { name: 'File report' }).click();
    await expect(page).toHaveURL(/\/admin\/incidents\/[0-9a-f-]{36}/);
    await expect(page.getByText(description)).toBeVisible();
    const id = new URL(page.url()).pathname.split('/').pop();

    const { data } = await db
      .from('incidents')
      .select('category, severity, status, reported_by')
      .eq('id', id)
      .single()
      .throwOnError();
    expect(data).toEqual({
      category: 'slip_fall',
      severity: 'severe',
      status: 'submitted',
      reported_by: EVERY_PAGE.email,
    });

    // It cannot wait for someone to open the dashboard.
    await expect
      .poll(async () => {
        const alerts = await emailsTo(ADMIN.email, 'incident-reported');
        return alerts.filter((email) => email.html.includes(description)).length;
      })
      .toBe(1);

    const admin = await pageAs(ADMIN);
    await open(admin, `/admin/incidents/${id}`);
    await expect(admin.getByText(description)).toBeVisible();
  } finally {
    await db.from('incidents').delete().eq('description', description).throwOnError();
  }
});
