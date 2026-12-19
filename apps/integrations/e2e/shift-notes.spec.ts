// Shift notes: anyone on the floor leaves a note for the next shift, can
// @mention a teammate, and reply. Admins triage (status) and can keep notes
// and replies to themselves.

import type { APIRequestContext } from '@playwright/test';
import { DESKTOP_ONLY_TAG, uniqueTag } from '@pyre/e2e-utils';
import { todayEastern } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ADMIN, STAFF, STAFF_2 } from './roles';
import { test as base, expect } from './schedule-helpers';
import { open } from './test';

/** A tag for every note this test writes; its notes are deleted when it ends. */
const test = base.extend<{ tag: string }>({
  tag: async ({ db }, use, testInfo) => {
    const tag = uniqueTag(testInfo, 'note');
    await use(tag);
    await db.from('shift_notes').delete().like('body', `%${tag}%`);
  },
});

test.describe.configure({ mode: 'parallel' });

async function noteByTag(db: SupabaseClient, tag: string) {
  const { data } = await db
    .from('shift_notes')
    .select('id, author_email, admin_only, status, body')
    .like('body', `%${tag}%`)
    .maybeSingle();
  return data as {
    id: string;
    author_email: string;
    admin_only: boolean;
    status: string;
    body: string;
  } | null;
}

test.describe('writing a note', () => {
  test.use({ storageState: STAFF.storageState as string });

  test('it is saved, listed, and the person mentioned is told', async ({ page, db, tag }) => {
    await open(page, '/admin/shift-notes');
    // The page's own composer; the header has a quick-note one too.
    const main = page.getByRole('main');
    await main
      .getByRole('textbox', { name: 'Shift note' })
      .fill(`Towels are low, @${STAFF_2.email} can you restock? ${tag}`);
    await main.getByRole('button', { name: 'Add note' }).click();

    await expect(page.getByText(tag).first()).toBeVisible();
    // The list shows the note as soon as it's sent; the row lands a moment later.
    await expect.poll(async () => (await noteByTag(db, tag))?.author_email).toBe(STAFF.email);
    const note = await noteByTag(db, tag);

    await expect
      .poll(async () => {
        const { data } = await db
          .from('staff_notifications')
          .select('kind')
          .eq('recipient_email', STAFF_2.email)
          .eq('source_id', note?.id as string);
        return (data ?? []).map((row) => row.kind);
      })
      .toContain('mention');
  });
});

