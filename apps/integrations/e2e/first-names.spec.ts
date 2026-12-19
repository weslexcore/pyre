// The schedule and shift notes name people by first name alone.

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
