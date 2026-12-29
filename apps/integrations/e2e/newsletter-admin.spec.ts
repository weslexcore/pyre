// /admin/newsletters: an admin starts an issue, writes it, sees the preview,
// sends a test, and sends it to the list. Staff without the page can't reach
// the API.

import { allowConsole, DESKTOP_ONLY_TAG, uniqueEmail, uniqueTag } from '@pyre/e2e-utils';
import { ADMIN, NEWSLETTER_EDITOR, STAFF } from './roles';
import { takeTurn } from './take-turns';
import { expect, open, test } from './test';
import { type SentEmail, upstreamRequests } from './upstream';

/** A 1x1 PNG, for the uploads. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

test.describe('an admin', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('writes, tests and sends a newsletter', async ({ page, db }, testInfo) => {
    const reader = uniqueEmail(testInfo, 'reader');
    await db
      .from('newsletter_subscribers')
      .insert({ email: reader, first_name: 'Rae', lists: ['newsletter'], source: 'e2e' })
      .throwOnError();
    const subject = uniqueTag(testInfo, 'E2E issue');
    const tester = uniqueEmail(testInfo, 'tester');
    // The event's picture lives at Momence.
    await page.route('https://events.e2e.test/**', (route) =>
      route.fulfill({ contentType: 'image/png', body: PNG })
    );

    await open(page, '/admin/newsletters');
    await page.getByRole('button', { name: 'New newsletter' }).click();
    await expect(page).toHaveURL(/\/admin\/newsletters\/[0-9a-f-]{36}$/);

    await page.getByPlaceholder(/How was your first session/).fill(subject);
    await page
      .getByPlaceholder('Write the paragraph. A blank line starts a new one.')
      .first()
      .fill('Hello from the e2e newsletter.');
    // The greeting (the first block) centered.
    await page.getByRole('button', { name: 'Center', exact: true }).first().click();
    await expect(page.getByRole('button', { name: 'Center', exact: true }).first()).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    // A gold divider under the text.
    await page.getByRole('button', { name: '+ Divider' }).click();
    await page.getByTitle('Gold').last().click();
    await expect(page.getByRole('radio', { name: 'Gold' }).last()).toBeChecked();
    const preview = page.frameLocator('iframe[title="Newsletter preview"]');
    await expect(preview.getByText('Hello from the e2e newsletter.')).toBeVisible();
    await expect(preview.getByText('Hi there,')).toBeVisible();

    // An event from Momence, which writes itself from the one picked.
    await page.getByRole('button', { name: '+ Event' }).click();
    await page.getByLabel('Which event').fill('full moon');
    await page
      .getByRole('option', { name: /E2E Full Moon Sauna/ })
      .first()
      .click();
    await expect(preview.getByText('E2E Full Moon Sauna', { exact: true })).toBeVisible();
    await expect(preview.getByText('Drums, tea and a long, slow heat.')).toBeVisible();

    // Their own photo behind the header: uploaded, shown, and in the email.
    await page.getByLabel('Background', { exact: true }).selectOption('own');
    await page.getByLabel('Upload a photo').setInputFiles({
      name: 'sunset.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    const thumbnail = page.getByRole('img', { name: 'Your background' });
    await expect(thumbnail).toBeVisible();
    const photo = (await thumbnail.getAttribute('src')) as string;
    expect(photo).toMatch(
      /\/storage\/v1\/object\/public\/email-media\/\d{4}-\d{2}\/[0-9a-f-]+\.png$/
    );
    await expect
      .poll(async () => (await page.request.get(photo)).status(), { message: 'served publicly' })
      .toBe(200);

    // Their own logo in the header, in place of Pyre's.
    await page.getByLabel('Logo', { exact: true }).selectOption('own');
    await page.getByLabel('Upload a logo').setInputFiles({
      name: 'logo.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    const logo = (await page.getByRole('img', { name: 'Your logo' }).getAttribute('src')) as string;
    expect(logo).toMatch(/\/email-media\/\d{4}-\d{2}\/[0-9a-f-]+\.png$/);

    // It saves itself.
    await expect(page.getByText('All changes saved')).toBeVisible();

    await page.getByLabel('Send a test to').fill(tester);
    await page.getByRole('button', { name: 'Send test' }).click();
    await expect(page.getByText(`Sent to ${tester}`)).toBeVisible();
    const tests = (await upstreamRequests('POST', '/resend/emails', tester))
      .map((r) => r.body as SentEmail)
      .filter((e) => [e.to].flat().includes(tester));
    expect(tests.map((e) => e.subject)).toEqual([`[TEST] ${subject}`]);

    await page.getByRole('button', { name: 'Send now' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(subject)).toBeVisible();
    await takeTurn('newsletter send', async () => {
      await dialog.getByRole('button', { name: /^Send to \d+$/ }).click();
      await expect(page.getByText('Sent', { exact: true })).toBeVisible({ timeout: 60_000 });
    });

    const copies = (await upstreamRequests('POST', '/resend/emails/batch', subject))
      .flatMap((r) => r.body as SentEmail[])
      .filter((e) => [e.to].flat().includes(reader) && e.subject === subject);
    expect(copies).toHaveLength(1);
    expect(copies[0].html).toMatch(/<hr[^>]*style="[^"]*#dbb155/);
    expect(copies[0].html).toMatch(/<p[^>]*style="[^"]*text-align:center[^"]*"[^>]*>Hi Rae,/);
    expect(copies[0].html).toContain('src="https://events.e2e.test/full-moon.png"');
    expect(copies[0].html).toContain('Bring a towel.');
    expect(copies[0].html).toMatch(/href="[^"]*\/events\/900003[^"]*"/);
    expect(copies[0].html).toContain(`url(${photo})`);
    expect(copies[0].html).toContain(`src="${logo}"`);
    expect(copies[0].html).not.toContain('logo-header-creme.png');

    const id = page.url().split('/').pop();
    const { data } = await db
      .from('newsletters')
      .select('status, created_by, content')
      .eq('id', id)
      .single();
    expect(data).toMatchObject({ status: 'sent', created_by: ADMIN.email });
    // Sent with the details as they were when it started.
    expect(data?.content.blocks).toContainEqual(
      expect.objectContaining({
        type: 'event',
        event: expect.objectContaining({ id: 900003, title: 'E2E Full Moon Sauna' }),
      })
    );
  });
});

test.describe('a newsletter draft', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({
    storageState: ADMIN.storageState as string,
    consoleAllowlist: allowConsole(/status of 400/),
  });

  test('is still there after leaving the page', async ({ page, db }, testInfo) => {
    const subject = uniqueTag(testInfo, 'E2E draft');
    await open(page, '/admin/newsletters');
    await page.getByRole('button', { name: 'New newsletter' }).click();
    await expect(page).toHaveURL(/\/admin\/newsletters\/[0-9a-f-]{36}$/);
    const editor = page.url();
    const id = editor.split('/').pop();

    // Saved to the server as it is typed.
    await page.getByPlaceholder(/How was your first session/).fill(subject);
    await page.getByLabel('Logo', { exact: true }).selectOption('none');
    await expect(page.getByText('All changes saved')).toBeVisible();
    const { data } = await db.from('newsletters').select('content').eq('id', id).single();
    expect(data?.content).toMatchObject({ subject, logo: 'none' });

    await open(page, '/admin/newsletters');
    await open(page, editor);
    await expect(page.getByPlaceholder(/How was your first session/)).toHaveValue(subject);
    await expect(page.getByLabel('Logo', { exact: true })).toHaveValue('none');

    // A change the server refuses (no subject) is kept in the browser.
    await page.getByPlaceholder(/How was your first session/).fill('');
    await page
      .getByPlaceholder('Write the paragraph. A blank line starts a new one.')
      .first()
      .fill('Kept while the subject is empty.');
    await expect(page.getByText(/Not saved: The email needs a subject line/)).toBeVisible();
    await page.reload();
    await expect(page.getByText("Picked up the changes you hadn't saved yet")).toBeVisible();
    await expect(
      page.getByPlaceholder('Write the paragraph. A blank line starts a new one.').first()
    ).toHaveValue('Kept while the subject is empty.');

    await page.getByRole('button', { name: 'Discard them' }).click();
    await expect(page.getByPlaceholder(/How was your first session/)).toHaveValue(subject);
    await expect(page.getByText('All changes saved')).toBeVisible();
  });
});

test.describe('an event block', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('brings in upcoming events by tag, and is left out with none', async ({
    page,
    db,
  }, testInfo) => {
    await page.route('https://events.e2e.test/**', (route) =>
      route.fulfill({ contentType: 'image/png', body: PNG })
    );
    const { data: issue } = await db
      .from('newsletters')
      .insert({
        campaign: 'newsletter-e2e-tags',
        content: {
          type: 'blocks',
          subject: uniqueTag(testInfo, 'E2E tags'),
          preview: '',
          background: 'clouds',
          blocks: [{ type: 'heading', text: 'What is on' }],
        },
        created_by: ADMIN.email,
      })
      .select('id')
      .single()
      .throwOnError();
    try {
      await open(page, `/admin/newsletters/${issue.id}`);
      const preview = page.frameLocator('iframe[title="Newsletter preview"]');
      await page.getByRole('button', { name: '+ Event' }).click();
      await page.getByRole('button', { name: 'Upcoming by tag' }).click();
      await page.getByRole('button', { name: 'Special Event', exact: true }).click();
      await page.getByLabel('Show up to').selectOption('2');
      // Once, though it is on the schedule twice.
      await expect(preview.getByText('E2E Full Moon Sauna', { exact: true })).toBeVisible();
      await expect(preview.getByText(/Also \w+, \w+ \d+, \d+:\d\d PM/)).toBeVisible();
      await expect(page.getByText('All changes saved')).toBeVisible();
      const { data } = await db.from('newsletters').select('content').eq('id', issue.id).single();
      expect(data?.content.blocks[1]).toMatchObject({ tags: ['Special Event'], limit: 2 });

      // A tag nothing on the schedule has, instead.
      await page.getByRole('button', { name: 'Special Event', exact: true }).click();
      await page.getByLabel('Another tag').fill('Moon Bathing');
      await page.getByRole('button', { name: 'Add tag' }).click();
      await expect(page.getByText('No upcoming event has these tags right now.')).toBeVisible();
      await expect(preview.getByText('E2E Full Moon Sauna', { exact: true })).toBeHidden();
      await expect(preview.getByText('What is on')).toBeVisible();
    } finally {
      await db.from('newsletters').delete().eq('id', issue.id);
    }
  });
});

test.describe('the variables menu', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('explains each variable and puts the one clicked at the cursor', async ({
    page,
    db,
  }, testInfo) => {
    const { data: issue } = await db
      .from('newsletters')
      .insert({
        campaign: `newsletter-e2e-variables-${Date.now()}`,
        content: {
          type: 'blocks',
          subject: uniqueTag(testInfo, 'E2E variables'),
          preview: '',
          background: 'clouds',
          blocks: [
            { type: 'heading', text: 'Hi , welcome' },
            { type: 'button', label: 'Book', url: '' },
          ],
        },
        created_by: ADMIN.email,
      })
      .select('id')
      .single()
      .throwOnError();
    try {
      await open(page, `/admin/newsletters/${issue.id}`);
      const variables = (field: string) =>
        page.getByRole('button', { name: `Insert variable: ${field}`, exact: true });

      // Between the words, where the cursor was; then on from there.
      const heading = page.getByLabel('Heading', { exact: true });
      await heading.focus();
      await heading.evaluate((el: HTMLInputElement) => el.setSelectionRange(3, 3));
      await variables('Heading').click();
      const menu = page.getByRole('menu');
      await expect(menu.getByText(/add an Event block/)).toBeVisible();
      const all = await menu.getByRole('menuitem').allInnerTexts();
      expect(all.join()).toMatch(/firstName[\s\S]*eventTitle[\s\S]*eventImage/);
      await menu.getByRole('menuitem', { name: /First name/ }).click();
      await expect(menu).toBeHidden();
      await expect(heading).toHaveValue('Hi {{firstName|there}}, welcome');
      await expect(heading).toBeFocused();

      await page.getByRole('button', { name: '+ Event' }).click();
      // The same ones, in the same order, whatever the input.
      const fields = ['Subject line', 'Inbox preview line', 'Button text', 'Title', 'Text'];
      for (const field of fields) {
        await variables(field).last().click();
        expect(await menu.getByRole('menuitem').allInnerTexts()).toEqual(all);
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
      }
      await variables('Links to').click();
      expect(await menu.getByRole('menuitem').allInnerTexts()).toEqual(all);
      await menu.getByRole('menuitem', { name: /{{eventLink}}/ }).click();
      await expect(page.getByLabel('Links to', { exact: true })).toHaveValue('{{eventLink}}');

      // By keyboard, into an input nobody has been in: at the end.
      await variables('Title').focus();
      await page.keyboard.press('Enter');
      await expect(
        menu.getByText('From its first slot that day to the end of its last.')
      ).toBeVisible();
      await expect(menu.getByRole('menuitem', { name: /{{firstName/ })).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await expect(page.getByLabel('Title', { exact: true })).toHaveValue(
        '{{eventTitle}}{{eventDate}}'
      );

      // Custom HTML too, filled from the event picked under it.
      await page.locator('label').filter({ hasText: 'Your own HTML' }).click();
      const html = page.getByRole('textbox', { name: 'HTML', exact: true });
      await html.fill('<p></p>');
      await html.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 3));
      await variables('HTML').click();
      expect(await menu.getByRole('menuitem').allInnerTexts()).toEqual(all);
      await menu.getByRole('menuitem', { name: /{{eventTitle}}/ }).click();
      await expect(html).toHaveValue('<p>{{eventTitle}}</p>');
      await page.getByLabel('Which event').fill('full moon');
      await page
        .getByRole('option', { name: /E2E Full Moon Sauna/ })
        .first()
        .click();
      const preview = page.frameLocator('iframe[title="Newsletter preview"]');
      await expect(preview.getByText('E2E Full Moon Sauna', { exact: true })).toBeVisible();
    } finally {
      await db.from('newsletters').delete().eq('id', issue.id);
    }
  });
});

test.describe('a scheduled newsletter', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('says when it will send, in the list and above Unschedule', async ({
    page,
    db,
  }, testInfo) => {
    const subject = uniqueTag(testInfo, 'E2E scheduled');
    const { data: issue } = await db
      .from('newsletters')
      .insert({
        campaign: `newsletter-e2e-scheduled-${Date.now()}`,
        content: { type: 'blocks', subject, preview: '', background: 'clouds', blocks: [] },
        status: 'sending',
        send_after: '2099-01-05T14:00:00Z',
      })
      .select('id')
      .single()
      .throwOnError();
    const id = (issue as { id: string }).id;
    const when = 'Scheduled to send Jan 5, 9:00 AM (Eastern)';
    try {
      await open(page, '/admin/newsletters');
      const row = page.getByRole('link', { name: subject });
      await expect(page.getByRole('article').filter({ has: row })).toContainText(when);

      const show = async (status: string) => {
        await page.getByRole('button', { name: /^Filter: / }).click();
        await page.getByRole('menuitemradio', { name: new RegExp(`^${status}`) }).click();
        await expect(page.getByRole('button', { name: `Filter: ${status}` })).toBeVisible();
      };
      for (const status of ['Sent', 'Draft', 'Sending', 'Stopped']) {
        await show(status);
        await expect(row).toHaveCount(0);
      }
      for (const status of ['Unsent', 'Scheduled']) {
        await show(status);
        await expect(row).toBeVisible();
      }
      await row.click();

      // The editor, not the list, which can hold other issues for that time.
      const unschedule = page.getByRole('button', { name: 'Unschedule' });
      await expect(unschedule).toBeVisible();
      await expect(page.getByText(when)).toBeVisible();
      // The preview's answer lands above the button and moves it.
      await expect(page.getByText('The newsletter has no content yet.')).toBeVisible();
      await unschedule.click();
      await expect(page.getByRole('button', { name: 'Send now' })).toBeVisible();
      await expect(page.getByText(when)).toBeHidden();
    } finally {
      await db.from('newsletters').delete().eq('id', id);
    }
  });
});

test.describe('newsletter sections', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('are made on the page, and an issue is dragged into one', async ({ page, db }, testInfo) => {
    const subject = uniqueTag(testInfo, 'E2E filed');
    const name = uniqueTag(testInfo, 'Shelf').slice(0, 60);
    const { data: issue } = await db
      .from('newsletters')
      .insert({
        campaign: `newsletter-e2e-filed-${Date.now()}`,
        content: { type: 'blocks', subject, preview: '', background: 'clouds', blocks: [] },
      })
      .select('id, updated_at')
      .single()
      .throwOnError();
    const { id, updated_at } = issue as { id: string; updated_at: string };
    // Room for the whole page, so the drag never reaches an edge that scrolls it.
    await page.setViewportSize({ width: 1280, height: 3000 });
    try {
      await open(page, '/admin/newsletters');
      await page.getByRole('button', { name: 'New section' }).click();
      await page.getByLabel('Section name').fill(name);
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      const section = page.locator('section').filter({
        has: page.getByRole('heading', { name, exact: true }),
      });
      await expect(section.getByText('No newsletters here.')).toBeVisible();

      const grip = page.getByRole('button', { name: `Move ${subject}` });
      await grip.scrollIntoViewIfNeeded();
      const from = await grip.boundingBox();
      if (!from) throw new Error('the grip is not on the page');
      const x = from.x + from.width / 2;
      const y = from.y + from.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      // Past the few pixels that tell a drag from a click.
      await page.mouse.move(x, y + 12, { steps: 3 });
      const box = await section.boundingBox();
      if (!box) throw new Error('the section is not on the page');
      await page.mouse.move(x, box.y + box.height / 2, { steps: 10 });
      await expect(section.getByRole('link', { name: subject })).toBeVisible();
      await page.mouse.up();

      // Filed, and still the version a suggested edit was made against.
      const { data: made } = await db
        .from('newsletter_sections')
        .select('id')
        .eq('name', name)
        .single()
        .throwOnError();
      await expect
        .poll(async () => {
          const { data } = await db
            .from('newsletters')
            .select('section_id, updated_at')
            .eq('id', id)
            .single();
          return data;
        })
        .toEqual({ section_id: made.id, updated_at });
      await page.reload();
      await expect(section.getByRole('link', { name: subject })).toBeVisible();

      // A search keeps the sections it finds something in.
      const search = page.getByLabel('Search newsletters');
      await search.fill('no newsletter has these words');
      await expect(
        page.getByText('No newsletters match. Try another search or filter.')
      ).toBeVisible();
      await expect(section).toHaveCount(0);
      await search.fill(subject.toUpperCase());
      await expect(section.getByRole('link', { name: subject })).toBeVisible();
      await expect(page.getByRole('button', { name: /^Move E2E/ })).toHaveCount(1);
    } finally {
      await db.from('newsletters').delete().eq('id', id);
      await db.from('newsletter_sections').delete().eq('name', name);
    }
  });
});

test.describe('staff without the page', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: STAFF.storageState as string });

  test('are refused by the API', async ({ request }) => {
    expect((await request.get('/api/admin/newsletters')).status()).toBe(403);
    const upload = await request.post('/api/admin/email-media', {
      multipart: { file: { name: 'a.png', mimeType: 'image/png', buffer: PNG } },
    });
    expect(upload.status()).toBe(403);
  });
});

// Sending mails the whole list, so holding the page is not enough.
test.describe('an editor who is not an admin', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: NEWSLETTER_EDITOR.storageState as string });

  test('can open the issues, but cannot send or stop one', async ({ request, db }, testInfo) => {
    const subject = uniqueTag(testInfo, 'E2E editor issue');
    const { data: issue } = await db
      .from('newsletters')
      .insert({
        campaign: `newsletter-e2e-editor-${Date.now()}`,
        content: { type: 'blocks', subject, preview: '', background: 'clouds', blocks: [] },
        status: 'draft',
      })
      .select('id')
      .single()
      .throwOnError();
    const id = (issue as { id: string }).id;
    try {
      expect((await request.get('/api/admin/newsletters')).status()).toBe(200);

      const send = await request.post(`/api/admin/newsletters/${id}/send`, { data: {} });
      expect(send.status()).toBe(403);
      const { data: stillDraft } = await db
        .from('newsletters')
        .select('status')
        .eq('id', id)
        .single();
      expect(stillDraft).toEqual({ status: 'draft' });

      // Scheduled by an admin: the editor can't call it off either.
      await db
        .from('newsletters')
        .update({ status: 'sending', send_after: '2099-01-05T14:00:00Z' })
        .eq('id', id)
        .throwOnError();
      const cancel = await request.post(`/api/admin/newsletters/${id}/cancel`, { data: {} });
      expect(cancel.status()).toBe(403);
      const { data: stillSending } = await db
        .from('newsletters')
        .select('status')
        .eq('id', id)
        .single();
      expect(stillSending).toEqual({ status: 'sending' });
    } finally {
      await db.from('newsletters').delete().eq('id', id);
    }
  });
});