test.describe('the rules', { tag: DESKTOP_ONLY_TAG }, () => {
  async function write(
    client: APIRequestContext,
    body: string,
    adminOnly = false
  ): Promise<string> {
    const response = await client.post('/api/admin/shift-notes', {
      data: { noteDate: todayEastern(), body, adminOnly },
    });
    expect(response.status(), await response.text()).toBeLessThan(300);
    return ((await response.json()).note as { id: string }).id;
  }

  test('an admin-only note is hidden from staff', async ({ as, tag }) => {
    const id = await write(await as(ADMIN), `Petty cash count is off ${tag}`, true);

    const list = await (await (await as(STAFF)).get('/api/admin/shift-notes')).json();
    expect((list.notes as { id: string }[]).map((n) => n.id)).not.toContain(id);
    const adminList = await (await (await as(ADMIN)).get('/api/admin/shift-notes')).json();
    expect((adminList.notes as { id: string }[]).map((n) => n.id)).toContain(id);
  });

  test('only the author (or an admin) edits or deletes a note', async ({ as, db, tag }) => {
    const id = await write(await as(STAFF), `Lockers sticky ${tag}`);

    const casey = await as(STAFF_2);
    expect(
      (
        await casey.patch('/api/admin/shift-notes', { data: { id, body: `Edited ${tag}` } })
      ).status()
    ).toBe(403);
    expect((await casey.delete(`/api/admin/shift-notes?id=${id}`)).status()).toBe(403);

    const sam = await as(STAFF);
    expect(
      (
        await sam.patch('/api/admin/shift-notes', { data: { id, body: `Lockers fixed ${tag}` } })
      ).status()
    ).toBe(200);
    expect((await noteByTag(db, tag))?.body).toContain('Lockers fixed');
    expect((await sam.delete(`/api/admin/shift-notes?id=${id}`)).status()).toBe(200);
    expect(await noteByTag(db, tag)).toBeNull();
  });

  test('only admins change a note’s status', async ({ as, db, tag }) => {
    const id = await write(await as(STAFF), `Sauna 2 heater flickering ${tag}`);

    expect(
      (
        await (
          await as(STAFF)
        ).patch('/api/admin/shift-notes', { data: { id, status: 'resolved' } })
      ).status()
    ).toBe(403);
    expect(
      (
        await (
          await as(ADMIN)
        ).patch('/api/admin/shift-notes', { data: { id, status: 'resolved' } })
      ).status()
    ).toBe(200);
    expect((await noteByTag(db, tag))?.status).toBe('resolved');
  });

  test('replies: staff can’t make one private; an admin’s private reply stays with admins', async ({
    as,
    tag,
  }) => {
    const id = await write(await as(STAFF), `Guest left a ring ${tag}`);

    const staffReply = await (await as(STAFF_2)).post('/api/admin/shift-note-replies', {
      data: { noteId: id, body: 'In the safe now', isPrivate: true },
    });
    expect(staffReply.status()).toBe(201);
    expect((await staffReply.json()).reply.is_private).toBe(false);

    const adminReply = await (await as(ADMIN)).post('/api/admin/shift-note-replies', {
      data: { noteId: id, body: 'Owner called, picking up Friday', isPrivate: true },
    });
    expect((await adminReply.json()).reply.is_private).toBe(true);

    const bodies = async (role: typeof STAFF) => {
      const res = await (await as(role)).get(`/api/admin/shift-note-replies?noteId=${id}`);
      const json = await res.json();
      return ((json.replies ?? []) as { body: string }[]).map((r) => r.body);
    };
    expect(await bodies(STAFF)).toContain('In the safe now');
    expect(await bodies(STAFF)).not.toContain('Owner called, picking up Friday');
    expect(await bodies(ADMIN)).toContain('Owner called, picking up Friday');
  });

  interface LogPage {
    notes: { id: string }[];
    replies: Record<string, { body: string }[]>;
    threads: Record<string, { events: number; earlier: number }>;
    nextCursor: string | null;
  }

  async function log(client: APIRequestContext, query: Record<string, string>): Promise<LogPage> {
    const response = await client.get('/api/admin/shift-notes', { params: query });
    expect(response.status(), await response.text()).toBe(200);
    return (await response.json()) as LogPage;
  }

  test('the log comes a page at a time, and a filter reaches every page', async ({ as, tag }) => {
    const sam = await as(STAFF);
    const ids: string[] = [];
    for (const what of ['first', 'second', 'third']) ids.push(await write(sam, `${what} ${tag}`));

    const top = await log(sam, { q: tag, limit: '2' });
    expect(top.notes.map((n) => n.id)).toEqual([ids[2], ids[1]]);
    expect(top.nextCursor).not.toBeNull();

    const rest = await log(sam, { q: tag, limit: '2', before: top.nextCursor as string });
    expect(rest.notes.map((n) => n.id)).toEqual([ids[0]]);
    expect(rest.nextCursor).toBeNull();

    // A status nobody gave these notes finds none of them.
    const resolved = await log(sam, { q: tag, status: 'resolved' });
    expect(resolved.notes).toEqual([]);
    expect((await sam.get('/api/admin/shift-notes?before=yesterday')).status()).toBe(400);
  });

  test('a note brings its latest replies; the rest and its history are counted', async ({
    as,
    tag,
  }) => {
    const sam = await as(STAFF);
    const id = await write(sam, `Cold plunge chiller is loud ${tag}`);
    for (let n = 1; n <= 12; n++) {
      const reply = await sam.post('/api/admin/shift-note-replies', {
        data: { noteId: id, body: `update ${n}` },
      });
      expect(reply.status(), await reply.text()).toBe(201);
    }
    const status = await (await as(ADMIN)).patch('/api/admin/shift-notes', {
      data: { id, status: 'todo' },
    });
    expect(status.status(), await status.text()).toBe(200);

    // Found by who wrote it and where it stands, not by a search: a search sends threads whole.
    const page = await log(sam, { author: STAFF.email, status: 'todo', limit: '100' });
    expect(page.notes.map((n) => n.id)).toContain(id);
    expect((page.replies[id] ?? []).map((r) => r.body)).toEqual(
      Array.from({ length: 10 }, (_, i) => `update ${i + 3}`)
    );
    expect(page.threads[id]?.earlier).toBe(2);
    expect(page.threads[id]?.events).toBeGreaterThanOrEqual(1);

    const found = await log(sam, { q: tag });
    expect(found.replies[id]).toHaveLength(12);
  });
});

