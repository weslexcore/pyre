// Public board forms (/forms/{board}): anyone with the link can send one, and
// it becomes a card on the board. Each test seeds its own board.

import { allowConsole, DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import type { SupabaseClient } from '@supabase/supabase-js';
import { APP_URL } from './ports';
import { test as base, expect, open } from './test';

const TITLE_QUESTION = { kind: 'builtin', key: 'title', label: null, hint: null, required: true };

type SeedForm = (form?: {
  enabled?: boolean;
  access?: 'public' | 'admin';
}) => Promise<{ slug: string; boardId: string }>;

/** `seedForm` makes a board with a form, and the board goes when the test ends. */
const test = base.extend<{ seedForm: SeedForm }>({
  seedForm: async ({ db }, use) => {
    const boardIds: string[] = [];
    await use(async (form = {}) => {
      const slug = `e2e-${Math.random().toString(36).slice(2, 10)}`;
      const { data: board, error } = await db
        .from('boards')
        .insert({ slug, name: `E2E ${slug}`, card_noun: 'request', include_in_all_tasks: false })
        .select('id')
        .single();
      expect(error).toBeNull();
      const boardId = (board as { id: string }).id;
      boardIds.push(boardId);
      expect(
        (
          await db
            .from('board_columns')
            .insert({ board_id: boardId, key: 'new', label: 'New', kind: 'open' })
        ).error
      ).toBeNull();
      expect(
        (
          await db.from('board_forms').insert({
            board_id: boardId,
            enabled: form.enabled ?? true,
            access: form.access ?? 'public',
            title: `E2E ${slug}`,
            confirmation: 'Thanks, we have it.',
            submit_label: 'Send',
            questions: [TITLE_QUESTION],
          })
        ).error
      ).toBeNull();
      return { slug, boardId };
    });
    await db.from('board_cards').delete().in('board_id', boardIds).throwOnError();
    await db.from('boards').delete().in('id', boardIds).throwOnError();
  },
});

test('a submission becomes a card', async ({ page, db, seedForm }) => {
  const { slug, boardId } = await seedForm();
  const title = `Broken towel hook ${slug}`;

  // Opened a minute ago, by the page's clock: the form refuses anything sent
  // within 3s of opening it (lib/boards/form-guard).
  await page.clock.install({ time: Date.now() - 60_000 });
  await open(page, `/forms/${slug}`);
  await page.getByLabel('Title').fill(title);
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Thanks, we have it.')).toBeVisible();

  const { data } = await db
    .from('board_cards')
    .select('title, source, created_by')
    .eq('board_id', boardId)
    .single();
  expect(data).toEqual({ title, source: 'form', created_by: 'form' });
});

test.describe('a closed form', () => {
  test.use({ consoleAllowlist: allowConsole(/status of 410/) });

  test('says so', async ({ page, seedForm }) => {
    const { slug } = await seedForm({ enabled: false });
    const response = await page.goto(`/forms/${slug}`);
    expect(response?.status()).toBe(410);
    await expect(page.getByText('This form is closed.')).toBeVisible();
  });
});

test('a staff-only form sends visitors to sign in', async ({ page, seedForm }) => {
  const { slug } = await seedForm({ access: 'admin' });
  await page.goto(`/forms/${slug}`);
  await expect(page).toHaveURL(new RegExp(`/\\?returnUrl=%2Fforms%2F${slug}$`));
});

test.describe('the submit API', { tag: DESKTOP_ONLY_TAG }, () => {
  // Answers travel under the question id: '$title' for the builtin title
  // (questionId in lib/boards/forms). A body that is otherwise valid makes each
  // guard the only thing that can refuse it.
  const answers = (title: string) => ({ $title: title });
  const cardCount = async (db: SupabaseClient, boardId: string) =>
    (
      await db
        .from('board_cards')
        .select('id', { count: 'exact', head: true })
        .eq('board_id', boardId)
    ).count;

  test('takes a well-formed submission', async ({ request, db, seedForm }) => {
    const { slug, boardId } = await seedForm();
    const response = await request.post(`/api/forms/${slug}`, {
      data: { answers: answers('Leaky tap'), startedAt: Date.now() - 60_000 },
    });
    expect(response.status()).toBe(201);
    expect(await cardCount(db, boardId)).toBe(1);
  });

  test('quietly drops a bot that fills the hidden field', async ({ request, db, seedForm }) => {
    const { slug, boardId } = await seedForm();
    const response = await request.post(`/api/forms/${slug}`, {
      data: { answers: answers('spam'), startedAt: Date.now() - 60_000, website: 'http://spam' },
    });
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true });
    expect(await cardCount(db, boardId)).toBe(0);
  });

  test('refuses a form sent too fast', async ({ request, db, seedForm }) => {
    const { slug, boardId } = await seedForm();
    const response = await request.post(`/api/forms/${slug}`, {
      data: { answers: answers('hurried'), startedAt: Date.now() },
    });
    expect(response.status()).toBe(400);
    expect(await response.json()).toEqual({ error: 'Please take a moment and try again' });
    expect(await cardCount(db, boardId)).toBe(0);
  });

  test('refuses a closed form', async ({ request, db, seedForm }) => {
    const { slug, boardId } = await seedForm({ enabled: false });
    const response = await request.post(`/api/forms/${slug}`, {
      data: { answers: answers('too late'), startedAt: Date.now() - 60_000 },
    });
    expect(response.status()).toBe(410);
    expect(await cardCount(db, boardId)).toBe(0);
  });

  test('a staff-only form refuses an anonymous caller', async ({ request, db, seedForm }) => {
    const { slug, boardId } = await seedForm({ access: 'admin' });
    const response = await request.post(`/api/forms/${slug}`, {
      headers: { origin: APP_URL },
      data: { answers: answers('sneaky'), startedAt: Date.now() - 60_000 },
    });
    expect(response.status()).toBe(401);
    expect(await cardCount(db, boardId)).toBe(0);
  });
});
