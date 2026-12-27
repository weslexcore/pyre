// What staff add, change and remove is kept. Every kind of record goes
// through the same round: add it, change it, remove it, and read the database
// after each. A form can look right and save nothing; this is what notices.
//
// A new kind of record is one more entry below. The rules around a record
// (who may change it, what it sets off) belong in its feature's own spec.

import type { APIRequestContext } from '@playwright/test';
import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import { addDays, todayEastern } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { addGuest } from './guests-helpers';
import { ADMIN, type Role, STAFF, STAFF_2 } from './roles';
import { expect, type SeededShift, type ShiftInput, test } from './schedule-helpers';
import { createSop, postMessage, uniqueSlug } from './sops-helpers';

type Columns = Record<string, unknown>;

interface Setup {
  /** Unique to this test: lowercase letters, digits and hyphens. */
  slug: string;
  /** A day only this test uses. */
  date: string;
  db: SupabaseClient;
  admin: APIRequestContext;
  staffId: (role: Role) => Promise<string>;
  seedShift: (input?: ShiftInput) => Promise<SeededShift>;
  guestId: () => Promise<number>;
}

interface Kind {
  name: string;
  route: string;
  table: string;
  /** The field of the answer the record comes back in. */
  answer: string;
  add: (setup: Setup) => Columns | Promise<Columns>;
  added: Columns;
  change: Columns | ((slug: string) => Columns);
  changed: Columns | ((slug: string) => Columns);
  /** The form sends the whole record back, not only what changed. */
  sendsAll?: true;
  /** Where a change names the record: `id` in the body (PATCH), or ?id= in the address. */
  changeBy?: 'body' | 'PATCH ?id=' | 'PUT ?id=';
}

const PLAIN_BOARD = {
  cardNoun: 'task',
  includeInAllTasks: false,
  columns: [
    { key: 'todo', label: 'To do', kind: 'open' },
    { key: 'done', label: 'Done', kind: 'done' },
  ],
};

