// Timesheet: hours are grouped by pay period by default, and whoever runs
// payroll ticks a period off as paid. The tick survives a reload; staff
// without the timesheet grant can't set it. Both ticks land in the schedule
// change log under whoever made them.

import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import { addDays, payPeriodStartOf } from '@pyre/schedule-core';
import { ADMIN, STAFF } from './roles';
import { expect, test } from './schedule-helpers';
import { open } from './test';

test.use({ storageState: ADMIN.storageState as string });

test('a pay period can be marked paid', { tag: DESKTOP_ONLY_TAG }, async ({
  page,
  db,
  as,
  seedShift,
}) => {
  const shift = await seedShift({ staff: [STAFF] });
  const periodStart = payPeriodStartOf(shift.date);
  const periodEnd = addDays(periodStart, 13);

  try {
    const denied = await (await as(STAFF)).put('/api/admin/pay-periods', {
      data: { periodStart, paid: true },
    });
    expect(denied.status()).toBe(403);

    await open(page, '/admin/schedule/timesheet');
    // Grouped by default.
    await expect(page.getByRole('button', { name: 'Group by pay period' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    // End first, so the range never runs backwards on the way.
    await page.getByLabel('To', { exact: true }).fill(periodEnd);
    await page.getByLabel('From', { exact: true }).fill(periodStart);

    const paid = page.getByRole('checkbox', {
      name: `Pay period ${periodStart} – ${periodEnd} paid`,
    });
    await expect(paid).not.toBeChecked();
    await paid.check();
    await expect(paid).toBeChecked();
    await expect(paid).toBeEnabled();

    const { data, error } = await db
      .from('pay_periods_paid')
      .select('paid_by')
      .eq('period_start', periodStart)
      .single();
    expect(error).toBeNull();
    expect(data?.paid_by).toBe(ADMIN.email);

    await open(page, '/admin/schedule/timesheet');
    await page.getByLabel('To', { exact: true }).fill(periodEnd);
    await page.getByLabel('From', { exact: true }).fill(periodStart);
    await expect(paid).toBeChecked();

    await paid.uncheck();
    await expect(paid).not.toBeChecked();
    await expect(paid).toBeEnabled();
    const { count } = await db
      .from('pay_periods_paid')
      .select('period_start', { count: 'exact', head: true })
      .eq('period_start', periodStart);
    expect(count).toBe(0);

    const { data: log, error: logError } = await db
      .from('schedule_changes')
      .select('actor_email, summary')
      .eq('entity_type', 'pay_period')
      .like('summary', `Pay period ${periodStart} %`)
      .order('created_at');
    expect(logError).toBeNull();
    expect(log).toEqual([
      {
        actor_email: ADMIN.email,
        summary: `Pay period ${periodStart} – ${periodEnd} marked paid`,
      },
      {
        actor_email: ADMIN.email,
        summary: `Pay period ${periodStart} – ${periodEnd} marked unpaid`,
      },
    ]);
  } finally {
    await db.from('pay_periods_paid').delete().eq('period_start', periodStart);
    await db
      .from('schedule_changes')
      .delete()
      .eq('entity_type', 'pay_period')
      .like('summary', `Pay period ${periodStart} %`);
  }
});
