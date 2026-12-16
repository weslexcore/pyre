// Page headers on a phone and on desktop. The journey editor's header: the
// name field, the summary under it, and the on/off and test-mode switches.
// The guest profile's header (in a card): the guest's name, the email line
// under it, and the "← All guests" link. On a phone the actions drop below the
// summary, so the name and summary keep the full width of the screen; on
// desktop the actions stay on the same row, to the right of the name.

import type { Locator } from '@playwright/test';
import { uniqueTag } from '@pyre/e2e-utils';
import { addGuest } from './guests-helpers';
import { ADMIN, STAFF } from './roles';
import { expect, open, test } from './test';

/** How much narrower than the screen the name and summary may be on a phone (page padding). */
const GUTTER = 40;

/**
 * The same for a header inside a card: 32px page padding (`px-4` on `<main>`)
 * + 34px card (`p-4` plus 1px border each side) + 8px slack = 74px.
 */
const CARD_GUTTER = 74;

async function box(label: string, locator: Locator) {
  const b = await locator.boundingBox();
  if (!b) throw new Error(`${label} has no bounding box`);
  return b;
}

test.describe('the journey editor header', () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('gives the name the full width on a phone and keeps the switches beside it on desktop', async ({
    page,
    db,
    isMobile,
  }, testInfo) => {
    const id = `e2e-header-${testInfo.project.name}-${Date.now().toString(36)}`;
    const name = uniqueTag(testInfo, 'e2e header');

    // A new journey is off and in test mode: the switch reads "Turn journey
    // on" and the whitelist note shows.
    const created = await page.request.post('/api/admin/journeys', {
      data: {
        id,
        name,
        definition: {
          trigger: { type: 'mailing-list-joined', list: 'newsletter', sources: [] },
          steps: [
            {
              key: 'welcome',
              name: 'Welcome',
              timing: { anchor: 'trigger', offsetHours: 0 },
              sendImmediately: true,
              content: {
                type: 'blocks',
                subject: name,
                blocks: [{ type: 'heading', text: 'Hi {{firstName|there}}' }],
              },
            },
          ],
        },
      },
    });
    expect(created.status(), await created.text()).toBe(201);

    try {
      await open(page, `/admin/journeys/${id}`);
      const nameField = page.getByRole('textbox', { name: 'Journey name' });
      // The editor loads the journey after hydration.
      await expect(nameField).toBeVisible();

      const summary = page.getByText(/in it now/);
      const enable = page.getByRole('switch', { name: 'Turn journey on' });
      const testMode = page.getByRole('switch', { name: 'Test mode' });
      const note = page.getByText(/can enter or receive\./);
      for (const locator of [summary, enable, testMode, note]) {
        await expect(locator).toBeVisible();
      }

      const viewport = page.viewportSize();
      if (!viewport) throw new Error('no viewport');
      const nameBox = await box('name field', nameField);
      const nameBottom = nameBox.y + nameBox.height;

      if (isMobile) {
        // The name and its summary span the screen, less the page padding.
        expect(nameBox.width, 'name field width').toBeGreaterThanOrEqual(viewport.width - GUTTER);
        const summaryBox = await box('summary', summary);
        expect(summaryBox.width, 'summary width').toBeGreaterThanOrEqual(viewport.width - GUTTER);

        // The switches and the note sit below the name, inside the screen.
        for (const [label, locator] of [
          ['on/off switch', enable],
          ['test mode switch', testMode],
          ['whitelist note', note],
        ] as const) {
          const b = await box(label, locator);
          expect(b.y, `${label} top`).toBeGreaterThanOrEqual(nameBottom);
          expect(b.x, `${label} left`).toBeGreaterThanOrEqual(0);
          expect(b.x + b.width, `${label} right`).toBeLessThanOrEqual(viewport.width);
        }
      } else {
        // Desktop is unchanged: both switches to the right of the name, on its row.
        for (const [label, locator] of [
          ['on/off switch', enable],
          ['test mode switch', testMode],
        ] as const) {
          const b = await box(label, locator);
          expect(b.x, `${label} left`).toBeGreaterThanOrEqual(nameBox.x + nameBox.width);
          expect(b.y, `${label} top`).toBeLessThan(nameBottom);
        }
      }
    } finally {
      await db.from('journeys').delete().eq('id', id);
    }
  });
});

test.describe('the guest profile header', () => {
  test.use({ storageState: STAFF.storageState as string });

  test('gives the name the full width on a phone and keeps the back link beside it on desktop', async ({
    page,
    isMobile,
  }, testInfo) => {
    const guest = await addGuest(testInfo);
    await open(
      page,
      `/admin/guests/${guest.id}?name=${encodeURIComponent(guest.name)}&email=${encodeURIComponent(guest.email)}`
    );

    const name = page.getByRole('heading', { name: guest.name });
    // The header comes first in the page.
    const summary = page.getByText(guest.email).first();
    const back = page.getByRole('link', { name: 'All guests' });
    for (const locator of [name, summary, back]) {
      await expect(locator).toBeVisible();
    }

    const viewport = page.viewportSize();
    if (!viewport) throw new Error('no viewport');
    const nameBox = await box('name', name);
    const backBox = await box('back link', back);

    if (isMobile) {
      // The name and the email line span the card, less the page and card padding.
      expect(nameBox.width, 'name width').toBeGreaterThanOrEqual(viewport.width - CARD_GUTTER);
      const summaryBox = await box('summary', summary);
      expect(summaryBox.width, 'summary width').toBeGreaterThanOrEqual(
        viewport.width - CARD_GUTTER
      );

      // The back link sits below the email line, inside the screen.
      expect(backBox.y, 'back link top').toBeGreaterThanOrEqual(summaryBox.y + summaryBox.height);
      expect(backBox.x, 'back link left').toBeGreaterThanOrEqual(0);
      expect(backBox.x + backBox.width, 'back link right').toBeLessThanOrEqual(viewport.width);
    } else {
      // Desktop is unchanged: the back link to the right of the name, on its row.
      expect(backBox.x, 'back link left').toBeGreaterThanOrEqual(nameBox.x + nameBox.width);
      expect(backBox.y, 'back link top').toBeLessThan(nameBox.y + nameBox.height);
    }
  });
});
