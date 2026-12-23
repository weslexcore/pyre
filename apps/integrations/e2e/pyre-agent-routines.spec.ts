// The routines page (/admin/ask/routines): a routine's schedule, its tools and
// what it may do without Apply, set on its form and kept to in its runs; and
// sections, search and filters over the list. Each person here is the test's
// own, so nobody else's routines are in the way.

import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import { eve, expect, test } from './pyre-agent-helpers';
import { ADMIN } from './roles';
import { open } from './test';

const ROUTINES = '/api/admin/agent-routines';
const DAILY = { frequency: 'daily', hour: 8 };

test('a routine every other week, with fewer tools, applies only the changes chosen for it', async ({
  newPage,
  db,
  marker,
  revocableScheduler: { email, client },
}) => {
  await eve.script(marker, [
    {
      calls: [{ tool: 'propose_memory', input: { content: `Applied ${marker}` } }],
      answer: `Remembered ${marker}.`,
    },
    {
      calls: [{ tool: 'propose_memory', input: { content: `Waiting ${marker}` } }],
      answer: `Asked ${marker}.`,
    },
  ]);
  const title = `Fortnightly ${marker}`;
  const page = await newPage({ storageState: await client.storageState() });
  try {
    await open(page, '/admin/ask/routines');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'New routine' }).click();
    await main.getByLabel('Name').fill(title);
    await main.getByLabel('What to ask Pyre Agent').fill(`Look back ${marker}`);
    await main.getByLabel('Repeats').selectOption({ label: 'Every 2 weeks' });
    await expect(main.getByLabel('Starting')).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
    await main.getByRole('button', { name: 'Add a time' }).click();
    await expect(main.getByText(/^Every other week on Monday at 8am and 9am/)).toBeVisible();
    await main.getByRole('checkbox', { name: /^Schedule/ }).uncheck();
    await main.getByRole('radio', { name: /^Choose for this routine/ }).check();
    // What the schedule tools could change is no longer asked about.
    const kinds = main.getByRole('group', { name: 'Apply without asking' });
    await expect(kinds.getByRole('checkbox')).not.toHaveCount(0);
    await expect(kinds.getByRole('heading', { name: 'Schedule' })).toHaveCount(0);
    await kinds.getByRole('checkbox', { name: /^New memory/ }).check();
    await main.getByRole('button', { name: 'Create routine' }).click();

    const row = main.getByRole('article', { name: title });
    await expect(row).toContainText('Every other week on Monday at 8am and 9am');
    await expect(row).toContainText('1 tool off');
    await row.getByRole('button', { name: 'Edit' }).click();
    await expect(main.getByLabel('Repeats')).toHaveValue('biweekly');
    await expect(main.getByRole('checkbox', { name: /^Schedule/ })).not.toBeChecked();
    await expect(kinds.getByRole('checkbox', { name: /^New memory/ })).toBeChecked();
    await main.getByRole('button', { name: 'Cancel' }).click();

    await row.getByRole('button', { name: 'Run now' }).click();
    await expect(page.getByRole('main').getByText(`Remembered ${marker}.`)).toBeVisible({
      timeout: 30_000,
    });
    const session = await eve.knowledgeSession(marker);
    expect(session.scope).toMatchObject({ schedule: false, toolsOff: ['schedule'] });
    const remembered = async () =>
      (
        await db
          .from('pyre_agent_memories')
          .select('content')
          .eq('owner_email', email)
          .throwOnError()
      ).data?.map((memory) => memory.content);
    expect(await remembered()).toEqual([`Applied ${marker}`]);

    // A follow-up is the person's own question: it waits for Apply again.
    await eve.reportRoutine(session.id);
    await page.getByRole('main').getByLabel('Your question').fill('And now?');
    await page.getByRole('main').getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('main').getByText(`Asked ${marker}.`)).toBeVisible({
      timeout: 30_000,
    });
    expect(await remembered()).toEqual([`Applied ${marker}`]);
  } finally {
    // Before the person goes: an open page keeps asking on their behalf.
    await page.close();
    await db.from('pyre_agent_memories').delete().eq('owner_email', email);
    await db.from('pyre_agent_routines').delete().eq('owner_email', email);
  }
});

