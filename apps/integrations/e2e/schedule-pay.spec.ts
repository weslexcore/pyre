// Overtime and special-day pay: an admin turns on weekly overtime and gives a
// special day from 18:00 to 22:00 a set hourly rate, and the timesheet prices
// a 10:00–21:00 shift that day with both: the special rate only for the
// three hours inside the event, and the higher rate (not both) for the
// overtime hours. Pay rules are admin-only: staff can't change overtime, and a
// schedule manager who isn't an admin can't put pay on a special day.

import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import { addDays, weekStartOf } from '@pyre/schedule-core';
import { ADMIN, MANAGER, STAFF } from './roles';
import { expect, test } from './schedule-helpers';
import { open } from './test';

test.use({ storageState: ADMIN.storageState as string });

test('overtime and special-day pay price the timesheet', { tag: DESKTOP_ONLY_TAG }, async ({
  page,
  db,
  as,
  seedShift,
  staffId,
}) => {
  const admin = await as(ADMIN);
  const before = (await (await admin.get('/api/admin/pay-settings')).json()) as {
    overtime: { enabled: boolean; afterHours: number; mode: string; value: number };
  };
  // 11 hours on one day: 8 regular, 3 past the threshold.
  const shift = await seedShift({ staff: [STAFF], startsAt: '10:00', endsAt: '21:00' });
  let eventId: string | null = null;

  try {
    const staffDenied = await (await as(STAFF)).put('/api/admin/pay-settings', {
      data: { enabled: true, afterHours: 8, mode: 'multiplier', value: 1.5 },
    });
    expect(staffDenied.status()).toBe(403);

    const saved = await admin.put('/api/admin/pay-settings', {
      data: { enabled: true, afterHours: 8, mode: 'multiplier', value: 1.5 },
    });
    expect(saved.status()).toBe(200);

    const specialDay = {
      action: 'create-event',
      date: shift.date,
      kind: 'label',
      title: 'E2E holiday pay',
      startsAt: '18:00',
      endsAt: '22:00',
      pay: { mode: 'rate', value: 25 },
      skipSync: true,
    };
    const managerDenied = await (await as(MANAGER)).post('/api/admin/opening-hours', {
      data: specialDay,
    });
    expect(managerDenied.status()).toBe(403);

    const created = await admin.post('/api/admin/opening-hours', { data: specialDay });
    expect(created.status()).toBe(200);
    const { data: eventRow } = await db
      .from('schedule_events')
      .select('id, pay_mode, pay_value')
      .eq('event_date', shift.date)
      .eq('title', 'E2E holiday pay')
      .single();
    eventId = (eventRow as { id: string }).id;
    expect(eventRow).toMatchObject({ pay_mode: 'rate', pay_value: 25 });

    const { data: staffRow } = await db
      .from('staff')
      .select('pay_rate')
      .eq('id', await staffId(STAFF))
      .single();
    const rate = Number((staffRow as { pay_rate: number }).pay_rate);
    // 10:00–18:00 is 8 regular hours; 18:00–21:00 is inside the event and overtime.
    const eventRate = Math.max(rate, 25);
    const expected = 8 * rate + 3 * Math.max(eventRate, rate * 1.5);
    const note = eventRate > rate ? 'incl. 3h OT, 3h special day' : 'incl. 3h OT';
    const money = `$${Number.isInteger(expected) ? expected.toLocaleString('en-US') : expected.toFixed(2)}`;

    // One Monday week, not grouped by pay period.
    const week = weekStartOf(shift.date);
    await open(page, '/admin/schedule/timesheet');
    await page.getByLabel('To', { exact: true }).fill(addDays(week, 6));
    await page.getByLabel('From', { exact: true }).fill(week);
    await page.getByRole('button', { name: 'Group by pay period' }).click();
    const row = page.getByRole('row').filter({ hasText: week });
    await expect(row).toContainText(note);
    await expect(row).toContainText(money);
  } finally {
    if (eventId) await db.from('schedule_events').delete().eq('id', eventId);
    await admin.put('/api/admin/pay-settings', { data: before.overtime });
  }
});
