// Changes to the live schedule from Pyre Agent: who is on a shift, decisions
// on the requests people make, and time off and preferences. Each is a
// proposal the person applies from the chat, replayed through the board's
// own routes as them, so a manager can do what a manager does on the board
// and everyone else only what the board lets them do for themselves.
//
// The agent is the mock Eve app (mock-server/eve.ts): a chat turn is scripted
// as tool calls, carried out through the app's real /api/agent/pyre. The API
// matrices call that route directly, as pyre-agents does. Everything else
// (the routes, the database, the change log) is the real thing.
//
// The browser flow runs on every device project; the matrices run once
// (desktop only).

import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ask, eve, expect, openChat, pyreOp, test } from './pyre-agent-helpers';
import { SCHEDULE_VIEWER, SCHEDULER, STAFF, STAFF_2 } from './roles';

test.describe.configure({ mode: 'parallel' });

const ACTIONS_API = '/api/admin/agent-actions';

async function crewOf(db: SupabaseClient, shiftId: string) {
  const { data, error } = await db
    .from('shift_assignments')
    .select('staff_id, starts_at, ends_at')
    .eq('shift_id', shiftId);
  expect(error).toBeNull();
  return (data ?? []) as Array<{ staff_id: string; starts_at: string; ends_at: string }>;
}

function proposalId(result: { status: number; body: Record<string, unknown> }): string {
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return (result.body.proposal as { id: string }).id;
}

test.describe('from the chat', () => {
  test.use({ storageState: SCHEDULER.storageState as string });

  test('a manager swaps who is on a shift, and only Apply changes it', async ({
    page,
    db,
    marker,
    seedShift,
    staffId,
  }) => {
    const since = new Date(Date.now() - 1000).toISOString();
    const shift = await seedShift({ staff: [STAFF] });
    await eve.script(marker, [
      {
        calls: [
          {
            tool: 'propose_shift_crew',
            input: {
              changes: [
                {
                  op: 'replace',
                  shiftId: shift.id,
                  person: STAFF.displayName,
                  with: STAFF_2.displayName,
                },
              ],
              rationale: 'Casey covers for Sam',
            },
          },
        ],
        answer: `The swap is ready to apply ${marker}.`,
      },
    ]);

    await openChat(page);
    await ask(
      page,
      `Put Casey on instead of Sam ${marker}`,
      `The swap is ready to apply ${marker}.`
    );
    const proposed = page.getByRole('region', { name: 'Proposed changes' });
    await expect(proposed).toContainText(
      `Replace ${STAFF.displayName} with ${STAFF_2.displayName}`
    );
    // Proposed, not done.
    expect((await crewOf(db, shift.id)).map((a) => a.staff_id)).toEqual([await staffId(STAFF)]);

    const applied = page.waitForResponse(
      (response) => response.url().includes(ACTIONS_API) && response.request().method() === 'POST'
    );
    await proposed.getByRole('button', { name: 'Apply' }).click();
    expect((await applied).status()).toBe(200);
    await expect(proposed).toContainText('Applied', { timeout: 30_000 });

    expect(await crewOf(db, shift.id)).toEqual([
      { staff_id: await staffId(STAFF_2), starts_at: '10:00:00', ends_at: '11:00:00' },
    ]);
    // Made by the person, through the board's route: the change log names them.
    const log = await db
      .from('schedule_changes')
      .select('action, actor_email')
      .eq('entity_type', 'assignment')
      .like('summary', `%${shift.label}%`)
      .gte('created_at', since);
    expect(log.error).toBeNull();
    expect(log.data).toHaveLength(2);
    expect(log.data).toEqual(
      expect.arrayContaining([
        { action: 'create', actor_email: SCHEDULER.email },
        { action: 'delete', actor_email: SCHEDULER.email },
      ])
    );
  });
});

