// What saves.spec.ts's round of add, change and remove doesn't fit: photos,
// what people set for themselves, asks that are taken back, and the changes
// to an email's words. Read back from the database, or by asking again.

import { DESKTOP_ONLY_TAG, uniqueEmail, uniqueTag } from '@pyre/e2e-utils';
import { ADMIN, EVERY_PAGE, NEWSLETTER_EDITOR, STAFF, STAFF_2 } from './roles';
import { expect, test } from './schedule-helpers';
import { createSop, uniqueSlug } from './sops-helpers';
import { takeTurn } from './take-turns';
import { emailsTo } from './upstream';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

test.describe('saved and kept', { tag: DESKTOP_ONLY_TAG }, () => {
  for (const { name, records, media, answer, field, record } of [
    {
      name: 'an incident report',
      records: 'incidents',
      media: 'incident-media',
      answer: 'incident',
      field: 'incidentId',
      record: (tag: string) => ({
        category: 'other',
        severity: 'minor',
        occurredAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        area: 'other',
        areaDetail: 'Deck',
        description: tag,
        immediateActions: 'Taped it off.',
      }),
    },
    {
      name: 'a found item',
      records: 'lost-found',
      media: 'lost-found-media',
      answer: 'item',
      field: 'itemId',
      record: (tag: string) => ({ title: tag }),
    },
  ]) {
    test(`a photo on ${name}`, async ({ as }, testInfo) => {
      const admin = await as(ADMIN);
      const made = await admin.post(`/api/admin/${records}`, {
        data: record(uniqueTag(testInfo, 'E2E photo')),
      });
      expect(made.status(), await made.text()).toBe(201);
      const { id } = ((await made.json()) as Record<string, { id: string }>)[answer];
      try {
        const sent = await admin.post(`/api/admin/${media}`, {
          multipart: {
            [field]: id,
            file: { name: 'deck.png', mimeType: 'image/png', buffer: PNG },
          },
        });
        expect(sent.status(), await sent.text()).toBe(201);
        const photo = `/api/admin/${media}?id=${(await sent.json()).attachment.id}`;
        // The link leads to the very file that was sent.
        expect((await (await admin.get(photo)).body()).equals(PNG)).toBe(true);
        const removed = await admin.delete(photo);
        expect(removed.ok(), await removed.text()).toBe(true);
        expect((await admin.get(photo)).status()).toBe(404);
      } finally {
        await admin.delete(`/api/admin/${records}?id=${id}`);
      }
    });
  }

  test('a found item is handed back, and who did it is kept', async ({ as, db }, testInfo) => {
    const admin = await as(ADMIN);
    const title = uniqueTag(testInfo, 'E2E handed back');
    const made = await admin.post('/api/admin/lost-found', { data: { title } });
    expect(made.status(), await made.text()).toBe(201);
    const { id } = (await made.json()).item;
    try {
      const back = await admin.patch('/api/admin/lost-found', {
        data: { id, status: 'picked_up' },
      });
      expect(back.ok(), await back.text()).toBe(true);
      const { data } = await db
        .from('lost_found_items')
        .select('status, picked_up_by')
        .eq('id', id)
        .single()
        .throwOnError();
      expect(data).toEqual({ status: 'picked_up', picked_up_by: ADMIN.email });
    } finally {
      await db.from('lost_found_items').delete().eq('id', id);
    }
  });

  test('what a person pins and picks is theirs', async ({ as, db }, testInfo) => {
    await takeTurn('pins', async () => {
      const sop = await createSop(await as(ADMIN), { slug: uniqueSlug(testInfo, 'pin') });
      const person = await as(EVERY_PAGE);
      try {
        const tools = await person.put('/api/admin/tool-pins', {
          data: { hrefs: ['/admin/water', '/admin/sops'] },
        });
        expect(tools.ok(), await tools.text()).toBe(true);
        const pinned = async () =>
          (
            await db
              .from('admin_tool_pins')
              .select('tool_href')
              .eq('user_email', EVERY_PAGE.email)
              .order('sort_order')
              .throwOnError()
          ).data.map((pin) => pin.tool_href);
        expect(await pinned()).toEqual(['/admin/water', '/admin/sops']);
        // The new list replaces the old one, in its own order.
        await person.put('/api/admin/tool-pins', { data: { hrefs: ['/admin/sops'] } });
        expect(await pinned()).toEqual(['/admin/sops']);

        const pinnedSops = async (pin: boolean) =>
          (
            await (
              await person.put('/api/admin/sop-pins', { data: { sopId: sop.id, pinned: pin } })
            ).json()
          ).pins;
        expect(await pinnedSops(true)).toContain(sop.id);
        expect(await pinnedSops(false)).not.toContain(sop.id);

        const colour = await person.patch('/api/admin/staff-avatar', { data: { color: 'sage' } });
        expect(colour.ok(), await colour.text()).toBe(true);
        const { data: me } = await db
          .from('staff')
          .select('avatar_color')
          .eq('email', EVERY_PAGE.email)
          .single()
          .throwOnError();
        expect(me).toEqual({ avatar_color: 'sage' });
      } finally {
        await db.from('admin_tool_pins').delete().eq('user_email', EVERY_PAGE.email);
        await db.from('staff').update({ avatar_color: null }).eq('email', EVERY_PAGE.email);
        await db.from('sops').delete().eq('id', sop.id);
      }
    });
  });

  test('an ask for a shift can be taken back, by the person who asked', async ({
    as,
    db,
    seedShift,
  }) => {
    const shift = await seedShift();
    const sam = await as(STAFF);
    const asked = await sam.post('/api/admin/shift-requests', { data: { shiftId: shift.id } });
    expect(asked.ok(), await asked.text()).toBe(true);
    const requests = async () =>
      (await db.from('shift_requests').select('id').eq('shift_id', shift.id).throwOnError()).data;
    const [{ id }] = await requests();
    const url = `/api/admin/shift-requests?id=${id}`;
    expect((await (await as(STAFF_2)).delete(url)).status()).toBe(403);
    expect(await requests()).toHaveLength(1);
    expect((await sam.delete(url)).status()).toBe(200);
    expect(await requests()).toEqual([]);
  });

  test('an ask to change hours can be taken back, by the person who asked', async ({
    as,
    db,
    seedShift,
    staffId,
  }) => {
    const shift = await seedShift({ staff: [STAFF] });
    const { data: mine } = await db
      .from('shift_assignments')
      .select('id')
      .eq('shift_id', shift.id)
      .eq('staff_id', await staffId(STAFF))
      .single()
      .throwOnError();
    const sam = await as(STAFF);
    const asked = await sam.post('/api/admin/hours-change-requests', {
      data: { assignmentId: mine.id, startsAt: '10:15', endsAt: '11:00' },
    });
    expect(asked.status(), await asked.text()).toBe(201);
    const url = `/api/admin/hours-change-requests?id=${(await asked.json()).request.id}`;
    expect((await (await as(STAFF_2)).delete(url)).status()).toBe(403);
    expect((await sam.delete(url)).status()).toBe(200);
    const left = await db
      .from('hours_change_requests')
      .select('id')
      .eq('shift_id', shift.id)
      .throwOnError();
    expect(left.data).toEqual([]);
  });

  test('a person’s scheduling notes are theirs to change', async ({ as, db, staffId }) => {
    await takeTurn('preferences', async () => {
      const id = await staffId(EVERY_PAGE);
      const url = '/api/admin/staff-preferences';
      const change = { id, schedulingNotes: 'No Tuesdays' };
      try {
        expect((await (await as(STAFF)).patch(url, { data: change })).status()).toBe(403);
        const saved = await (await as(EVERY_PAGE)).patch(url, { data: change });
        expect(saved.ok(), await saved.text()).toBe(true);
        const { data } = await db
          .from('staff')
          .select('scheduling_notes')
          .eq('id', id)
          .single()
          .throwOnError();
        expect(data).toEqual({ scheduling_notes: 'No Tuesdays' });
      } finally {
        await db.from('staff').update({ scheduling_notes: null }).eq('id', id);
      }
    });
  });

  test('a manager says who is on call, and it stays', async ({ as, db, seedShift }) => {
    const shift = await seedShift({ staff: [STAFF] });
    const admin = await as(ADMIN);
    const answer = await admin.patch('/api/admin/shift-on-call', {
      data: { id: shift.id, staffId: null },
    });
    expect(answer.ok(), await answer.text()).toBe(true);
    const { data } = await db
      .from('shifts')
      .select('on_call_staff_id, on_call_manual')
      .eq('id', shift.id)
      .single()
      .throwOnError();
    // By hand, so the next sync leaves it alone.
    expect(data).toEqual({ on_call_staff_id: null, on_call_manual: true });
  });

  test('one week of a stipend is changed, and put back', async ({ as, db, staffId }) => {
    const { data: stipend } = await db
      .from('staff_stipends')
      .insert({
        staff_id: await staffId(STAFF_2),
        label: 'E2E one week',
        hours_per_week: 3,
        effective_from: '2020-01-06',
        effective_until: '2020-01-20',
      })
      .select('id')
      .single()
      .throwOnError();
    const admin = await as(ADMIN);
    const setWeek = (hours: number | null) =>
      admin.put('/api/admin/stipends', {
        data: { stipendId: stipend.id, weekStart: '2020-01-13', hours },
      });
    const weeks = async () =>
      (
        await db
          .from('stipend_overrides')
          .select('week_start, hours')
          .eq('stipend_id', stipend.id)
          .throwOnError()
      ).data;
    try {
      const set = await setWeek(0);
      expect(set.ok(), await set.text()).toBe(true);
      expect(await weeks()).toEqual([{ week_start: '2020-01-13', hours: 0 }]);
      expect((await setWeek(null)).ok()).toBe(true);
      expect(await weeks()).toEqual([]);
    } finally {
      await db.from('staff_stipends').delete().eq('id', stipend.id);
    }
  });

  test('a message, a checklist run and a newsletter draft can be deleted', async ({
    as,
    db,
  }, testInfo) => {
    const admin = await as(ADMIN);
    const title = uniqueTag(testInfo, 'E2E deleted');
    const posted = await admin.post('/api/admin/messages', {
      data: { title, bodyMd: 'Never mind', audienceRoles: ['admin'], email: false },
    });
    expect(posted.status(), await posted.text()).toBe(201);
    const messageId = (await posted.json()).message.id;
    expect((await admin.delete(`/api/admin/messages?id=${messageId}`)).status()).toBe(200);
    expect((await admin.get(`/api/admin/messages?id=${messageId}`)).status()).toBe(404);

    const sop = await createSop(admin, { slug: uniqueSlug(testInfo, 'run') });
    try {
      const started = await admin.post('/api/admin/sop-runs', {
        data: { sopId: sop.id, initialChecks: [{ itemIndex: 0 }] },
      });
      expect(started.status(), await started.text()).toBe(201);
      const runId = (await started.json()).run.id;
      expect((await admin.delete(`/api/admin/sop-runs?id=${runId}`)).status()).toBe(200);
      const runs = await db.from('sop_runs').select('id').eq('sop_id', sop.id).throwOnError();
      expect(runs.data).toEqual([]);
    } finally {
      await db.from('sops').delete().eq('id', sop.id);
    }

    const editor = await as(NEWSLETTER_EDITOR);
    const drafted = await editor.post('/api/admin/newsletters', { data: { name: title } });
    expect(drafted.status(), await drafted.text()).toBe(201);
    const issue = `/api/admin/newsletters/${(await drafted.json()).issue.id}`;
    expect((await editor.delete(issue)).status()).toBe(200);
    expect((await editor.get(issue)).status()).toBe(404);
  });

  test('a reaction and a reply go on a shift note, and off again', async ({ as, db }, testInfo) => {
    const sam = await as(STAFF);
    const noted = await sam.post('/api/admin/shift-notes', {
      data: { body: uniqueTag(testInfo, 'Quiet night') },
    });
    expect(noted.ok(), await noted.text()).toBe(true);
    const noteId = (await noted.json()).note.id;
    try {
      const other = await as(STAFF_2);
      const react = async () => {
        const answer = await other.post('/api/admin/shift-note-reactions', {
          data: { noteId, emoji: '👍' },
        });
        expect(answer.ok(), await answer.text()).toBe(true);
        const { data } = await db
          .from('shift_note_reactions')
          .select('author_email')
          .eq('note_id', noteId)
          .throwOnError();
        return data;
      };
      expect(await react()).toEqual([{ author_email: STAFF_2.email }]);
      expect(await react()).toEqual([]);

      const replied = await other.post('/api/admin/shift-note-replies', {
        data: { noteId, body: 'Same here' },
      });
      expect(replied.status(), await replied.text()).toBe(201);
      const reply = `/api/admin/shift-note-replies?id=${(await replied.json()).reply.id}`;
      expect((await sam.delete(reply)).status(), 'someone else’s').toBe(403);
      expect((await other.delete(reply)).status()).toBe(200);
      const left = await db
        .from('shift_note_replies')
        .select('id')
        .eq('note_id', noteId)
        .eq('kind', 'comment')
        .throwOnError();
      expect(left.data).toEqual([]);
    } finally {
      await db.from('shift_notes').delete().eq('id', noteId);
    }
  });

  test('a scheduled newsletter can be called off', async ({ as, db }, testInfo) => {
    const { data: issue } = await db
      .from('newsletters')
      .insert({
        campaign: uniqueSlug(testInfo, 'called-off'),
        content: {
          type: 'blocks',
          subject: 'Later',
          preview: '',
          background: 'clouds',
          blocks: [],
        },
        status: 'sending',
        send_after: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      })
      .select('id')
      .single()
      .throwOnError();
    try {
      const stopped = await (await as(ADMIN)).post(`/api/admin/newsletters/${issue.id}/cancel`, {
        data: {},
      });
      expect(stopped.ok(), await stopped.text()).toBe(true);
      const { data } = await db
        .from('newsletters')
        .select('status, send_after')
        .eq('id', issue.id)
        .single()
        .throwOnError();
      expect(data).toEqual({ status: 'draft', send_after: null });
    } finally {
      await db.from('newsletters').delete().eq('id', issue.id);
    }
  });

  test('a journey’s new words are saved, and an edit of an older copy is refused', async ({
    as,
    db,
  }, testInfo) => {
    const admin = await as(ADMIN);
    const id = uniqueSlug(testInfo, 'journey');
    const definition = (subject: string) => ({
      trigger: { type: 'mailing-list-joined', list: 'newsletter', sources: [] },
      steps: [
        {
          key: 'welcome',
          name: 'Welcome',
          timing: { anchor: 'trigger', offsetHours: 0 },
          sendImmediately: true,
          content: { type: 'blocks', subject, blocks: [{ type: 'heading', text: 'Hi' }] },
        },
      ],
    });
    try {
      const made = await admin.post('/api/admin/journeys', {
        data: { id, name: id, definition: definition('First words') },
      });
      expect(made.status(), await made.text()).toBe(201);
      const { data: before } = await db
        .from('journeys')
        .select('revision')
        .eq('id', id)
        .single()
        .throwOnError();
      const save = (subject: string) =>
        admin.put(`/api/admin/journeys/${id}`, {
          data: { definition: definition(subject), baseRevision: before.revision },
        });
      const saved = await save('Second words');
      expect(saved.ok(), await saved.text()).toBe(true);
      // Someone else's window, still on the first copy.
      expect((await save('Third words')).status()).toBe(409);
      const { data: after } = await db
        .from('journeys')
        .select('revision, definition')
        .eq('id', id)
        .single()
        .throwOnError();
      expect(after.revision).toBe(before.revision + 1);
      expect(after.definition.steps[0].content.subject).toBe('Second words');
    } finally {
      await db.from('journey_revisions').delete().eq('journey_id', id);
      await db.from('journeys').delete().eq('id', id);
    }
  });

  test('an email’s new words are saved, and are what it sends', async ({ as, db }, testInfo) => {
    await takeTurn('email words', async () => {
      const admin = await as(ADMIN);
      // No test reads this one's words.
      const key = 'hours-change-decision';
      const doc = (text: string) => ({
        subject: 'About your hours',
        content: { blocks: [{ type: 'heading', text }] },
      });
      const url = `/api/admin/email-templates/${key}`;
      try {
        const { revision } = await (await admin.get(url)).json();
        const saved = await admin.put(url, {
          data: { doc: doc('Your new hours'), baseRevision: revision },
        });
        expect(saved.ok(), await saved.text()).toBe(true);
        const after = await (await admin.get(url)).json();
        expect(after).toMatchObject({ revision: revision + 1, doc: doc('Your new hours') });
        const drawn = await admin.post(`${url}/preview`, { data: { doc: after.doc } });
        expect((await drawn.json()).html).toContain('Your new hours');

        const to = uniqueEmail(testInfo, 'test-send');
        const sent = await admin.post(`${url}/test-send`, { data: { to, doc: after.doc } });
        expect(sent.ok(), await sent.text()).toBe(true);
        const [email] = await emailsTo(to);
        expect(email.subject).toBe('[TEST] About your hours');
        expect(email.html).toContain('Your new hours');
      } finally {
        await db.from('email_template_revisions').delete().eq('key', key);
        await db.from('email_templates').delete().eq('key', key);
      }
    });
  });

  test('a setting is changed, and goes back to its default', async ({ as }) => {
    await takeTurn('setting', async () => {
      const admin = await as(ADMIN);
      // Read only while automatic suggestions are on, which no test turns on.
      const key = 'suggestions.autoSignals';
      const value = async () => {
        const { settings } = (await (await admin.get('/api/admin/settings')).json()) as {
          settings: { key: string; value: unknown; source: string }[];
        };
        const setting = settings.find((entry) => entry.key === key);
        return { value: setting?.value, source: setting?.source };
      };
      const before = await value();
      const saved = await admin.put('/api/admin/settings', { data: { key, value: ['question'] } });
      expect(saved.ok(), await saved.text()).toBe(true);
      try {
        expect(await value()).toMatchObject({ value: ['question'] });
      } finally {
        expect((await admin.delete(`/api/admin/settings?key=${key}`)).status()).toBe(200);
      }
      expect(await value()).toEqual({ ...before, source: 'default' });
    });
  });
});
