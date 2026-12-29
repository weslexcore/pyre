// The Journeys view of Emails (/admin/journeys): journeys filed under sections
// by dragging, the filter behind its button, and copying one.

import { DESKTOP_ONLY_TAG, uniqueTag } from '@pyre/e2e-utils';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ADMIN } from './roles';
import { expect, open, test } from './test';

/** A journey id no other test uses. */
const ownId = () => `e2e-${crypto.randomUUID().slice(0, 12)}`;
const DEFINITION = { trigger: { type: 'manual' }, steps: [] };

async function addJourneys(db: SupabaseClient, rows: Record<string, unknown>[]) {
  await db
    .from('journeys')
    .insert(
      rows.map((row) => ({
        definition: DEFINITION,
        sort_order: 9000,
        archived: false,
        ...row,
      }))
    )
    .throwOnError();
}

test.describe('the journeys page', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('files a journey under a section by dragging it', async ({ page, db }, testInfo) => {
    const id = ownId();
    const name = uniqueTag(testInfo, 'E2E filed');
    const shelf = uniqueTag(testInfo, 'Folder').slice(0, 60);
    await addJourneys(db, [{ id, name }]);
    const { data: before } = await db
      .from('journeys')
      .select('updated_at')
      .eq('id', id)
      .single()
      .throwOnError();
    // Room for the whole page, so the drag never reaches an edge that scrolls it.
    await page.setViewportSize({ width: 1280, height: 4000 });
    try {
      await open(page, '/admin/journeys');
      await page.getByRole('button', { name: 'New section' }).click();
      await page.getByLabel('Section name').fill(shelf);
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      const section = page.locator('section').filter({
        has: page.getByRole('heading', { name: shelf, exact: true }),
      });
      await expect(section.getByText('No journeys here.')).toBeVisible();

      const grip = page.getByRole('button', { name: `Move ${name}` });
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
      await expect(section.getByRole('link', { name })).toBeVisible();
      await page.mouse.up();

      const { data: made } = await db
        .from('journey_sections')
        .select('id')
        .eq('name', shelf)
        .single()
        .throwOnError();
      // Filed, and not edited by it.
      await expect
        .poll(async () => {
          const { data } = await db
            .from('journeys')
            .select('section_id, updated_at')
            .eq('id', id)
            .single();
          return data;
        })
        .toEqual({ section_id: made.id, updated_at: before?.updated_at });
      await page.reload();
      await expect(section.getByRole('link', { name })).toBeVisible();
    } finally {
      await db.from('journeys').delete().eq('id', id);
      await db.from('journey_sections').delete().eq('name', shelf);
    }
  });

  test('shows what the filter says, and copies a journey', async ({ page, db }, testInfo) => {
    const slug = ownId();
    const tag = uniqueTag(testInfo, 'E2E shown');
    await addJourneys(db, [
      { id: `${slug}-off`, name: `${tag} current` },
      { id: `${slug}-old`, name: `${tag} old`, archived: true },
    ]);
    try {
      await open(page, '/admin/journeys');
      await page.getByLabel('Search journeys').fill(tag);
      const current = page.getByRole('link', { name: `${tag} current` });
      const old = page.getByRole('link', { name: `${tag} old` });
      await expect(current).toBeVisible();
      await expect(old).toBeHidden();

      await page.getByRole('button', { name: 'Filter: All' }).click();
      await page.getByRole('menuitemradio', { name: /^Archived/ }).click();
      await expect(old).toBeVisible();
      await expect(current).toBeHidden();
      await page.getByRole('button', { name: 'Filter: Archived' }).click();
      await page.getByRole('menuitemradio', { name: /^Off/ }).click();
      await expect(current).toBeVisible();

      await page.getByRole('button', { name: `Copy ${tag} current` }).click();
      await expect(page.getByRole('dialog', { name: `Copy ${tag} current` })).toBeVisible();
      await page.getByRole('button', { name: 'Cancel' }).click();
      await page.getByRole('button', { name: 'New journey' }).click();
      await expect(page.getByRole('dialog', { name: 'New journey' })).toBeVisible();
    } finally {
      await db.from('journeys').delete().like('id', `${slug}-%`);
    }
  });

  test('keeps a hidden journey where it is, and a section that holds one', async ({
    request,
    db,
  }) => {
    const slug = ownId();
    const { data: section } = await db
      .from('journey_sections')
      .insert({ name: slug.slice(0, 60) })
      .select('id')
      .single()
      .throwOnError();
    const sectionId = (section as { id: string }).id;
    await addJourneys(
      db,
      ['a', 'hidden', 'b'].map((key, i) => ({
        id: `${slug}-${key}`,
        name: key,
        section_id: sectionId,
        sort_order: i,
        archived: key === 'hidden',
      }))
    );
    try {
      // The page, with the archived one out of sight, sends only what it shows.
      const moved = await request.put('/api/admin/journey-order', {
        data: { sectionId, journeyIds: [`${slug}-b`, `${slug}-a`] },
      });
      expect(moved.status(), await moved.text()).toBe(200);
      const { data } = await db
        .from('journeys')
        .select('name')
        .eq('section_id', sectionId)
        .order('sort_order');
      expect(data).toEqual([{ name: 'b' }, { name: 'a' }, { name: 'hidden' }]);

      const url = `/api/admin/journey-sections?id=${sectionId}`;
      expect((await request.delete(url)).status()).toBe(409);
      await db.from('journeys').delete().like('id', `${slug}-%`).throwOnError();
      expect((await request.delete(url)).status()).toBe(200);
    } finally {
      await db.from('journeys').delete().like('id', `${slug}-%`);
      await db.from('journey_sections').delete().eq('id', sectionId);
    }
  });
});
