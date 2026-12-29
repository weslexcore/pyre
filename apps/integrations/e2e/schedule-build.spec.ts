// Building the schedule by hand: a manager adds a shift and puts someone on
// it, and that person sees they are on.

import { uniqueTag } from '@pyre/e2e-utils';
import { addDays, todayEastern } from '@pyre/schedule-core';
import { MANAGER, STAFF, STAFF_2 } from './roles';
import { boardUrl, expect, test } from './schedule-helpers';
import { expectSameRowOnceSaved, holdSave, open } from './test';

test.use({ storageState: MANAGER.storageState as string });

test('a manager adds a shift, puts someone on it, and they see it', async ({
  page,
  pageAs,
  days,
  db,
  staffId,
}, testInfo) => {
  const date = addDays(todayEastern(), days.ahead());
  // The prefix `days` clears from this week, should the test stop halfway.
  const label = uniqueTag(testInfo, 'E2E shift');
  const board = `/admin/schedule?view=week&date=${date}`;

  await open(page, board);
  await page.getByRole('button', { name: `Add a shift on ${date}` }).click();
  await page.getByRole('textbox', { name: 'Label' }).fill(label);
  await page.getByRole('textbox', { name: 'Start time' }).fill('10:00');
  await page.getByRole('textbox', { name: 'End time' }).fill('14:00');
  await page.getByRole('button', { name: 'Add shift', exact: true }).click();

  const shift = page.getByRole('button', { name: new RegExp(`^${label}`) });
  await expect(shift).toContainText('0/2');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  // Sessions from noon to one, so the hours the server gives (it adds time to
  // set up and close) differ from the shift's own, shown until it answers.
  await db
    .from('shifts')
    .update({ sessions_start_at: '12:00', sessions_end_at: '13:00' })
    .eq('label', label)
    .throwOnError();
  const { save } = await holdSave(page, '/api/admin/shift-assignments');
  await page.getByRole('button', { name: /^Sam .*h wk/ }).click();
  await expect(shift).toContainText('1/2');
  const remove = page.getByRole('button', { name: 'remove', exact: true });
  const onIt = page.getByRole('listitem').filter({ has: remove });
  await expect(onIt).toContainText('· 4h');
  await expectSameRowOnceSaved(remove, save, () => expect(onIt).not.toContainText('· 4h'));

  // Saved, not only drawn: the board shows an assignment before the server answers.
  await expect
    .poll(async () => {
      const { data } = await db
        .from('shifts')
        .select('shift_date, starts_at, ends_at, shift_assignments(staff_id)')
        .eq('label', label)
        .single()
        .throwOnError();
      return data;
    })
    .toEqual({
      shift_date: date,
      starts_at: '10:00:00',
      ends_at: '14:00:00',
      shift_assignments: [{ staff_id: await staffId(STAFF) }],
    });

  const sams = await pageAs(STAFF);
  await open(sams, board);
  await expect(sams.getByRole('button', { name: new RegExp(`^${label}`) })).toContainText(
    "you're on"
  );
  await expect(sams.getByRole('button', { name: `Add a shift on ${date}` })).toHaveCount(0);
});

test('a manager says a shift does not need a shift lead, and its warning goes', async ({
  page,
  db,
  seedShift,
}) => {
  // Sam can't lead, so the shift starts out flagged.
  const seeded = await seedShift({ staff: [STAFF] });
  await open(page, boardUrl(seeded));
  const shift = page.getByRole('button', { name: new RegExp(`^${seeded.label}`) });
  await expect(shift).toContainText('no shift lead');

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('button', { name: 'Edit shift', exact: true }).click();
  const needsLead = page.getByRole('checkbox', { name: 'Needs a shift lead' });
  await expect(needsLead).toBeChecked();
  await needsLead.uncheck();
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(shift).not.toContainText('no shift lead');
  const { data } = await db
    .from('shifts')
    .select('needs_shift_lead, needs_shift_lead_manual')
    .eq('id', seeded.id)
    .single()
    .throwOnError();
  expect(data).toEqual({ needs_shift_lead: false, needs_shift_lead_manual: true });
});

test('a manager narrows the board to some of the team', async ({ page, days, seedShift }) => {
  const sams = await seedShift({ staff: [STAFF] });
  const caseys = await seedShift({ staff: [STAFF_2], daysAhead: days.ahead(1) });
  const nobodys = await seedShift({ daysAhead: days.ahead(2) });
  await open(page, boardUrl(sams));
  const shift = ({ label }: { label: string }) =>
    page.getByRole('button', { name: new RegExp(`^${label}`) });
  await expect(shift(nobodys)).toBeVisible();

  const filter = page.getByRole('button', { name: 'Filter by person' });
  await expect(filter).toHaveAccessibleDescription('Everyone');
  await filter.click();
  await page.getByRole('checkbox', { name: 'Sam', exact: true }).check();
  await expect(filter).toHaveAccessibleDescription('Sam');
  await expect(shift(sams)).toBeVisible();
  await expect(shift(caseys)).toHaveCount(0);
  await expect(shift(nobodys)).toHaveCount(0);

  await page.getByRole('checkbox', { name: 'Casey', exact: true }).check();
  await expect(filter).toHaveAccessibleDescription(/^(Sam, Casey|Casey, Sam)$/);
  await expect(shift(caseys)).toBeVisible();
  await expect(shift(nobodys)).toHaveCount(0);

  await page.getByRole('button', { name: 'Show everyone' }).click();
  await expect(filter).toHaveAccessibleDescription('Everyone');
  await expect(shift(nobodys)).toBeVisible();
});

test.describe('someone who does not manage the schedule', () => {
  test.use({ storageState: STAFF.storageState as string });

  test('is first in the people filter, and only their own shifts stay picked', async ({
    page,
    days,
    seedShift,
  }) => {
    const sams = await seedShift({ staff: [STAFF] });
    const caseys = await seedShift({ staff: [STAFF_2], daysAhead: days.ahead(1) });
    await open(page, boardUrl(sams));
    await expect(page.locator(`#shift-${caseys.id}`)).toBeVisible();

    const filter = page.getByRole('button', { name: 'Filter by person' });
    await filter.click();
    const me = page.getByRole('checkbox').first();
    await expect(me).toHaveAccessibleName('Sam');
    await me.check();
    await expect(page.locator(`#shift-${sams.id}`)).toBeVisible();
    await expect(page.locator(`#shift-${caseys.id}`)).toHaveCount(0);

    // Kept for the next visit, and on the Calendar tab.
    await open(page, boardUrl(sams));
    await expect(page.locator(`#shift-${sams.id}`)).toBeVisible();
    await expect(page.locator(`#shift-${caseys.id}`)).toHaveCount(0);
    await open(page, '/admin/schedule/calendar');
    await expect(filter).toHaveAccessibleDescription('Sam');
  });
});
