// Building the schedule by hand: a manager adds a shift and puts someone on
// it, and that person sees they are on.

import { uniqueTag } from '@pyre/e2e-utils';
import { addDays, todayEastern } from '@pyre/schedule-core';
import { MANAGER, STAFF } from './roles';
import { expect, test } from './schedule-helpers';
import { open } from './test';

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
  await page.getByRole('button', { name: /^Sam .*h wk/ }).click();
  await expect(shift).toContainText('1/2');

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
