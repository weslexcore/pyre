// Lost and found: an item logged on the page is saved and opens on its own
// page, and an owner can be named on that page later.

import { uniqueEmail, uniqueTag } from '@pyre/e2e-utils';
import { momence } from './momence';
import { ADMIN } from './roles';
import { expect, expectNoSidewaysScroll, open, test } from './test';
import { emailsTo, type SentEmail, upstreamRequests } from './upstream';

test.use({ storageState: ADMIN.storageState as string });

test('logging an item saves it and lists it', async ({ page, db, isMobile }, testInfo) => {
  // Long on purpose: the list truncates titles rather than widening the card.
  const title = uniqueTag(testInfo, 'insulated stainless steel water bottle with a carabiner');
  await open(page, '/admin/lost-found/new');

  await page.getByLabel('Item').fill(title);
  await page.getByRole('button', { name: 'Log the item' }).click();
  // The item's own page (by id). Not just any /lost-found/x: the form at
  // /lost-found/new also shows the title, in its email preview.
  await expect(page).toHaveURL(/\/admin\/lost-found\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: title })).toBeVisible();

  const { data, error } = await db
    .from('lost_found_items')
    .select('status, logged_by')
    .eq('title', title)
    .single();
  expect(error).toBeNull();
  expect(data?.logged_by).toBe(ADMIN.email);

  // Logging navigates to the item page; let that finish before leaving it.
  await page.waitForLoadState('networkidle');
  await open(page, '/admin/lost-found');
  await expect(page.getByRole('link', { name: new RegExp(title) })).toBeVisible();
  if (isMobile) await expectNoSidewaysScroll(page);
});

test('naming the owner later emails only them', async ({ page, db, isMobile }, testInfo) => {
  // A guest in the mock Momence, for the item page's guest search to find.
  const email = uniqueEmail(testInfo, 'lf-owner');
  const name = `Quinn ${uniqueTag(testInfo, 'Owner')}`;
  const [firstName, ...rest] = name.split(' ');
  await momence.addMember({ firstName, lastName: rest.join(' '), email });

  // Logged with nobody named, as the floor does when nobody knows yet.
  const logged = await page.request.post('/api/admin/lost-found', {
    data: { title: uniqueTag(testInfo, 'Green beanie'), storageLocation: 'Front desk bin' },
  });
  expect(logged.status(), await logged.text()).toBe(201);
  const { item } = (await logged.json()) as { item: { id: string; reference: string } };

  const ownerOf = async () => {
    const { data, error } = await db
      .from('lost_found_items')
      .select('owner_email')
      .eq('id', item.id)
      .single();
    expect(error).toBeNull();
    return (data as { owner_email: string | null }).owner_email;
  };
  const notices = async () => {
    const { data, error } = await db
      .from('lost_found_notices')
      .select('email')
      .eq('item_id', item.id);
    expect(error).toBeNull();
    return (data ?? []) as { email: string }[];
  };
  /** Every "is this yours?" email about this item, whoever it went to. */
  const foundEmails = async () =>
    (await upstreamRequests('POST', '/resend/emails'))
      .map((r) => r.body as SentEmail)
      .filter(
        (e) =>
          e.tags?.some((t) => t.name === 'template' && t.value === 'lost-found-found') &&
          e.html.includes(item.reference)
      );

  await open(page, `/admin/lost-found/${item.id}`);

  // Find them and pick them: saved as the owner on the spot.
  await page.getByLabel('Search guests by name').fill(name);
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('heading', { name: `We think this is ${name}'s` })).toBeVisible();
  await expect(page.getByRole('button', { name: 'They already told us — no email' })).toBeVisible();
  await expect.poll(ownerOf).toBe(email);
  if (isMobile) await expectNoSidewaysScroll(page);

  // Asking emails them, and only them, once.
  await page.getByRole('button', { name: 'Ask them', exact: true }).click();
  await expect(page.getByText('Asked them.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Who we asked' })).toBeVisible();
  const toThem = (await emailsTo(email, 'lost-found-found')).filter((e) =>
    e.html.includes(item.reference)
  );
  expect(toThem).toHaveLength(1);
  expect((await foundEmails()).map((e) => [e.to].flat())).toEqual([[email]]);
  expect((await notices()).map((n) => n.email)).toEqual([email]);

  // Not them after all: the owner is cleared and the search is back.
  await page.getByRole('button', { name: 'Not them', exact: true }).click();
  await expect(page.getByLabel('Search guests by name')).toBeVisible();
  await expect(page.getByRole('heading', { name: `We think this is ${name}'s` })).toHaveCount(0);
  await expect.poll(ownerOf).toBeNull();
});
