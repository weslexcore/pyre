// /admin/account: someone changes their own name, then their own login email
// with a code sent to the new address, and keeps what was theirs.

import { mailpitClient, uniqueEmail } from '@pyre/e2e-utils';
import { SUPABASE } from './env';
import { PASSWORD } from './roles';
import { expect, open, test } from './test';

const mailpit = mailpitClient(SUPABASE.mailpitUrl);

test('changing your own name and email', async ({ page, db, person }, testInfo) => {
  const next = uniqueEmail(testInfo, 'moved');
  // Something recorded under the old email, last touched a while ago.
  const { data: note, error: noteError } = await db
    .from('shift_notes')
    .insert({ note_date: '2026-01-05', body: 'Left by me', author_email: person.email })
    .select('id, updated_at')
    .single();
  expect(noteError).toBeNull();

  try {
    const signIn = await page.request.post('/api/auth/password', {
      data: { email: person.email, password: PASSWORD },
    });
    expect(signIn.status()).toBe(200);
    await open(page, '/admin/account');

    await page.getByLabel('First name').fill('Mary Ann');
    await page.getByLabel('Last name').fill('Lee');
    await page.getByRole('button', { name: 'Save name' }).click();
    await expect(page.getByText('Name saved.')).toBeVisible();
    const { data: renamed } = await db
      .from('staff')
      .select('first_name, last_name, display_name')
      .eq('id', person.id)
      .single();
    expect(renamed).toEqual({
      first_name: 'Mary Ann',
      last_name: 'Lee',
      display_name: 'Mary Ann Lee',
    });

    const since = new Date();
    await page.getByRole('button', { name: 'Change email' }).click();
    await page.getByLabel('New email').fill(next);
    await page.getByRole('button', { name: 'Send code' }).click();
    const email = await mailpit.waitForMessage(next, { since });
    const code = email.Text.match(/\b(\d{6})\b/)?.[1] as string;
    expect(code, 'six-digit code in the email').toBeTruthy();

    // Nothing has moved yet.
    const { data: pending } = await db.from('staff').select('email').eq('id', person.id).single();
    expect(pending?.email).toBe(person.email);

    await page.getByLabel('Six-digit code').fill(code);
    await page.getByRole('button', { name: 'Confirm email' }).click();
    await expect(page.getByRole('button', { name: 'Change email' })).toBeVisible();
    await expect(page.getByRole('main').getByText(next).first()).toBeVisible();

    const { data: moved } = await db.from('staff').select('email').eq('id', person.id).single();
    expect(moved?.email).toBe(next);
    const { data: kept } = await db
      .from('shift_notes')
      .select('author_email, updated_at')
      .eq('id', note?.id)
      .single();
    expect(kept).toEqual({ author_email: next, updated_at: note?.updated_at });

    // The new address signs in; the old one no longer does.
    const again = await page.request.post('/api/auth/password', {
      data: { email: next, password: PASSWORD },
    });
    expect(again.status()).toBe(200);
    const old = await page.request.post('/api/auth/password', {
      data: { email: person.email, password: PASSWORD },
    });
    expect(old.status()).toBe(400);
  } finally {
    await db.from('shift_notes').delete().eq('id', note?.id);
  }
});