/** A board of the test's own; global-setup.ts sweeps any a stopped run leaves. */
async function addBoard({ admin, slug }: Pick<Setup, 'admin' | 'slug'>) {
  const response = await admin.post('/api/admin/boards', {
    data: { ...PLAIN_BOARD, slug, name: `E2E ${slug}` },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as {
    board: { id: string; slug: string };
    columns: { id: string }[];
  };
}

async function addGoal({ db, slug }: Pick<Setup, 'db' | 'slug'>): Promise<string> {
  const { data } = await db
    .from('goals')
    .insert({ title: `E2E ${slug}`, created_by: ADMIN.email })
    .select('id')
    .single()
    .throwOnError();
  return data.id;
}

const KINDS: Kind[] = [
  {
    name: 'a goal',
    route: 'goals',
    table: 'goals',
    answer: 'goal',
    add: ({ slug }) => ({ title: `E2E ${slug}`, descriptionMd: 'Fill Tuesdays' }),
    added: { description_md: 'Fill Tuesdays', status: 'planned', created_by: ADMIN.email },
    change: { descriptionMd: 'Fill Wednesdays', status: 'active' },
    changed: { description_md: 'Fill Wednesdays', status: 'active' },
  },
  {
    name: 'a goal’s measure',
    route: 'goal-kpis',
    table: 'goal_kpis',
    answer: 'kpi',
    add: async (setup) => ({
      goalId: await addGoal(setup),
      name: 'Weekly guests',
      direction: 'at_least',
      targetValue: 200,
    }),
    added: { name: 'Weekly guests', target_value: 200, current_value: null },
    change: { currentValue: 140, targetValue: 220 },
    changed: { current_value: 140, target_value: 220 },
  },
  {
    name: 'time off',
    route: 'schedule-time-off',
    table: 'time_off',
    answer: 'entry',
    add: async ({ date, staffId }) => ({
      staffId: await staffId(STAFF),
      kind: 'range',
      startDate: date,
      endDate: date,
      startsAt: '09:00',
      endsAt: '12:00',
    }),
    added: { kind: 'range', starts_at: '09:00:00', ends_at: '12:00:00' },
    change: { startsAt: '13:00', endsAt: '17:00' },
    changed: { starts_at: '13:00:00', ends_at: '17:00:00' },
    sendsAll: true,
  },
  {
    name: 'a stipend',
    route: 'stipends',
    table: 'staff_stipends',
    answer: 'stipend',
    // Long past, so no pay period another test reads includes it.
    add: async ({ staffId }) => ({
      staffId: await staffId(STAFF_2),
      label: 'Social media',
      hoursPerWeek: 3,
      effectiveFrom: '2020-01-06',
      effectiveUntil: '2020-01-13',
    }),
    added: { label: 'Social media', hours_per_week: 3, effective_from: '2020-01-06' },
    change: { hoursPerWeek: 4.5 },
    changed: { hours_per_week: 4.5, label: 'Social media' },
  },
  {
    name: 'a note on a guest',
    route: 'guest-notes',
    table: 'guest_profile_notes',
    answer: 'note',
    add: async ({ admin, guestId }) => {
      const made = await admin.post('/api/admin/guests', { data: { memberId: await guestId() } });
      expect(made.status(), await made.text()).toBe(201);
      return { profileId: (await made.json()).profile.id, body: 'Likes the corner bench' };
    },
    added: { body: 'Likes the corner bench', author_email: ADMIN.email },
    change: { body: 'Likes the top bench' },
    changed: { body: 'Likes the top bench', author_email: ADMIN.email },
  },
  {
    name: 'a guest’s profile',
    route: 'guests',
    table: 'guest_profiles',
    answer: 'profile',
    add: async ({ guestId }) => ({ memberId: await guestId(), summary: 'Comes on Sundays' }),
    added: { summary: 'Comes on Sundays' },
    change: { summary: 'Comes on Mondays' },
    changed: { summary: 'Comes on Mondays' },
  },
  {
    name: 'a partner',
    route: 'partners',
    table: 'partners',
    answer: 'partner',
    add: ({ slug }) => ({
      slug,
      name: 'E2E Gym',
      tagName: slug,
      discountPercent: 15,
      enabled: false,
    }),
    added: { name: 'E2E Gym', discount_percent: 15 },
    change: { discountPercent: 20, notes: 'Ask for Jo' },
    changed: { name: 'E2E Gym', discount_percent: 20, notes: 'Ask for Jo' },
  },
  {
    name: 'a cost',
    route: 'business-costs',
    table: 'business_costs',
    answer: 'cost',
    // Long past, so no month another test reads includes it.
    add: ({ slug }) => ({
      name: `E2E ${slug}`,
      category: 'software',
      kind: 'one_off',
      amount: 90,
      incurredOn: '2020-01-06',
    }),
    added: { category: 'software', amount: 90 },
    change: { name: 'E2E towels', category: 'supplies', amount: 120 },
    changed: { name: 'E2E towels', category: 'supplies', amount: 120, incurred_on: '2020-01-06' },
    sendsAll: true,
    changeBy: 'PUT ?id=',
  },
  {
    name: 'a message template',
    route: 'message-templates',
    table: 'admin_message_templates',
    answer: 'template',
    add: ({ slug }) => ({ name: slug, title: 'Holiday hours', bodyMd: 'We close at 6.' }),
    added: { title: 'Holiday hours', body_md: 'We close at 6.', requires_ack: false },
    change: { bodyMd: 'We close at 5.', requiresAck: true },
    changed: { title: 'Holiday hours', body_md: 'We close at 5.', requires_ack: true },
  },
  {
    name: 'a reply to a message',
    route: 'message-replies',
    table: 'admin_message_replies',
    answer: 'reply',
    add: async ({ admin, slug }) => {
      const title = `E2E ${slug}`;
      const { message } = await postMessage(admin, {
        title,
        audienceRoles: ['admin'],
        email: false,
      });
      return { messageId: message.id, bodyMd: 'On it' };
    },
    added: { body_md: 'On it', author_email: ADMIN.email },
    change: { bodyMd: 'Done' },
    changed: { body_md: 'Done', updated_by: ADMIN.email },
  },
  {
    name: 'a shift note template',
    route: 'shift-note-templates',
    table: 'shift_note_templates',
    answer: 'template',
    add: ({ slug }) => ({ name: slug, body: 'Towels:' }),
    added: { body: 'Towels:', active: true },
    change: { body: 'Towels left:', active: false },
    changed: { body: 'Towels left:', active: false },
  },
  {
    name: 'one of my agent’s memories',
    route: 'agent-memories',
    table: 'pyre_agent_memories',
    answer: 'memory',
    add: ({ slug }) => ({ content: `Prefers mornings ${slug}` }),
    added: { owner_email: ADMIN.email },
    change: { content: 'Prefers evenings' },
    changed: { owner_email: ADMIN.email, content: 'Prefers evenings' },
    changeBy: 'PATCH ?id=',
  },
  {
    name: 'a saved question, which counts its uses',
    route: 'knowledge-prompts',
    table: 'pyre_agent_saved_prompts',
    answer: 'prompt',
    add: ({ slug }) => ({ command: slug.slice(-20), prompt: 'Who is on today?' }),
    added: { prompt: 'Who is on today?', use_count: 0 },
    change: {},
    changed: { prompt: 'Who is on today?', use_count: 1 },
  },
  {
    name: 'a section of boards',
    route: 'board-sections',
    table: 'board_sections',
    answer: 'section',
    add: ({ slug }) => ({ name: slug }),
    added: {},
    // No two sections share a name.
    change: (slug) => ({ name: `${slug}-2` }),
    changed: (slug) => ({ name: `${slug}-2` }),
  },
  {
    name: 'a section of journeys',
    route: 'journey-sections',
    table: 'journey_sections',
    answer: 'section',
    add: ({ slug }) => ({ name: slug }),
    added: {},
    // No two sections share a name.
    change: (slug) => ({ name: `${slug}-2` }),
    changed: (slug) => ({ name: `${slug}-2` }),
  },
  {
    name: 'a section of email templates',
    route: 'email-template-sections',
    table: 'email_template_sections',
    answer: 'section',
    add: ({ slug }) => ({ name: slug }),
    added: {},
    // No two sections share a name.
    change: (slug) => ({ name: `${slug}-2` }),
    changed: (slug) => ({ name: `${slug}-2` }),
  },
  {
    name: 'a section of newsletters',
    route: 'newsletter-sections',
    table: 'newsletter_sections',
    answer: 'section',
    add: ({ slug }) => ({ name: slug }),
    added: {},
    // No two sections share a name.
    change: (slug) => ({ name: `${slug}-2` }),
    changed: (slug) => ({ name: `${slug}-2` }),
  },
  {
    name: 'a section of Pyre Agent routines',
    route: 'agent-routine-sections',
    table: 'pyre_agent_routine_sections',
    answer: 'section',
    add: ({ slug }) => ({ name: slug }),
    added: { owner_email: ADMIN.email },
    // A person has no two sections with the same name.
    change: (slug) => ({ name: `${slug}-2` }),
    changed: (slug) => ({ name: `${slug}-2` }),
  },
  {
    name: 'a section of Pyre Agent artifacts',
    route: 'agent-artifact-sections',
    table: 'pyre_agent_artifact_sections',
    answer: 'section',
    add: ({ slug }) => ({ name: slug }),
    added: { owner_email: ADMIN.email },
    // A person has no two sections with the same name.
    change: (slug) => ({ name: `${slug}-2` }),
    changed: (slug) => ({ name: `${slug}-2` }),
  },
  {
    name: 'a board’s saved view',
    route: 'board-views',
    table: 'board_views',
    answer: 'view',
    add: async (setup) => ({
      board: (await addBoard(setup)).board.slug,
      name: 'By person',
      groupBy: 'assignee',
    }),
    added: { name: 'By person', group_by: 'assignee' },
    change: { name: 'By date', groupBy: 'due_date', dateUnit: 'week' },
    changed: { name: 'By date', group_by: 'due_date' },
  },
  {
    name: 'a task',
    route: 'board-cards',
    table: 'board_cards',
    answer: 'card',
    add: async (setup) => ({ board: (await addBoard(setup)).board.slug, title: 'Fix the latch' }),
    added: { title: 'Fix the latch', notes_md: '' },
    change: { title: 'Fix the gate', notesMd: 'Needs a new hinge' },
    changed: { title: 'Fix the gate', notes_md: 'Needs a new hinge' },
  },
  {
    name: 'an order',
    route: 'inventory-orders',
    table: 'inventory_purchase_orders',
    answer: 'order',
    add: ({ slug }) => ({
      vendor: 'E2E Supply',
      reference: slug,
      lines: [{ name: 'Towel hooks', quantity: 12 }],
    }),
    added: { vendor: 'E2E Supply' },
    change: { vendor: 'E2E Hardware' },
    changed: { vendor: 'E2E Hardware' },
    changeBy: 'PATCH ?id=',
  },
  {
    name: 'a found item',
    route: 'lost-found',
    table: 'lost_found_items',
    answer: 'item',
    add: ({ slug }) => ({ title: `E2E ${slug}`, storageLocation: 'Bin A' }),
    added: { storage_location: 'Bin A' },
    change: { title: 'E2E green towel', storageLocation: 'Bin B' },
    changed: { title: 'E2E green towel', storage_location: 'Bin B' },
  },
  {
    name: 'an incident report',
    route: 'incidents',
    table: 'incidents',
    answer: 'incident',
    add: ({ slug }) => ({
      category: 'other',
      severity: 'minor',
      occurredAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      area: 'other',
      areaDetail: 'Plunge deck',
      description: `Slipped ${slug}`,
      immediateActions: 'Sat them down.',
    }),
    added: { immediate_actions: 'Sat them down.' },
    change: { immediateActions: 'Sat them down and called their partner.' },
    changed: { immediate_actions: 'Sat them down and called their partner.' },
  },
  {
    name: 'a person on a shift',
    route: 'shift-assignments',
    table: 'shift_assignments',
    answer: 'assignment',
    add: async ({ seedShift, staffId }) => ({
      shiftId: (await seedShift()).id,
      staffId: await staffId(STAFF),
    }),
    added: { notes: null, is_draft: false },
    change: { startsAt: '10:15', notes: 'In a little late' },
    changed: { starts_at: '10:15:00', notes: 'In a little late' },
  },
  {
    name: 'a shift',
    route: 'shifts',
    table: 'shifts',
    answer: 'shift',
    add: ({ date, slug }) => ({
      shiftDate: date,
      label: `E2E shift ${slug}`.slice(0, 40),
      startsAt: '10:00',
      endsAt: '14:00',
    }),
    added: { starts_at: '10:00:00', ends_at: '14:00:00', status: 'active' },
    change: { startsAt: '11:00', staffNeeded: 3, needsShiftLead: false },
    changed: {
      starts_at: '11:00:00',
      ends_at: '14:00:00',
      staff_needed: 3,
      needs_shift_lead: false,
      needs_shift_lead_manual: true,
    },
  },
];

const given = (columns: Kind['change'], slug: string): Columns =>
  typeof columns === 'function' ? columns(slug) : columns;

test.describe('saved and kept', { tag: DESKTOP_ONLY_TAG }, () => {
  for (const kind of KINDS) {
    test(kind.name, async ({ as, db, days, staffId, seedShift }, testInfo) => {
      const admin = await as(ADMIN);
      const slug = uniqueSlug(testInfo, 'save');
      const url = `/api/admin/${kind.route}`;
      const body = await kind.add({
        slug,
        date: addDays(todayEastern(), days.ahead()),
        db,
        admin,
        staffId,
        seedShift,
        guestId: async () => (await addGuest(testInfo)).id,
      });

      const made = await admin.post(url, { data: body });
      expect(made.ok(), `add: ${await made.text()}`).toBe(true);
      const { id } = ((await made.json()) as Record<string, { id: string }>)[kind.answer];
      const saved = async () =>
        (await db.from(kind.table).select('*').eq('id', id).maybeSingle().throwOnError()).data;
      try {
        expect(await saved(), 'added').toMatchObject(kind.added);

        const change = { ...(kind.sendsAll && body), ...given(kind.change, slug) };
        const answer =
          kind.changeBy === 'PUT ?id='
            ? await admin.put(`${url}?id=${id}`, { data: change })
            : kind.changeBy === 'PATCH ?id='
              ? await admin.patch(`${url}?id=${id}`, { data: change })
              : await admin.patch(url, { data: { id, ...change } });
        expect(answer.ok(), `change: ${await answer.text()}`).toBe(true);
        expect(await saved(), 'changed').toMatchObject(given(kind.changed, slug));

        const removed = await admin.delete(`${url}?id=${id}`);
        expect(removed.ok(), `remove: ${await removed.text()}`).toBe(true);
        expect(await saved(), 'removed').toBeNull();
      } finally {
        await db.from(kind.table).delete().eq('id', id);
        // What the record hung off, where that was made for it.
        await db.from('boards').delete().eq('slug', slug);
        await db.from('goals').delete().eq('title', `E2E ${slug}`);
        await db.from('admin_messages').delete().eq('title', `E2E ${slug}`);
      }
    });
  }

  test('a board, the order of its tasks and views, and its form', async ({ as, db }, testInfo) => {
    const admin = await as(ADMIN);
    const slug = uniqueSlug(testInfo, 'save');
    const { board, columns } = await addBoard({ admin, slug });
    try {
      const renamed = await admin.patch('/api/admin/boards', {
        data: { slug, name: 'E2E Renamed', description: 'Jobs for the week' },
      });
      expect(renamed.ok(), await renamed.text()).toBe(true);
      const { data: row } = await db
        .from('boards')
        .select('name, description')
        .eq('id', board.id)
        .single()
        .throwOnError();
      expect(row).toEqual({ name: 'E2E Renamed', description: 'Jobs for the week' });

      const cardIds: string[] = [];
      for (const title of ['First', 'Second', 'Third']) {
        const card = await admin.post('/api/admin/board-cards', {
          data: { board: slug, title, columnId: columns[0].id },
        });
        expect(card.status(), await card.text()).toBe(201);
        cardIds.push((await card.json()).card.id);
      }
      const order = [cardIds[2], cardIds[0], cardIds[1]];
      const moved = await admin.post('/api/admin/board-cards/reorder', {
        data: { board: slug, columnId: columns[0].id, cardIds: order },
      });
      expect(moved.ok(), await moved.text()).toBe(true);
      const { data: cards } = await db
        .from('board_cards')
        .select('id')
        .eq('board_id', board.id)
        .order('sort_order')
        .throwOnError();
      expect(cards.map((card) => card.id)).toEqual(order);

      const viewIds: string[] = [];
      for (const name of ['One', 'Two']) {
        const view = await admin.post('/api/admin/board-views', {
          data: { board: slug, name, groupBy: 'assignee' },
        });
        expect(view.ok(), await view.text()).toBe(true);
        viewIds.push((await view.json()).view.id);
      }
      const ids = viewIds.reverse();
      const sorted = await admin.put('/api/admin/board-views', { data: { board: slug, ids } });
      expect(sorted.ok(), await sorted.text()).toBe(true);
      const { data: views } = await db
        .from('board_views')
        .select('id')
        .eq('board_id', board.id)
        .order('sort_order')
        .throwOnError();
      expect(views.map((view) => view.id)).toEqual(ids);

      const form = await admin.patch('/api/admin/board-forms', {
        data: { slug, enabled: true, title: 'Report a problem', access: 'admin' },
      });
      expect(form.ok(), await form.text()).toBe(true);
      const { data: savedForm } = await db
        .from('board_forms')
        .select('enabled, title, access')
        .eq('board_id', board.id)
        .single()
        .throwOnError();
      expect(savedForm).toEqual({ enabled: true, title: 'Report a problem', access: 'admin' });

      const removed = await admin.delete(`/api/admin/boards?slug=${slug}`);
      expect(removed.ok(), await removed.text()).toBe(true);
      const gone = await db.from('boards').select('id').eq('id', board.id).throwOnError();
      expect(gone.data).toEqual([]);
    } finally {
      await db.from('boards').delete().eq('id', board.id);
    }
  });

  test('a repeating task comes back when it is finished, due the next time', async ({
    as,
    db,
  }, testInfo) => {
    const admin = await as(ADMIN);
    const { board, columns } = await addBoard({ admin, slug: uniqueSlug(testInfo, 'repeat') });
    try {
      const [open, done] = columns;
      const due = todayEastern();
      const made = await admin.post('/api/admin/board-cards', {
        data: {
          board: board.slug,
          title: 'Scrub the plunge',
          columnId: open.id,
          dueDate: due,
          repeat: { every: 1, unit: 'week' },
        },
      });
      expect(made.status(), await made.text()).toBe(201);
      const { id } = (await made.json()).card;
      const finished = await admin.patch('/api/admin/board-cards', {
        data: { id, columnId: done.id },
      });
      expect(finished.ok(), await finished.text()).toBe(true);
      const { data } = await db
        .from('board_cards')
        .select('column_id, completed_at, due_date')
        .eq('id', id)
        .single()
        .throwOnError();
      expect(data).toEqual({ column_id: open.id, completed_at: null, due_date: addDays(due, 7) });
    } finally {
      await db.from('boards').delete().eq('id', board.id);
    }
  });

  test('a day’s event in the opening hours', async ({ as, db, days }, testInfo) => {
    const admin = await as(ADMIN);
    const title = uniqueSlug(testInfo, 'event');
    const save = async (data: Columns) => {
      // Without the shift sync, which reads the whole schedule.
      const response = await admin.post('/api/admin/opening-hours', {
        data: { ...data, skipSync: true },
      });
      expect(response.ok(), await response.text()).toBe(true);
    };
    const events = async () =>
      (
        await db
          .from('schedule_events')
          .select('id, notes, starts_at, ends_at')
          .eq('title', title)
          .throwOnError()
      ).data;
    try {
      await save({
        action: 'create-event',
        kind: 'label',
        date: addDays(todayEastern(), days.ahead()),
        title,
        startsAt: '10:00',
        endsAt: '12:00',
      });
      const [{ id }] = await events();
      await save({ action: 'update-event', id, endsAt: '13:00', notes: 'Doors at 9:45' });
      expect(await events()).toEqual([
        { id, notes: 'Doors at 9:45', starts_at: '10:00:00', ends_at: '13:00:00' },
      ]);
      await save({ action: 'delete-event', id });
      expect(await events()).toEqual([]);
    } finally {
      await db.from('schedule_events').delete().eq('title', title);
    }
  });

  test('a duty, who is trained on it, and the day it is given to someone', async ({
    as,
    db,
    days,
    staffId,
  }, testInfo) => {
    const admin = await as(ADMIN);
    const samId = await staffId(STAFF);
    const made = await admin.post('/api/admin/shift-duties', {
      data: {
        label: uniqueSlug(testInfo, 'duty').slice(-30),
        phase: 'off_shift',
        requiresTraining: true,
      },
    });
    expect(made.status(), await made.text()).toBe(201);
    const { key } = (await made.json()) as { key: string };
    const give = () =>
      admin.post('/api/admin/duty-assignments', {
        data: { dutyKey: key, date: addDays(todayEastern(), days.ahead()), staffId: samId },
      });
    try {
      expect((await give()).status(), 'not trained yet').toBe(400);
      const trained = await admin.put('/api/admin/duty-training', {
        data: { key, staffIds: [samId] },
      });
      expect(trained.ok(), await trained.text()).toBe(true);
      const given = await give();
      expect(given.status(), await given.text()).toBe(201);
      const { id } = (await given.json()).assignment as { id: string };

      const done = await admin.patch('/api/admin/duty-assignments', { data: { id, done: true } });
      expect(done.ok(), await done.text()).toBe(true);
      const { data } = await db
        .from('duty_assignments')
        .select('staff_id, done_by')
        .eq('id', id)
        .single()
        .throwOnError();
      expect(data).toEqual({ staff_id: samId, done_by: ADMIN.email });

      // In use, so it cannot be removed; retired instead.
      expect((await admin.delete(`/api/admin/shift-duties?key=${key}`)).ok()).toBe(false);
      const taken = await admin.delete(`/api/admin/duty-assignments?id=${id}`);
      expect(taken.ok(), await taken.text()).toBe(true);
      const untrained = await admin.put('/api/admin/duty-training', {
        data: { key, staffIds: [] },
      });
      expect(untrained.ok(), await untrained.text()).toBe(true);
      expect((await give()).status(), 'no longer trained').toBe(400);
      const changed = await admin.patch('/api/admin/shift-duties', {
        data: { key, detail: 'Before noon' },
      });
      expect(changed.ok(), await changed.text()).toBe(true);
      const duty = async () =>
        (await db.from('shift_duties').select('detail').eq('key', key).throwOnError()).data;
      expect(await duty()).toEqual([{ detail: 'Before noon' }]);
      const removed = await admin.delete(`/api/admin/shift-duties?key=${key}`);
      expect(removed.ok(), await removed.text()).toBe(true);
      expect(await duty()).toEqual([]);
    } finally {
      await db.from('duty_assignments').delete().eq('duty_key', key);
      await db.from('staff_duty_training').delete().eq('duty_key', key);
      await db.from('shift_duties').delete().eq('key', key);
    }
  });

  test('a section of the SOP library keeps its documents when renamed, and goes only when empty', async ({
    as,
    db,
  }, testInfo) => {
    const admin = await as(ADMIN);
    const name = uniqueSlug(testInfo, 'section');
    const newName = `${name}-new`;
    const sop = await createSop(admin, { slug: uniqueSlug(testInfo, 'sop') });
    try {
      const made = await admin.post('/api/admin/sop-categories', { data: { name } });
      expect(made.status(), await made.text()).toBe(201);
      const filed = await admin.patch('/api/admin/sops', { data: { id: sop.id, category: name } });
      expect(filed.ok(), await filed.text()).toBe(true);
      const renamed = await admin.patch('/api/admin/sop-categories', { data: { name, newName } });
      expect(renamed.ok(), await renamed.text()).toBe(true);
      const { data } = await db
        .from('sops')
        .select('category')
        .eq('id', sop.id)
        .single()
        .throwOnError();
      expect(data).toEqual({ category: newName });

      // Never a document lost with its section.
      const section = `/api/admin/sop-categories?name=${newName}`;
      expect((await admin.delete(section)).status()).toBe(409);
      await db.from('sops').delete().eq('id', sop.id).throwOnError();
      expect((await admin.delete(section)).status()).toBe(200);
    } finally {
      await db.from('sops').delete().eq('id', sop.id);
      await db.from('sop_categories').delete().in('name', [name, newName]);
    }
  });
});
