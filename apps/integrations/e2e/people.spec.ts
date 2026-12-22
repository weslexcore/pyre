// Adding someone to the dashboard: an admin gives them pages, they sign in
// with the emailed link, and they have those pages and no others.

import { DESKTOP_ONLY_TAG, emailLinks, mailpitClient, uniqueEmail } from '@pyre/e2e-utils';
import { SUPABASE } from './env';
import { ADMIN } from './roles';
import { expect, expectSameRowOnceSaved, holdSave, open, openAdminMenu, test } from './test';

const mailpit = mailpitClient(SUPABASE.mailpitUrl);

test('a new person signs in and has the pages they were given', async ({
  page,
  context,
  pageAs,
  db,
}, testInfo) => {
  const email = uniqueEmail(testInfo, 'new-hire');
  const admin = await pageAs(ADMIN);

  try {
    await open(admin, '/admin/users');
    await admin.getByRole('button', { name: 'Add person' }).click();
    await admin.getByLabel('First name').fill('Robin');
    await admin.getByLabel('Last name').fill('Newhire');
    await admin.getByLabel('Login email').fill(email);
    await admin.getByRole('checkbox', { name: 'Water', exact: true }).check();
    const { save } = await holdSave(admin, '/api/admin/users');
    await admin.getByRole('button', { name: 'Add person', exact: true }).click();
    // Once saved, their row opens by itself.
    await expectSameRowOnceSaved(
      admin.getByRole('button', { name: new RegExp(email) }),
      save,
      (row) => expect(row).toHaveAttribute('aria-expanded', 'true')
    );
    await expect
      .poll(async () => (await db.from('staff').select('pages').eq('email', email)).data?.length)
      .toBe(1);

    const since = new Date();
    await open(page, '/admin/water');
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Send sign-in link' }).click();
    // The answer brings the cookie that remembers this page, and the email can beat it.
    await expect(page.getByText(`Sent to ${email}`)).toBeVisible();
    const message = await mailpit.waitForMessage(email, { since });
    const link = emailLinks(message).find((href) => href.includes('/api/auth/callback'));
    await page.goto(link as string);
    await expect(page).toHaveURL(/\/admin\/water$/);

    const menu = await openAdminMenu(page);
    await expect(menu.locator('a[href="/admin/water"]')).toBeVisible();
    await expect(menu.locator('a[href="/admin/users"], a[href="/admin/settings"]')).toHaveCount(0);
    expect((await page.request.get('/api/admin/users')).status()).toBe(403);

    // They choose a password, and can sign in with it from now on.
    const password = `pw-${Math.random().toString(36).slice(2)}-${Date.now()}`;
    const signIn = () => page.request.post('/api/auth/password', { data: { email, password } });
    expect((await signIn()).ok()).toBe(false);
    const chosen = await page.request.post('/api/auth/account/password', { data: { password } });
    expect(chosen.status(), await chosen.text()).toBe(200);
    const signedIn = await signIn();
    expect(signedIn.status(), await signedIn.text()).toBe(200);
    // Its page goes first: an open one keeps asking for their notifications.
    await page.close();
  } finally {
    const { data } = await db.from('staff').select('id').eq('email', email);
    for (const row of data ?? []) {
      // Through the page's own route: it removes their login too.
      expect((await admin.request.delete(`/api/admin/users?id=${row.id}`)).status()).toBe(200);
    }
  }

  // Taken off, and the session they had is no use.
  expect((await context.request.get('/api/admin/water-tests')).status()).not.toBe(200);
});

// The rules are property-tested (src/lib/staff/access-guards.test.ts). This
// is the route knowing that the person changed is the one asking.
test('an admin cannot lock themselves out', { tag: DESKTOP_ONLY_TAG }, async ({ as, db }) => {
  const { data: me } = await db
    .from('staff')
    .select('id, is_admin, pages')
    .eq('email', ADMIN.email)
    .single()
    .throwOnError();
  const admin = await as(ADMIN);
  try {
    for (const change of [{ isAdmin: false }, { pages: ['/admin/water'] }]) {
      const response = await admin.patch('/api/admin/users', { data: { id: me.id, ...change } });
      expect(response.status(), JSON.stringify(change)).toBe(400);
      expect((await response.json()).error).toMatch(/your own/);
    }
  } finally {
    await db
      .from('staff')
      .update({ is_admin: me.is_admin, pages: me.pages })
      .eq('id', me.id)
      .throwOnError();
  }
});

// The form sends a person's grants back whole, so a leftover one must not
// block every later change to them.
test(
  'a grant for a page that is gone is dropped on save',
  { tag: DESKTOP_ONLY_TAG },
  async ({ as, db }, testInfo) => {
    const email = uniqueEmail(testInfo, 'old-grant');
    const { data: person } = await db
      .from('staff')
      .insert({
        first_name: 'Old',
        last_name: 'Grant',
        email,
        active: false,
        pages: ['/admin/schedule', 'schedule:insights'],
      })
      .select('id')
      .single()
      .throwOnError();
    try {
      const response = await (await as(ADMIN)).patch('/api/admin/users', {
        data: { id: person.id, pages: ['/admin/schedule', 'schedule:insights', '/admin/water'] },
      });
      expect(response.status(), await response.text()).toBe(200);
      const { data } = await db
        .from('staff')
        .select('pages')
        .eq('id', person.id)
        .single()
        .throwOnError();
      expect(data.pages).toEqual(['/admin/schedule', '/admin/water']);
    } finally {
      await db.from('staff').delete().eq('id', person.id).throwOnError();
    }
  }
);