test.describe('who may change what', { tag: DESKTOP_ONLY_TAG }, () => {
  test('a manager changes hours and duties, and decides requests', async ({
    as,
    db,
    request,
    marker,
    seedShift,
    staffId,
  }) => {
    const shift = await seedShift({ staff: [STAFF], startsAt: '10:00', endsAt: '14:00' });
    const manager = await as(SCHEDULER);
    const apply = async (id: string) => {
      const response = await manager.post(ACTIONS_API, { data: { id, action: 'apply' } });
      expect(response.status(), await response.text()).toBe(200);
      return ((await response.json()) as { action: { status: string; error: string | null } })
        .action;
    };

    // Their hours on the shift.
    const retimed = await pyreOp(
      request,
      SCHEDULER.email,
      'propose',
      {
        kind: 'schedule_crew.change',
        changes: [{ op: 'update', shiftId: shift.id, person: STAFF.displayName, endsAt: '13:00' }],
        rationale: 'Sam leaves at one',
      },
      `${marker}-crew`
    );
    expect(await apply(proposalId(retimed))).toMatchObject({ status: 'applied', error: null });
    expect(await crewOf(db, shift.id)).toEqual([
      { staff_id: await staffId(STAFF), starts_at: '10:00:00', ends_at: '13:00:00' },
    ]);

    // A request to work the shift, and a request to stay later on it.
    const asked = await db
      .from('shift_requests')
      .insert({ shift_id: shift.id, staff_id: await staffId(STAFF_2) })
      .select('id')
      .single();
    expect(asked.error).toBeNull();
    const later = await db
      .from('hours_change_requests')
      .insert({
        assignment_id: shift.assignments[STAFF.email],
        shift_id: shift.id,
        staff_id: await staffId(STAFF),
        from_starts_at: '10:00',
        from_ends_at: '13:00',
        requested_starts_at: '10:00',
        requested_ends_at: '13:30',
      })
      .select('id')
      .single();
    expect(later.error).toBeNull();
    const requestId = (asked.data as { id: string }).id;
    const hoursId = (later.data as { id: string }).id;

    const decided = await pyreOp(
      request,
      SCHEDULER.email,
      'propose',
      {
        kind: 'schedule_request.decide',
        decisions: [
          { type: 'shift', id: requestId, action: 'approve' },
          { type: 'hours', id: hoursId, action: 'deny', note: `Not this week ${marker}` },
        ],
        rationale: 'Clear the requests',
      },
      `${marker}-requests`
    );
    expect(decided.body.proposal).toMatchObject({ summary: '2 schedule request decisions' });
    expect(await apply(proposalId(decided))).toMatchObject({ status: 'applied', error: null });

    const requests = await db
      .from('shift_requests')
      .select('status, decided_by')
      .eq('id', requestId)
      .single();
    expect(requests.data).toEqual({ status: 'approved', decided_by: SCHEDULER.email });
    const hours = await db
      .from('hours_change_requests')
      .select('status, decided_by, decision_note')
      .eq('id', hoursId)
      .single();
    expect(hours.data).toEqual({
      status: 'denied',
      decided_by: SCHEDULER.email,
      decision_note: `Not this week ${marker}`,
    });
    expect((await crewOf(db, shift.id)).map((a) => a.staff_id).sort()).toEqual(
      [await staffId(STAFF), await staffId(STAFF_2)].sort()
    );

    // Decided once: the same decision cannot be proposed again.
    const again = await pyreOp(
      request,
      SCHEDULER.email,
      'propose',
      {
        kind: 'schedule_request.decide',
        decisions: [{ type: 'shift', id: requestId, action: 'deny' }],
        rationale: 'Again',
      },
      `${marker}-requests`
    );
    expect(again.status).toBe(422);
    expect(String(again.body.error)).toContain('already approved');
  });

  test('someone who does not manage the schedule acts only for themselves', async ({
    as,
    db,
    request,
    marker,
    seedShift,
    staffId,
    dayOf,
  }) => {
    const viewer = SCHEDULE_VIEWER.email;
    const viewerId = await staffId(SCHEDULE_VIEWER);
    const session = `${marker}-viewer`;
    const shift = await seedShift({ staff: [STAFF] });
    const client = await as(SCHEDULE_VIEWER);
    const apply = async (id: string) => {
      const response = await client.post(ACTIONS_API, { data: { id, action: 'apply' } });
      expect(response.status(), await response.text()).toBe(200);
    };
    const before = await db
      .from('staff')
      .select('target_hours_per_week, scheduling_notes')
      .eq('id', viewerId)
      .single();
    expect(before.error).toBeNull();

    try {
      // Not the crew, and not other people's requests or time off.
      const crew = await pyreOp(
        request,
        viewer,
        'propose',
        {
          kind: 'schedule_crew.change',
          changes: [{ op: 'remove', shiftId: shift.id, person: STAFF.displayName }],
          rationale: 'x',
        },
        session
      );
      expect(crew.status).toBe(403);
      const asked = await db
        .from('shift_requests')
        .insert({ shift_id: shift.id, staff_id: await staffId(STAFF_2) })
        .select('id')
        .single();
      expect(asked.error).toBeNull();
      for (const input of [
        {
          kind: 'schedule_request.decide',
          decisions: [{ type: 'shift', id: (asked.data as { id: string }).id, action: 'approve' }],
        },
        {
          kind: 'schedule_availability.change',
          changes: [{ op: 'addTimeOff', person: STAFF.displayName, startDate: dayOf(2) }],
        },
      ]) {
        const refused = await pyreOp(
          request,
          viewer,
          'propose',
          { ...input, rationale: 'x' },
          session
        );
        expect(refused.status, input.kind).toBe(422);
      }

      // An open sub is anyone's to take: they come on, the requester comes off.
      const sub = await db
        .from('sub_requests')
        .insert({
          shift_id: shift.id,
          requester_staff_id: await staffId(STAFF),
          starts_at: shift.startsAt,
          ends_at: shift.endsAt,
        })
        .select('id')
        .single();
      expect(sub.error).toBeNull();
      const subId = (sub.data as { id: string }).id;
      const claim = await pyreOp(
        request,
        viewer,
        'propose',
        {
          kind: 'schedule_request.decide',
          decisions: [{ type: 'sub', id: subId, action: 'claim' }],
          rationale: 'Vic takes it',
        },
        session
      );
      await apply(proposalId(claim));
      expect((await crewOf(db, shift.id)).map((a) => a.staff_id)).toEqual([viewerId]);
      const claimed = await db
        .from('sub_requests')
        .select('status, claimed_by_staff_id')
        .eq('id', subId)
        .single();
      expect(claimed.data).toEqual({ status: 'claimed', claimed_by_staff_id: viewerId });

      // Their own time off and preferences.
      const note = `Away ${marker}`;
      const own = await pyreOp(
        request,
        viewer,
        'propose',
        {
          kind: 'schedule_availability.change',
          changes: [
            { op: 'addTimeOff', startDate: dayOf(3), endDate: dayOf(4), note },
            { op: 'setPreferences', targetHours: 12.5, schedulingNotes: note },
          ],
          rationale: 'A trip, and fewer hours',
        },
        session
      );
      expect(own.body.proposal).toMatchObject({ summary: '2 time off and preference changes' });
      await apply(proposalId(own));
      const timeOff = await db
        .from('time_off')
        .select('id, staff_id, kind, start_date, end_date, starts_at, created_by')
        .eq('note', note);
      expect(timeOff.error).toBeNull();
      expect(timeOff.data).toEqual([
        {
          id: expect.any(String),
          staff_id: viewerId,
          kind: 'range',
          start_date: dayOf(3),
          end_date: dayOf(4),
          starts_at: null,
          created_by: 'staff',
        },
      ]);
      const prefs = await db
        .from('staff')
        .select('target_hours_per_week, scheduling_notes')
        .eq('id', viewerId)
        .single();
      expect(prefs.data).toEqual({ target_hours_per_week: 12.5, scheduling_notes: note });

      // And taking it back.
      const entryId = (timeOff.data as { id: string }[])[0].id;
      const removed = await pyreOp(
        request,
        viewer,
        'propose',
        {
          kind: 'schedule_availability.change',
          changes: [{ op: 'removeTimeOff', id: entryId }],
          rationale: 'Trip is off',
        },
        session
      );
      await apply(proposalId(removed));
      const gone = await db.from('time_off').select('id').eq('id', entryId);
      expect(gone.data).toEqual([]);
    } finally {
      expect((await db.from('time_off').delete().like('note', `%${marker}%`)).error).toBeNull();
      expect(
        (
          await db
            .from('staff')
            .update(before.data as Record<string, unknown>)
            .eq('id', viewerId)
        ).error
      ).toBeNull();
    }
  });
});
