// Suggestions from a shift note's thread: a reply on a note has the
// suggestion agent look at the note again, thread and all, so an answer
// like "we have 3 left, order a case" turns into suggestions the way the
// note itself would have. And what the agent saves from a reply: a count
// credited to whoever wrote the reply, and tasks on the people the thread
// names (active staff only) by the date it gives.
//
// The agent is the mock Eve app (mock-server/eve.ts), where suggester
// sessions only park; the spec plays the suggester by saving through the
// app's real /api/agent/suggestions with the run the session was opened on.
// Which suggestions a model would make from a thread is the evals' job
// (apps/agents/evals/suggest-reply.eval.ts), not tested here. Automatic
// suggestions are on for the suite (auth.setup.ts), and classification is
// off, so the only runs a note gets are the ones its replies start.

import type { APIRequestContext } from '@playwright/test';
import { DESKTOP_ONLY_TAG, uniqueTag } from '@pyre/e2e-utils';
import { addDays, todayEastern } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AGENT_API_SECRET } from './agent-secrets';
import { eve } from './pyre-agent-helpers';
import { ADMIN, STAFF, STAFF_2 } from './roles';
import { test as base, expect, open } from './test';

const agentAuth = { Authorization: `Bearer ${AGENT_API_SECRET}` };

interface Cleanup {
  notes: string[];
  items: string[];
}

/** A tag for this test's notes and items, and everything they led to removed when it ends. */
const test = base.extend<{ tag: string; made: Cleanup }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixtures need the destructuring
  tag: async ({}, use, testInfo) => {
    await use(uniqueTag(testInfo, 'thread'));
  },
  made: async ({ db }, use) => {
    const made: Cleanup = { notes: [], items: [] };
    await use(made);
    if (made.notes.length > 0) {
      await db.from('agent_suggestions').delete().in('source_id', made.notes);
      await db.from('agent_suggestion_runs').delete().in('source_id', made.notes);
      await db.from('staff_notifications').delete().in('source_id', made.notes);
      await db.from('shift_notes').delete().in('id', made.notes);
    }
    if (made.items.length > 0) {
      await db.from('inventory_history').delete().in('item_id', made.items);
      await db.from('inventory').delete().in('id', made.items);
    }
  },
});

test.describe.configure({ mode: 'parallel' });

async function writeNote(client: APIRequestContext, made: Cleanup, body: string): Promise<string> {
  const response = await client.post('/api/admin/shift-notes', {
    data: { noteDate: todayEastern(), body },
  });
  expect(response.status(), await response.text()).toBeLessThan(300);
  const id = ((await response.json()).note as { id: string }).id;
  made.notes.push(id);
  return id;
}