test('routines are searched, filtered, paused, filed in sections and deleted', async ({
  newPage,
  db,
  marker,
  revocableScheduler: { email, client },
}) => {
  const add = async (title: string) => {
    const made = await client.post(ROUTINES, { data: { ...DAILY, title, prompt: 'Look back' } });
    expect(made.status(), await made.text()).toBe(201);
    return ((await made.json()) as { routine: { id: string } }).routine.id;
  };
  const notes = `Notes ${marker}`;
  const water = `Water ${marker}`;
  const notesId = await add(notes);
  await add(water);
  const page = await newPage({ storageState: await client.storageState() });
  try {
    await open(page, '/admin/ask/routines');
    const main = page.getByRole('main');
    const row = (title: string) => main.getByRole('article', { name: title });

    await main.getByLabel('Search routines').fill('notes');
    await expect(row(water)).toHaveCount(0);
    await expect(row(notes)).toBeVisible();
    await main.getByLabel('Search routines').fill('');

    await row(water).getByRole('button', { name: 'Pause' }).click();
    await expect(row(water).getByRole('button', { name: 'Resume' })).toBeVisible();
    await main.getByRole('button', { name: /^Filter/ }).click();
    await page.getByRole('menuitemradio', { name: /^Paused/ }).click();
    await expect(row(notes)).toHaveCount(0);
    await expect(row(water)).toBeVisible();
    await main.getByRole('button', { name: /^Filter/ }).click();
    await page.getByRole('menuitemradio', { name: /^All/ }).click();

    await main.getByRole('button', { name: 'New section' }).click();
    await main.getByPlaceholder('Section name').fill('Mondays');
    await page.keyboard.press('Enter');
    const section = main.locator('section').filter({
      has: page.getByRole('heading', { name: 'Mondays', exact: true }),
    });
    await expect(section).toBeVisible();
    const made = await db
      .from('pyre_agent_routine_sections')
      .select('id')
      .eq('owner_email', email)
      .single()
      .throwOnError();
    const sectionId = (made.data as { id: string }).id;
    const filed = await client.put('/api/admin/agent-routine-order', {
      data: { sectionId, routineIds: [notesId] },
    });
    expect(filed.ok(), await filed.text()).toBe(true);
    await open(page, '/admin/ask/routines');
    await expect(section.getByRole('article')).toHaveCount(1);
    await expect(section.getByRole('article', { name: notes })).toBeVisible();

    await row(water).getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Delete routine' }).click();
    await expect(row(water)).toHaveCount(0);
    const left = await db.from('pyre_agent_routines').select('title').eq('owner_email', email);
    expect(left.data).toEqual([{ title: notes }]);
  } finally {
    await page.close();
    await db.from('pyre_agent_routines').delete().eq('owner_email', email);
    await db.from('pyre_agent_routine_sections').delete().eq('owner_email', email);
  }
});

test("nobody can file, rename or remove another person's sections and routines", {
  tag: DESKTOP_ONLY_TAG,
}, async ({ as, db, marker, revocableScheduler: { email, client } }) => {
  const SECTIONS = '/api/admin/agent-routine-sections';
  const made = await client.post(SECTIONS, { data: { name: marker } });
  expect(made.ok(), await made.text()).toBe(true);
  const { section } = (await made.json()) as { section: { id: string } };
  const created = await client.post(ROUTINES, {
    data: { ...DAILY, title: marker, prompt: 'Look back' },
  });
  const { routine } = (await created.json()) as { routine: { id: string } };
  // An admin, who may read and change nearly everything else.
  const other = await as(ADMIN);
  try {
    expect((await other.patch(SECTIONS, { data: { id: section.id, name: 'Mine' } })).status()).toBe(
      404
    );
    expect((await other.delete(`${SECTIONS}?id=${section.id}`)).status()).toBe(404);
    const order = '/api/admin/agent-routine-order';
    const into = await other.put(order, {
      data: { sectionId: section.id, routineIds: [routine.id] },
    });
    expect(into.ok()).toBe(false);
    await other.put(order, { data: { sectionId: null, routineIds: [routine.id] } });

    const kept = await db
      .from('pyre_agent_routines')
      .select('section_id, sort_order')
      .eq('id', routine.id)
      .single();
    expect(kept.data).toEqual({ section_id: null, sort_order: 0 });
    const still = await db
      .from('pyre_agent_routine_sections')
      .select('name')
      .eq('id', section.id)
      .single();
    expect(still.data).toEqual({ name: marker });
    // Two people may use the same name.
    const same = await other.post(SECTIONS, { data: { name: marker } });
    expect(same.ok(), await same.text()).toBe(true);
  } finally {
    await db.from('pyre_agent_routines').delete().eq('owner_email', email);
    await db.from('pyre_agent_routine_sections').delete().eq('name', marker);
  }
});
