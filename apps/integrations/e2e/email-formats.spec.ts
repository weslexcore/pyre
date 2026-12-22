// Plain text and custom HTML emails: a template in either format, a newsletter
// started from it, and a journey email, each checked as it reaches Resend.

import { DESKTOP_ONLY_TAG, uniqueEmail, uniqueTag } from '@pyre/e2e-utils';
import { ADMIN } from './roles';
import { expect, open, test } from './test';
import { emailsTo } from './upstream';

const draft = {
  type: 'blocks',
  subject: 'Not this',
  preview: '',
  background: 'clouds',
  blocks: [],
};

test.describe('email formats', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  for (const format of ['Plain text', 'Custom HTML'] as const) {
    test(`a ${format} template starts a newsletter that sends that way`, async ({
      page,
      db,
    }, testInfo) => {
      const name = uniqueTag(testInfo, format).slice(0, 80);
      const tester = uniqueEmail(testInfo, 'format');
      const { data: issue } = await db
        .from('newsletters')
        .insert({ campaign: `newsletter-e2e-format-${Date.now()}`, content: draft })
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
        const designed = page.getByRole('radio', { name: /^Designed/ });
        await expect(designed).toBeChecked();
        await page.getByRole('radio', { name: new RegExp(`^${format}`) }).check({ force: true });
        await expect(page.getByLabel('Background', { exact: true })).toHaveCount(0);

        const preview = page.frameLocator('iframe[title="Email preview"]');
        if (format === 'Plain text') {
          // The words it had come along as text.
          const body = page.getByPlaceholder('Write the email as you would type it.');
          await expect(body).toHaveValue('Hi {{firstName|there}},\n\nWes + Julien');
          await body.fill('Hi {{firstName|there}},\n\n**As typed**: https://pyresauna.com/events');
          await expect(preview.getByText('**As typed**')).toBeVisible();
        } else {
          const html = page.getByRole('textbox', { name: 'HTML' });
          await expect(html).toHaveValue(/Hi \{\{firstName\|there\}\},<\/p>/);
          await html.fill(
            '<body><h1 style="color:#d15232">Hi {{firstName|there}}</h1><a href="https://pyresauna.com/events">See it</a></body>'
          );
          await expect(preview.getByRole('heading', { name: 'Hi Julien' })).toBeVisible();
        }
        await expect(preview.getByText('1000 Westover Hills')).toBeVisible();
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(page.getByText('All changes saved')).toBeVisible();

        await open(page, `/admin/newsletters/${issueId}`);
        await page.getByLabel('Start from a template').selectOption({ label: name });
        await page.getByRole('button', { name: 'Replace' }).click();
        await expect(page.getByRole('radio', { name: new RegExp(`^${format}`) })).toBeChecked();
        await expect(page.getByText('All changes saved')).toBeVisible();
        await page.getByLabel('Send a test to').fill(tester);
        await page.getByRole('button', { name: 'Send test' }).click();
        await expect(page.getByText(`Sent to ${tester}`)).toBeVisible();

        const [sent] = (await emailsTo(tester)) as { html?: string; text?: string }[];
        expect(sent.text).toContain('/api/unsubscribe?token=');
        if (format === 'Plain text') {
          expect(sent.html).toBeUndefined();
          expect(sent.text).toContain('**As typed**: https://pyresauna.com/events?utm_source=');
        } else {
          expect(sent.html).toContain('<h1 style="color:#d15232">Hi there</h1>');
          expect(sent.html).toMatch(
            /href="https:\/\/pyresauna\.com\/events\?utm_source=newsletter/
          );
          expect(sent.html).toContain('/api/unsubscribe?token=');
        }
      } finally {
        await db.from('newsletters').delete().eq('id', issueId);
        if (starterId) await db.from('email_starters').delete().eq('id', starterId);
      }
    });
  }

  test('a journey email changes format and back without losing its design', async ({
    page,
    db,
  }, testInfo) => {
    const id = `e2e-format-${Date.now().toString(36)}`;
    const tester = uniqueEmail(testInfo, 'format-step');
    const created = await page.request.post('/api/admin/journeys', {
      data: {
        id,
        name: uniqueTag(testInfo, 'Formats'),
        definition: {
          trigger: { type: 'manual' },
          steps: [
            {
              key: 'note',
              name: 'Note',
              timing: { anchor: 'trigger', offsetHours: 0 },
              content: {
                type: 'blocks',
                subject: 'A note',
                blocks: [
                  { type: 'heading', text: 'Hi {{firstName|there}}' },
                  { type: 'image', src: 'https://events.e2e.test/full-moon.png', alt: 'Moon' },
                  { type: 'button', label: 'Book', url: 'https://pyresauna.com/events' },
                ],
              },
            },
          ],
        },
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    await page.route('https://events.e2e.test/**', (route) => route.fulfill({ body: '' }));
    try {
      await open(page, `/admin/journeys/${id}`);
      // The card itself, not its hidden radio: the starter list loads above it and moves it.
      const format = (name: RegExp) =>
        page.locator('label').filter({ has: page.getByRole('radio', { name }) });
      const body = page.getByPlaceholder('Write the email as you would type it.');
      // A picture can't come along, so it asks first.
      await format(/^Plain text/).click();
      await page.getByRole('button', { name: 'Change to plain text' }).click();
      await expect(body).toHaveValue(
        'Hi {{firstName|there}}\n\nBook: https://pyresauna.com/events'
      );
      await format(/^Designed/).click();
      await expect(page.getByLabel('Image address', { exact: true })).toHaveValue(/full-moon/);

      await format(/^Plain text/).click();
      await page.getByRole('button', { name: 'Change to plain text' }).click();
      await expect(
        page
          .frameLocator('iframe[title="Email preview"]')
          .getByText(/Book: https:.*utm_content=note/)
      ).toBeVisible();
      await page.getByLabel('Send a test to').fill(tester);
      await page.getByRole('button', { name: 'Send test' }).click();
      await expect(page.getByText(`Sent to ${tester}`)).toBeVisible();
      const [sent] = (await emailsTo(tester)) as { html?: string; text?: string }[];
      expect(sent.html).toBeUndefined();
      expect(sent.text).toContain('Hi Julien\n\nBook: https://pyresauna.com/events?utm_source=');
    } finally {
      await db.from('journey_revisions').delete().eq('journey_id', id);
      await db.from('journeys').delete().eq('id', id);
    }
  });
});
