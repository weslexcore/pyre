// /admin/email-templates: a card for each template that opens it in a drawer,
// and templates people make to start a newsletter or journey email from.

import { DESKTOP_ONLY_TAG, uniqueEmail, uniqueTag } from '@pyre/e2e-utils';
import { ADMIN, NEWSLETTER_EDITOR } from './roles';
import { expect, open, test } from './test';
import { emailsTo } from './upstream';

test.describe('an admin', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('opens an email the app sends, and sends a test of it', async ({ page }, testInfo) => {
    await open(page, '/admin/email-templates');
    await page.getByLabel('Search templates').fill('booking confirmation');
    // The app sends this one, so it can be edited but not deleted.
    await expect(page.getByRole('link', { name: 'Edit Booking confirmation' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Delete / })).toHaveCount(0);
    await page.getByRole('button', { name: 'Booking confirmation', exact: true }).click();

    const drawer = page.getByRole('dialog', { name: 'Booking confirmation' });
    await expect(drawer.getByRole('link', { name: 'Edit Booking confirmation' })).toBeVisible();
    const email = drawer.frameLocator('iframe[title="Email preview"]');
    await expect(email.getByText(/^Hi /).first()).toBeVisible();

    // The sample data is folded away, and changes the preview and the test.
    const props = drawer.getByRole('textbox', { name: 'Props' });
    await expect(props).toBeHidden();
    await drawer.getByRole('button', { name: 'Props' }).click();
    const sample = JSON.parse(await props.inputValue());
    await props.fill(JSON.stringify({ ...sample, firstName: 'Zebedee' }));
    await drawer.getByRole('button', { name: 'Update preview' }).click();
    await expect(email.getByText(/Zebedee/).first()).toBeVisible();

    const to = uniqueEmail(testInfo, 'template-test');
    await drawer.getByLabel('Send a test to').fill(to);
    await drawer.getByRole('button', { name: 'Send test' }).click();
    await expect(drawer.getByText(`Sent to ${to}`)).toBeVisible();
    const [sent] = await emailsTo(to);
    expect(sent.html).toContain('Zebedee');

    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
  });

  test('changes what a template is for, on its card', async ({ page, db }, testInfo) => {
    // One no other test describes; the suite shares the app's own templates.
    const key = 'sub-swap-accepted-notice';
    const words = uniqueTag(testInfo, 'Tells the admins');
    try {
      await open(page, `/admin/email-templates#${key}`);
      const drawer = page.getByRole('dialog');
      await expect(drawer.getByText('once a swap is accepted')).toBeVisible();
      await drawer.getByRole('button', { name: 'Edit description' }).click();
      const box = drawer.getByRole('textbox', { name: 'Description' });
      // Escape leaves the box, not the drawer.
      await box.press('Escape');
      await expect(box).toHaveCount(0);
      await drawer.getByRole('button', { name: 'Edit description' }).click();
      await box.fill(words);
      await drawer.getByRole('button', { name: 'Save description' }).click();
      await expect(drawer.getByText(words)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
      await expect(page.getByText(words)).toBeVisible();

      // Its edit page says the same, and blank goes back to what it ships with.
      await open(page, `/admin/email-templates/${key}`);
      await expect(page.getByText(words)).toBeVisible();
      await page.getByRole('button', { name: 'Edit description' }).click();
      await page.getByRole('textbox', { name: 'Description' }).fill('');
      await page.getByRole('button', { name: 'Save description' }).click();
      await expect(page.getByText('once a swap is accepted')).toBeVisible();
    } finally {
      await db.from('email_template_places').update({ description: null }).eq('id', key);
    }
  });

  test('makes a template, files it, starts a newsletter from it and deletes it', async ({
    page,
    request,
    db,
  }, testInfo) => {
    const name = uniqueTag(testInfo, 'Starter').slice(0, 80);
    const subject = uniqueTag(testInfo, 'From a template');
    const section = uniqueTag(testInfo, 'Folder').slice(0, 60);
    const { data: issue } = await db
      .from('newsletters')
      .insert({
        campaign: `newsletter-e2e-starter-${Date.now()}`,
        content: {
          type: 'blocks',
          subject: 'Not this',
          preview: '',
          background: 'clouds',
          blocks: [],
        },
      })
      .select('id')
      .single()
      .throwOnError();
    const issueId = (issue as { id: string }).id;
    let starterId = '';
    try {
      await open(page, '/admin/email-templates');
      await page.getByRole('button', { name: 'New template' }).click();
      await expect(page).toHaveURL(/\/admin\/email-templates\/[0-9a-f-]{36}$/);
      starterId = page.url().split('/').pop() as string;
      await page.getByLabel('Template name').fill(name);
      await page.getByPlaceholder(/How was your first session/).fill(subject);
      await page
        .getByPlaceholder('Write the paragraph. A blank line starts a new one.')
        .first()
        .fill('Words to start from.');
      await expect(
        page.frameLocator('iframe[title="Email preview"]').getByText('Words to start from.')
      ).toBeVisible();
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByText('All changes saved')).toBeVisible();

      // A folder, and the template in it.
      await open(page, '/admin/email-templates');
      await page.getByRole('button', { name: 'New section' }).click();
      await page.getByLabel('Section name').fill(section);
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(page.getByRole('heading', { name: section, exact: true })).toBeVisible();
      const { data: made } = await db
        .from('email_template_sections')
        .select('id')
        .eq('name', section)
        .single()
        .throwOnError();
      const sectionId = (made as { id: string }).id;
      const filed = await request.put('/api/admin/email-template-order', {
        data: { sectionId, templateIds: [starterId] },
      });
      expect(filed.ok(), await filed.text()).toBe(true);
      const refused = await request.delete(`/api/admin/email-template-sections?id=${sectionId}`);
      expect(refused.status()).toBe(409);

      // It replaces what the newsletter said, once that is confirmed.
      await open(page, `/admin/newsletters/${issueId}`);
      await page.getByLabel('Start from a template').selectOption({ label: name });
      await page.getByRole('button', { name: 'Replace' }).click();
      await expect(page.getByPlaceholder(/How was your first session/)).toHaveValue(subject);
      await expect(page.getByText('All changes saved')).toBeVisible();

      // Deleted from the drawer; the newsletter keeps its copy.
      await open(page, '/admin/email-templates');
      const folder = page.locator('section').filter({
        has: page.getByRole('heading', { name: section, exact: true }),
      });
      await folder.getByRole('button', { name, exact: true }).click();
      const drawer = page.getByRole('dialog', { name });
      await expect(
        drawer.frameLocator('iframe[title="Email preview"]').getByText('Words to start from.')
      ).toBeVisible();
      await drawer.getByRole('button', { name: `Delete ${name}` }).click();
      await page.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(drawer).toHaveCount(0);
      await expect(folder.getByText('No templates here.')).toBeVisible();
      const { data: kept } = await db
        .from('newsletters')
        .select('content')
        .eq('id', issueId)
        .single()
        .throwOnError();
      expect((kept as { content: { subject: string } }).content.subject).toBe(subject);
      const emptied = await request.delete(`/api/admin/email-template-sections?id=${sectionId}`);
      expect(emptied.ok(), await emptied.text()).toBe(true);
    } finally {
      await db.from('newsletters').delete().eq('id', issueId);
      if (starterId) await db.from('email_starters').delete().eq('id', starterId);
      await db.from('email_template_sections').delete().eq('name', section);
    }
  });

  test('a save made on an old copy of a template is refused', async ({ request }) => {
    const url = '/api/admin/email-starters';
    const { starter } = await (await request.post(url, { data: {} })).json();
    try {
      const save = (name: string) =>
        request.patch(`${url}/${starter.id}`, {
          data: { name, content: starter.content, baseUpdatedAt: starter.updatedAt },
        });
      expect((await save('First')).status()).toBe(200);
      expect((await save('Second')).status()).toBe(409);
      const { starter: now } = await (await request.get(`${url}/${starter.id}`)).json();
      expect(now.name).toBe('First');
    } finally {
      expect((await request.delete(`${url}/${starter.id}`)).ok()).toBe(true);
    }
  });
});

test.describe('someone with only the Newsletters view', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: NEWSLETTER_EDITOR.storageState as string });

  test('can start from a template but not make or change one', async ({ request }) => {
    expect((await request.get('/api/admin/email-starters')).status()).toBe(200);
    expect((await request.get('/api/admin/email-templates')).status()).toBe(403);
    expect((await request.post('/api/admin/email-starters', { data: {} })).status()).toBe(403);
  });
});
