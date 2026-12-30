// /admin/social: a design is made, changed and archived, and the designs
// from apps/social come in once. Read back from the database after each.
// The AI assistant (POST /api/admin/social/assist) needs the model, so it has
// no e2e test; its rules are unit-tested in lib/social.

import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import { ADMIN } from './roles';
import { uniqueSlug } from './sops-helpers';
import { expect, test } from './test';

const FILES = {
  html: '<section class="page" data-page="1"><h1>Sauna night</h1></section>',
  css: 'h1 { color: var(--ember, #c2410c); }',
};

test.describe('social designs', { tag: DESKTOP_ONLY_TAG }, () => {
  test('a design is saved, changed and archived', async ({ as, db }, testInfo) => {
    const admin = await as(ADMIN);
    const title = uniqueSlug(testInfo, 'social');
    const made = await admin.post('/api/admin/social/designs', {
      data: { title, kind: 'post', sizes: [{ size: 'square', format: 'png' }], files: FILES },
    });
    expect(made.status(), await made.text()).toBe(201);
    const { design } = (await made.json()) as { design: { slug: string; revision: number } };
    try {
      const { data: row } = await db
        .from('social_designs')
        .select('id, title, kind, revision, files, pages')
        .eq('slug', design.slug)
        .single()
        .throwOnError();
      expect(row).toMatchObject({ title, kind: 'post', revision: 1, pages: 1 });
      expect(row.files.html).toContain('Sauna night');

      const changed = await admin.put(`/api/admin/social/designs/${design.slug}`, {
        data: {
          title,
          kind: 'post',
          sizes: [{ size: 'square', format: 'png' }],
          files: { ...FILES, html: FILES.html.replace('Sauna night', 'Cold plunge') },
          baseRevision: 1,
          note: 'New headline',
        },
      });
      expect(changed.status(), await changed.text()).toBe(200);
      const { data: after } = await db
        .from('social_designs')
        .select('revision, files')
        .eq('id', row.id)
        .single()
        .throwOnError();
      expect(after.revision).toBe(2);
      expect(after.files.html).toContain('Cold plunge');
      const { data: history } = await db
        .from('social_design_revisions')
        .select('revision, note')
        .eq('design_id', row.id)
        .order('revision')
        .throwOnError();
      expect(history?.at(-1)).toMatchObject({ revision: 2, note: 'New headline' });

      // A save on the old copy is refused rather than overwriting the change.
      const stale = await admin.put(`/api/admin/social/designs/${design.slug}`, {
        data: { title, kind: 'post', sizes: [{ size: 'square' }], files: FILES, baseRevision: 1 },
      });
      expect(stale.status()).toBe(409);

      const archived = await admin.patch(`/api/admin/social/designs/${design.slug}`, {
        data: { archived: true, baseRevision: 2 },
      });
      expect(archived.status(), await archived.text()).toBe(200);
      const { data: gone } = await db
        .from('social_designs')
        .select('archived_at')
        .eq('id', row.id)
        .single()
        .throwOnError();
      expect(gone.archived_at).not.toBeNull();
    } finally {
      await db.from('social_designs').delete().eq('slug', design.slug).throwOnError();
    }
  });

  test('the existing designs come in once', async ({ as, db }) => {
    const admin = await as(ADMIN);
    const first = await admin.post('/api/admin/social/import', { data: {} });
    expect(first.status(), await first.text()).toBe(200);
    const result = (await first.json()) as {
      added: string[];
      skipped: string[];
      failed: string[];
    };
    try {
      expect(result.failed).toEqual([]);
      const titles = [...result.added, ...result.skipped];
      expect(titles.length).toBeGreaterThan(0);
      const { data: rows } = await db
        .from('social_designs')
        .select('title')
        .in('title', titles)
        .throwOnError();
      expect(rows?.length).toBe(titles.length);

      // A second import adds nothing.
      const again = await admin.post('/api/admin/social/import', { data: {} });
      expect(again.status(), await again.text()).toBe(200);
      expect(((await again.json()) as { added: string[] }).added).toEqual([]);
    } finally {
      if (result.added.length) {
        await db.from('social_designs').delete().in('title', result.added).throwOnError();
      }
    }
  });
});
