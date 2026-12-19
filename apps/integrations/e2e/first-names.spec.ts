// The schedule and shift notes name people by first name, with a last initial
// only for people who share one.

import { supabaseAdmin, uniqueEmail } from '@pyre/e2e-utils';
import { SUPABASE } from './env';
import { ADMIN, STAFF } from './roles';
import { expect, open, test } from './test';

test.use({ storageState: ADMIN.storageState as string });

const [FIRST] = STAFF.displayName.split(' ');

test('shift notes show the author by first name', async ({ page }, testInfo) => {
  const db = supabaseAdmin(SUPABASE);
  const body = `Left by ${uniqueEmail(testInfo, 'first-name').split('@')[0]}`;
  const { data: note, error } = await db
    .from('shift_notes')
    .insert({ note_date: '2026-01-05', body, author_email: STAFF.email })
    .select('id')
    .single();
  expect(error).toBeNull();
  try {
    await open(page, `/admin/shift-notes#note-${note?.id}`);
    const card = page.locator(`#note-${note?.id}`);
    await expect(card).toContainText(body);
    await expect(card).toContainText(FIRST);
    await expect(card).not.toContainText(STAFF.displayName);
  } finally {
    await db.from('shift_notes').delete().eq('id', note?.id);
  }
});

test('the availability page lists people by first name', async ({ page }) => {
  await open(page, '/admin/schedule/availability');
  const main = page.getByRole('main');
  await main.locator('summary', { hasText: 'Shift preferences' }).click();
  await expect(main.getByRole('cell', { name: FIRST, exact: true }).first()).toBeVisible();
  await expect(main.getByText(STAFF.displayName)).toHaveCount(0);
});

test('people who share a first name get a last initial', async ({ page }, testInfo) => {
  const db = supabaseAdmin(SUPABASE);
  // A first name of this run's own, so runs side by side never share it.
  const first = `Kit${uniqueEmail(testInfo, 'kit')
    .split('@')[0]
    .replace(/[^a-z0-9]/gi, '')}`;
  const { data: pair, error } = await db
    .from('staff')
    .insert([
      { first_name: first, last_name: 'Lane', display_name: `${first} Lane` },
      { first_name: first, last_name: 'Moss', display_name: `${first} Moss` },
    ])
    .select('id');
  expect(error).toBeNull();
  try {
    await open(page, '/admin/schedule/availability');
    const main = page.getByRole('main');
    await main.locator('summary', { hasText: 'Shift preferences' }).click();
    for (const name of [`${first} L.`, `${first} M.`, FIRST]) {
      await expect(main.getByRole('cell', { name, exact: true }).first()).toBeVisible();
    }
  } finally {
    await db
      .from('staff')
      .delete()
      .in(
        'id',
        (pair ?? []).map((row) => row.id)
      );
  }
});