async function reply(
  client: APIRequestContext,
  noteId: string,
  body: string
): Promise<{ id: string; created_at: string }> {
  const response = await client.post('/api/admin/shift-note-replies', {
    data: { noteId, body },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).reply as { id: string; created_at: string };
}

/** The suggester sessions the app opened on one note, oldest first. */
async function suggesterSessions(noteId: string) {
  return (await eve.sessions())
    .filter((s) => s.role === 'suggester' && s.suggestSource === `shift_note:${noteId}`)
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** The note's automatic runs, oldest first. */
async function autoRuns(db: SupabaseClient, noteId: string) {
  const { data, error } = await db
    .from('agent_suggestion_runs')
    .select('id, source_hash, trigger')
    .eq('source_type', 'shift_note')
    .eq('source_id', noteId)
    .eq('trigger', 'auto')
    .order('created_at', { ascending: true });
  expect(error).toBeNull();
  return (data ?? []) as { id: string; source_hash: string; trigger: string }[];
}

/** Wait for the suggester to be started on the note (the reply's work runs after its response). */
async function waitForRun(db: SupabaseClient, noteId: string, count = 1): Promise<string> {
  await expect.poll(async () => (await suggesterSessions(noteId)).length).toBe(count);
  const sessions = await suggesterSessions(noteId);
  const runId = sessions[count - 1]?.suggestRunId;
  expect(runId, 'the session carries its run').toBeTruthy();
  expect((await autoRuns(db, noteId)).map((r) => r.id)).toContain(runId);
  return runId as string;
}

/** Play the suggester: save (or, with dryRun, only check) suggestions for the run. */
async function save(
  request: APIRequestContext,
  runId: string,
  suggestions: unknown[],
  dryRun = false
) {
  const response = await request.post('/api/agent/suggestions', {
    headers: agentAuth,
    data: { runId, dryRun, suggestions },
  });
  return { status: response.status(), body: (await response.json()) as Record<string, unknown> };
}

// API flows: they run once, not per device.
test.describe('a reply has the suggester read the note again', { tag: DESKTOP_ONLY_TAG }, () => {
  test('once per version of the thread: a reply, then an edit to it', async ({
    as,
    db,
    made,
    tag,
  }) => {
    const id = await writeNote(await as(STAFF), made, `Eucalyptus is low, should I order? ${tag}`);
    expect(await suggesterSessions(id)).toEqual([]);

    const admin = await as(ADMIN);
    const answer = await reply(admin, id, 'We have 2 bottles left, order a case.');
    await waitForRun(db, id, 1);

    const edited = await admin.patch('/api/admin/shift-note-replies', {
      data: { id: answer.id, body: 'Actually 3 bottles left. Order a case.' },
    });
    expect(edited.status(), await edited.text()).toBe(200);
    await waitForRun(db, id, 2);

    // Each run read a different version of the thread.
    const hashes = (await autoRuns(db, id)).map((r) => r.source_hash);
    expect(new Set(hashes).size).toBe(2);
  });

  test('a resolved note is left alone', async ({ as, db, made, tag }) => {
    const admin = await as(ADMIN);
    const resolved = await writeNote(await as(STAFF), made, `Front door lock sticks ${tag} done`);
    const status = await admin.patch('/api/admin/shift-notes', {
      data: { id: resolved, status: 'resolved' },
    });
    expect(status.status(), await status.text()).toBe(200);
    await reply(admin, resolved, 'Fixed it this morning.');

    // An open note replied to afterwards gets its run, so the resolved
    // note's reply has had its turn by then.
    const open = await writeNote(await as(STAFF), made, `Sauna 2 light flickers ${tag} open`);
    await reply(admin, open, 'Sam, can you swap the bulb?');
    await waitForRun(db, open);

    expect(await suggesterSessions(resolved)).toEqual([]);
    expect(await autoRuns(db, resolved)).toEqual([]);
  });
});

test.describe('what the suggester saves from a thread', { tag: DESKTOP_ONLY_TAG }, () => {
  test('a count read from a reply is credited to the reply’s author', async ({
    as,
    db,
    made,
    request,
    tag,
  }) => {
    const { data: item, error } = await db
      .from('inventory')
      .insert({ name: `Eval towels ${tag}`, in_stock: 10, created_by: 'e2e', active: true })
      .select('id')
      .single();
    expect(error).toBeNull();
    const itemId = (item as { id: string }).id;
    made.items.push(itemId);

    const id = await writeNote(await as(STAFF), made, `Can someone count the towels? ${tag}`);
    const counted = await reply(await as(STAFF_2), id, 'Counted them: 3 left.');
    const runId = await waitForRun(db, id);

    const count = (replyId: string) => ({
      kind: 'inventory.count',
      rationale: 'The reply says 3 are left.',
      replyId,
      payload: { itemId, inStock: 3 },
    });

    // A reply that isn't on this note is refused, naming the suggestion.
    const stranger = await save(request, runId, [count('00000000-0000-4000-8000-000000000000')]);
    expect(stranger.status).toBe(422);
    expect(stranger.body.index).toBe(0);

    const saved = await save(request, runId, [count(counted.id)]);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({ saved: true, count: 1 });

    const { data: rows } = await db
      .from('agent_suggestions')
      .select('id, payload')
      .eq('run_id', runId);
    const suggestion = (rows ?? [])[0] as {
      id: string;
      payload: { countedBy: string; countedAt: string };
    };
    expect(suggestion.payload.countedBy).toBe(STAFF_2.email);
    expect(Date.parse(suggestion.payload.countedAt)).toBe(Date.parse(counted.created_at));

    // Approving it records the reply's author as the one who counted.
    const approved = await (await as(ADMIN)).post('/api/admin/suggestions', {
      data: { action: 'approve', id: suggestion.id },
    });
    expect(approved.status(), await approved.text()).toBe(200);
    await expect
      .poll(
        async () =>
          (await db.from('inventory').select('in_stock, last_counted_by').eq('id', itemId).single())
            .data
      )
      .toEqual({ in_stock: 3, last_counted_by: STAFF_2.email });
  });

  test('a plus and a minus land on the stock as it stands, and only a count is a count', async ({
    as,
    db,
    made,
    request,
    tag,
  }) => {
    // Towels keep a running tally; trash bags are counted.
    const { data: items, error } = await db
      .from('inventory')
      .insert([
        {
          name: `Eval towels accepted ${tag}`,
          in_stock: 10,
          stock_mode: 'running',
          created_by: 'e2e',
          active: true,
        },
        {
          name: `Eval trash bags ${tag}`,
          in_stock: 10,
          stock_mode: 'counted',
          created_by: 'e2e',
          active: true,
        },
      ])
      .select('id, name');
    expect(error).toBeNull();
    const rows = (items ?? []) as { id: string; name: string }[];
    const towels = rows.find((r) => r.name.includes('towels'))?.id as string;
    const bags = rows.find((r) => r.name.includes('trash'))?.id as string;
    made.items.push(towels, bags);

    const id = await writeNote(await as(STAFF), made, `Towels and bags today? ${tag}`);
    const said = await reply(
      await as(STAFF_2),
      id,
      '250 towels accepted from the laundry, used 60. Threw out 20 trash bags.'
    );
    const runId = await waitForRun(db, id);
    const change = (itemId: string, amount: number) => ({
      kind: 'inventory.count',
      rationale: 'The reply says so.',
      replyId: said.id,
      payload: { itemId, change: amount },
    });

    // The minus the towels cannot cover yet, and the one the bags never can,
    // are both filed rather than refused.
    const saved = await save(request, runId, [
      change(towels, -60),
      change(towels, 250),
      change(bags, -20),
    ]);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({ saved: true, count: 3 });

    const { data: stored } = await db
      .from('agent_suggestions')
      .select('id, payload')
      .eq('run_id', runId);
    const find = (itemId: string, amount: number) =>
      (stored ?? []).find((s) => s.payload.itemId === itemId && s.payload.change === amount) as {
        id: string;
      };
    const admin = await as(ADMIN);
    const approve = (suggestionId: string) =>
      admin.post('/api/admin/suggestions', { data: { action: 'approve', id: suggestionId } });
    const stock = async (itemId: string) =>
      (await db.from('inventory').select('in_stock, last_counted_at').eq('id', itemId).single())
        .data;

    // Used before accepted: the running tally dips below zero, then comes right.
    const used = await approve(find(towels, -60).id);
    expect(used.status(), await used.text()).toBe(200);
    await expect.poll(() => stock(towels)).toEqual({ in_stock: -50, last_counted_at: null });
    const accepted = await approve(find(towels, 250).id);
    expect(accepted.status(), await accepted.text()).toBe(200);
    // Neither was a look at the shelf, so the towels are still never counted.
    await expect.poll(() => stock(towels)).toEqual({ in_stock: 200, last_counted_at: null });

    // A counted item cannot go below zero: held until the stock covers it.
    const short = await approve(find(bags, -20).id);
    expect(short.status()).toBe(422);
    expect((await stock(bags))?.in_stock).toBe(10);
  });

  test('a task goes to the people the thread names, when they are on the roster', async ({
    as,
    db,
    made,
    request,
    tag,
  }) => {
    const id = await writeNote(await as(STAFF), made, `Sauna 2 heater is slow ${tag}`);
    await reply(await as(ADMIN), id, 'Casey, can you call the repair company by Friday?');
    const runId = await waitForRun(db, id);

    const dueDate = addDays(todayEastern(), 3);
    const card = (extra: Record<string, unknown>) => ({
      kind: 'board_card.create',
      rationale: 'The heater needs a repair call.',
      payload: {
        board: 'goals',
        title: `Call heater repair ${tag}`,
        severity: 'medium',
        importance: 'medium',
        ...extra,
      },
    });

    // Someone off the roster (an address written into a note) is refused.
    const outsider = await save(
      request,
      runId,
      [card({ assigneeEmails: ['owner@pyresauna.com'] })],
      true
    );
    expect(outsider.status).toBe(422);
    expect(outsider.body.index).toBe(0);
    expect(String(outsider.body.error)).toContain('owner@pyresauna.com');

    // Named people and the thread's date are kept; with nobody named the
    // card falls to the board's default assignees. A board of the test's own
    // carries a default, so the fallback has something to fall to.
    const slug = `e2e-defaults-${tag}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
    await db
      .from('boards')
      .insert({
        slug,
        name: `E2E defaults ${tag}`,
        card_noun: 'task',
        include_in_all_tasks: false,
        default_assignee_emails: [ADMIN.email],
      })
      .throwOnError();
    try {
      const checked = await save(
        request,
        runId,
        [card({ assigneeEmails: [STAFF_2.email.toUpperCase()], dueDate }), card({ board: slug })],
        true
      );
      expect(checked.status, JSON.stringify(checked.body)).toBe(200);
      const [named, nobody] = checked.body.suggestions as {
        payload: { assigneeEmails: string[]; dueDate: string | null };
      }[];
      expect(named?.payload.assigneeEmails).toEqual([STAFF_2.email]);
      expect(named?.payload.dueDate).toBe(dueDate);
      expect(nobody?.payload.assigneeEmails).toEqual([ADMIN.email]);
    } finally {
      await db.from('boards').delete().eq('slug', slug);
    }
  });
});

test.describe('reviewing an inventory update', { tag: DESKTOP_ONLY_TAG }, () => {
  test.use({ storageState: ADMIN.storageState as string });

  test('a change reads as a change against the stock as it stands, and is edited as one', async ({
    as,
    db,
    made,
    page,
    request,
    tag,
  }) => {
    const { data: items, error } = await db
      .from('inventory')
      .insert([
        {
          name: `Eval towels accepted ${tag}`,
          in_stock: 10,
          stock_mode: 'running',
          created_by: 'e2e',
          active: true,
        },
        {
          name: `Eval trash bags ${tag}`,
          in_stock: 10,
          stock_mode: 'counted',
          created_by: 'e2e',
          active: true,
        },
      ])
      .select('id, name');
    expect(error).toBeNull();
    const rows = (items ?? []) as { id: string; name: string }[];
    const towels = rows.find((r) => r.name.includes('towels'))?.id as string;
    const bags = rows.find((r) => r.name.includes('trash'))?.id as string;
    made.items.push(towels, bags);

    const id = await writeNote(await as(STAFF), made, `Towels and bags today? ${tag}`);
    const said = await reply(await as(STAFF_2), id, '250 towels accepted, used 60. 20 bags gone.');
    const runId = await waitForRun(db, id);
    const change = (itemId: string, amount: number, rationale: string) => ({
      kind: 'inventory.count',
      rationale,
      replyId: said.id,
      payload: { itemId, change: amount },
    });
    const saved = await save(request, runId, [
      change(towels, -60, `Used 60 ${tag}`),
      change(towels, 250, `Accepted 250 ${tag}`),
      change(bags, -20, `Threw out 20 ${tag}`),
    ]);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);

    await open(page, '/admin/suggestions');
    const row = (rationale: string) =>
      page.getByRole('listitem').filter({ hasText: `${rationale} ${tag}` });
    const batch = page
      .locator('div')
      .filter({ hasText: 'Inventory update' })
      .filter({ hasText: `Used 60 ${tag}` })
      .last();
    await expect(batch).toContainText('3 changes');

    // Each row is a change, worked out on the stock as it stands now. The
    // 250 accepted land before the 60 used come off, so with 10 on record
    // the towels go 10 → 260 → 200.
    const used = row('Used 60');
    await expect(used.getByRole('button', { name: 'Change' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(used.getByLabel('Change', { exact: true })).toHaveValue('−60');
    await expect(row('Accepted 250')).toContainText('10 on record');
    await expect(row('Accepted 250')).toContainText('→ 260');
    await expect(used).toContainText('260 after the rows before it');
    await expect(used).toContainText('→ 200');
    // Left for later, the 250 no longer cover it: a running tally may dip.
    await row('Accepted 250').getByRole('checkbox').uncheck();
    await expect(used).toContainText('10 on record');
    await expect(used).toContainText('→ -50');
    await expect(used).toContainText('Below zero until what came in is approved');
    await row('Accepted 250').getByRole('checkbox').check();

    // A counted item cannot go below zero: the row is held, and so is the batch.
    const thrown = row('Threw out 20');
    await expect(thrown).toContainText('Only 10 to take it from');
    await expect(batch.getByRole('button', { name: /^Approve/ })).toBeDisabled();

    // The reviewer fixes the amount in place, and it stays a change.
    await thrown.getByLabel('Change', { exact: true }).fill('-2');
    await expect(thrown).toContainText('→ 8');
    await batch.getByRole('button', { name: 'Approve all 3' }).click();

    const stock = async (itemId: string) =>
      (await db.from('inventory').select('in_stock, last_counted_at').eq('id', itemId).single())
        .data;
    await expect.poll(() => stock(towels)).toEqual({ in_stock: 200, last_counted_at: null });
    await expect.poll(() => stock(bags)).toEqual({ in_stock: 8, last_counted_at: null });
  });
});