test.describe('reading a thread', () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('earlier replies and the history load when asked for', async ({ page, as, tag }) => {
    const admin = await as(ADMIN);
    const created = await admin.post('/api/admin/shift-notes', {
      data: { noteDate: todayEastern(), body: `Front door sticks ${tag}` },
    });
    expect(created.status(), await created.text()).toBeLessThan(300);
    const id = ((await created.json()).note as { id: string }).id;
    for (let n = 1; n <= 11; n++) {
      const reply = await admin.post('/api/admin/shift-note-replies', {
        data: { noteId: id, body: `door update ${n} ${tag}` },
      });
      expect(reply.status(), await reply.text()).toBe(201);
    }
    const status = await admin.patch('/api/admin/shift-notes', {
      data: { id, status: 'resolved' },
    });
    expect(status.status(), await status.text()).toBe(200);

    await open(page, `/admin/shift-notes#note-${id}`);
    const note = page.locator(`#note-${id}`);
    await expect(note.getByText(`door update 11 ${tag}`)).toBeVisible();
    await expect(note.getByText(`door update 1 ${tag}`, { exact: true })).toHaveCount(0);

    await note.getByRole('button', { name: 'Show 1 earlier reply' }).click();
    await expect(note.getByText(`door update 1 ${tag}`, { exact: true })).toBeVisible();

    // A new reply stays on screen once the live re-read of the log has come back.
    await note.getByRole('textbox', { name: /^Reply to/ }).fill(`fixed it ${tag}`);
    await note.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(note.getByText(`fixed it ${tag}`)).toBeVisible();
    await page.waitForTimeout(2_000);
    await expect(note.getByText(`fixed it ${tag}`)).toBeVisible();

    await note.getByRole('button', { name: /^History \(\d+\)$/ }).click();
    await expect(note.getByRole('button', { name: 'Hide history' })).toBeVisible();
    await expect(note.getByText(/moved this from|marked this/).first()).toBeVisible();
  });

  test('older notes load as the reader reaches the end of the page', async ({ page, db, tag }) => {
    // One more than a page, a minute apart, oldest first.
    const start = Date.now() - 60 * 60_000;
    const { error } = await db.from('shift_notes').insert(
      Array.from({ length: 31 }, (_, i) => ({
        note_date: todayEastern(),
        body: `paged ${i + 1} ${tag}`,
        author_email: ADMIN.email,
        created_at: new Date(start + i * 60_000).toISOString(),
      }))
    );
    expect(error).toBeNull();

    await open(page, `/admin/shift-notes?q=${encodeURIComponent(tag)}`);
    const cards = page.locator('article[id^="note-"]').filter({ hasText: tag });
    await expect(cards).toHaveCount(30);
    await expect(page.getByText(`paged 1 ${tag}`, { exact: true })).toHaveCount(0);

    await cards.last().scrollIntoViewIfNeeded();
    await expect(page.getByText(`paged 1 ${tag}`, { exact: true })).toBeVisible();
    await expect(cards).toHaveCount(31);
    await expect(page.getByRole('button', { name: 'Load older notes' })).toHaveCount(0);
  });
});
