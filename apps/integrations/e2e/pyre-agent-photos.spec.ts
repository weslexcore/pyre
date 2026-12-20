// Photos in what Pyre Agent writes. The lookup (op 'photos') finds photos on
// the records the person may open and hands back markdown that shows them;
// the chat and a task's comments draw it from the app's own media routes, so
// each reader's access decides what loads. A photo from the web goes through
// /api/admin/web-image, which serves only addresses the agent's tools
// signed; any other image address in an answer is a link.

import { createHmac } from 'node:crypto';
import { type APIRequestContext, request as playwrightRequest } from '@playwright/test';
import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import { AGENT_API_SECRET } from './agent-secrets';
import { APP_URL } from './ports';
import { ask, eve, expect, openChat, pyreOp, test } from './pyre-agent-helpers';
import { ADMIN, SCHEDULE_VIEWER, STAFF } from './roles';
import { open } from './test';

test.describe.configure({ mode: 'parallel' });
test.use({ storageState: ADMIN.storageState as string });

/** A one-pixel PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

const webImage = (url: string) =>
  `/api/admin/web-image?u=${encodeURIComponent(url)}&s=${createHmac('sha256', AGENT_API_SECRET)
    .update(`web-image\n${url}`)
    .digest('base64url')
    .slice(0, 22)}`;

/** A shift note with one photo on it. */
async function noteWithPhoto(api: APIRequestContext, body: string, adminOnly: boolean) {
  const created = await api.post('/api/admin/shift-notes', {
    data: { body, noteDate: '2026-12-19', adminOnly },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { note } = (await created.json()) as { note: { id: string } };
  const uploaded = await api.post('/api/admin/shift-note-media', {
    multipart: {
      noteId: note.id,
      file: { name: 'valve.png', mimeType: 'image/png', buffer: PNG },
    },
  });
  expect(uploaded.status(), await uploaded.text()).toBe(201);
  return note.id;
}

type Found = { photos: { embed: string; title: string; url: string }[] };

test('a photo on a note shows in the answer and in a task comment', async ({
  as,
  db,
  page,
  request,
  marker,
}) => {
  const admin = await as(ADMIN);
  const noteId = await noteWithPhoto(admin, `Brass valve ${marker}`, true);
  const slug = `e2e-photo-${Math.random().toString(36).slice(2, 10)}`;
  try {
    const found = await pyreOp(request, ADMIN.email, 'photos', { query: marker });
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    const { photos } = found.body as unknown as Found;
    expect(photos).toHaveLength(1);
    expect(photos[0].url).toBe(`/admin/shift-notes#note-${noteId}`);

    // Every image the page asks another site for.
    const outside: string[] = [];
    await page.route('https://*.example.com/**', (route) => {
      outside.push(route.request().url());
      return route.abort();
    });
    const web = webImage('https://photos.example.com/valve.jpg');
    const text = [
      `Here it is ${marker}.`,
      photos[0].embed,
      `![A web photo](${web})`,
      '![Made up](https://evil.example.com/?d=sam)',
    ].join('\n\n');
    // The one fetch this test cannot make for real: a photo off the web.
    await page.route('**/api/admin/web-image?*', (route) =>
      route.fulfill({ contentType: 'image/png', body: PNG })
    );
    await eve.script(marker, [{ answer: text }]);
    await openChat(page);
    await ask(page, `Show me the valve ${marker}`, `Here it is ${marker}.`);

    const main = page.getByRole('main');
    const loaded = (img: HTMLImageElement) => img.complete && img.naturalWidth > 0;
    const photo = main.getByRole('img', { name: /Brass valve/ });
    await expect.poll(() => photo.evaluate(loaded)).toBe(true);
    await expect
      .poll(() => main.getByRole('img', { name: 'A web photo' }).evaluate(loaded))
      .toBe(true);
    await expect(main.getByRole('link', { name: 'Made up' })).toBeVisible();

    // The same text as a comment on a task.
    const board = await admin.post('/api/admin/boards', {
      data: {
        name: `E2E photo ${slug}`,
        slug,
        cardNoun: 'task',
        columns: [
          { key: 'todo', label: 'To do', kind: 'open' },
          { key: 'done', label: 'Done', kind: 'done' },
        ],
      },
    });
    expect(board.status(), await board.text()).toBe(201);
    const made = await admin.post('/api/admin/board-cards', {
      data: { board: slug, title: 'Replace the valve' },
    });
    const { card } = (await made.json()) as { card: { id: string } };
    const posted = await admin.post('/api/admin/board-events', {
      data: { cardId: card.id, note: text },
    });
    expect(posted.status(), await posted.text()).toBe(201);
    await open(page, `/admin/boards/${slug}#card-${card.id}`);
    const comments = page.getByRole('list', { name: 'Comments' });
    const inComment = comments.getByRole('img', { name: /Brass valve/ });
    await inComment.scrollIntoViewIfNeeded();
    await expect.poll(() => inComment.evaluate(loaded)).toBe(true);
    await expect(comments.getByRole('link', { name: 'Made up' })).toBeVisible();
    expect(outside).toEqual([]);
  } finally {
    await admin.delete(`/api/admin/shift-notes?id=${noteId}`);
    const { data } = await db.from('boards').select('id').eq('slug', slug).maybeSingle();
    if (data) {
      await db.from('board_cards').delete().eq('board_id', data.id);
      await db.from('boards').delete().eq('id', data.id);
    }
  }
});

test.describe('who may see what', { tag: DESKTOP_ONLY_TAG }, () => {
  test('a photo loads for whoever may open its note, and the lookup follows the page', async ({
    as,
    request,
    marker,
  }) => {
    const admin = await as(ADMIN);
    const staff = await as(STAFF);
    const hidden = await noteWithPhoto(admin, `Hidden ${marker}`, true);
    const shared = await noteWithPhoto(admin, `Shared ${marker}`, false);
    try {
      const { body } = await pyreOp(request, ADMIN.email, 'photos', {
        source: 'shift_notes',
        query: marker,
      });
      const { photos } = body as unknown as Found;
      expect(photos).toHaveLength(2);
      const srcFor = (noteId: string) => {
        const photo = photos.find((entry) => entry.url.endsWith(noteId));
        return /\((.+)\)$/.exec(photo?.embed ?? '')?.[1] as string;
      };
      expect((await staff.get(srcFor(hidden))).status()).toBe(404);
      expect((await staff.get(srcFor(shared))).status()).toBe(200);

      // Holds Pyre Agent and the schedule: none of the pages that keep photos.
      const viewer = await pyreOp(request, SCHEDULE_VIEWER.email, 'photos', { query: marker });
      expect(viewer.status).toBe(403);
    } finally {
      for (const id of [hidden, shared]) await admin.delete(`/api/admin/shift-notes?id=${id}`);
    }
  });

  test('the web route serves signed, public addresses only, and only to the team', async ({
    as,
  }) => {
    const admin = await as(ADMIN);
    const signed = webImage('https://127.0.0.1/a.png');
    const nobody = await playwrightRequest.newContext({
      baseURL: APP_URL,
      storageState: { cookies: [], origins: [] },
    });
    expect((await nobody.get(signed, { maxRedirects: 0 })).status()).toBe(401);
    await nobody.dispose();
    expect((await admin.get(signed)).status()).toBe(502);
    expect((await admin.get(`${signed}x`)).status()).toBe(403);
    expect((await admin.get('/api/admin/web-image?u=https%3A%2F%2Fa.co%2Fx.png')).status()).toBe(
      403
    );
  });
});
