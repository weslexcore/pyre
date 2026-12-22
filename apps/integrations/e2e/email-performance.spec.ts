// The Performance view of Emails (/admin/email): its totals count every send,
// not only the 1000 rows one request to the database returns.

import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import { ADMIN } from './roles';
import { expect, open, test } from './test';

test.describe('email performance', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('counts more than 1000 sends', async ({ page, request, db }) => {
    const template = `e2e-many-${crypto.randomUUID().slice(0, 8)}`;
    const send = { template, email: 'many@e2e.test' };
    await db
      .from('email_sends')
      .insert([
        ...Array.from({ length: 1200 }, () => ({ ...send, status: 'sent' })),
        ...Array.from({ length: 3 }, () => ({ ...send, status: 'failed' })),
      ])
      .throwOnError();
    try {
      const response = await request.get('/api/admin/email-stats?days=7');
      expect(response.status(), await response.text()).toBe(200);
      const stats = (await response.json()) as {
        totals: { sent: number };
        daily: { sent: number }[];
        templates: { template: string; sent: number; failed: number }[];
      };
      expect(stats.templates.find((row) => row.template === template)).toMatchObject({
        sent: 1200,
        failed: 3,
      });
      expect(stats.totals.sent).toBeGreaterThanOrEqual(1200);
      expect(stats.daily.reduce((sum, day) => sum + day.sent, 0)).toBe(stats.totals.sent);

      await open(page, '/admin/email');
      await expect(
        page.getByRole('row', { name: new RegExp(`^${template}.*1200 3`) })
      ).toBeVisible();
    } finally {
      await db.from('email_sends').delete().eq('template', template);
    }
  });
});
