import { describe, expect, it, vi } from 'vitest';
import type { PyreAgentActionRow } from '@/lib/db';
import { replayAction } from './actions';
import { checkShiftCreate, replayAll, resolveRegulars } from './opening-hours';
import type { ApplyStep } from './types';

describe('checkShiftCreate', () => {
  it('turns each shift into the board route call', () => {
    const checked = checkShiftCreate({
      shifts: [
        { date: '2099-01-07', label: 'Deep clean', startsAt: '09:00', endsAt: '12:00' },
        {
          date: '2099-01-08',
          label: 'Training',
          startsAt: '13:00',
          endsAt: '15:00',
          staffNeeded: 4,
        },
      ],
    });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.proposal.steps).toEqual([
      {
        method: 'POST',
        path: '/api/admin/shifts',
        body: {
          shiftDate: '2099-01-07',
          label: 'Deep clean',
          startsAt: '09:00',
          endsAt: '12:00',
          staffNeeded: 2,
          needsShiftLead: true,
          notes: null,
        },
      },
      expect.objectContaining({ body: expect.objectContaining({ staffNeeded: 4 }) }),
    ]);
    expect(checked.proposal.summary).toBe('2 new shifts');
  });

  it('refuses past dates, missing fields and over-long shifts', () => {
    expect(
      checkShiftCreate({
        shifts: [{ date: '2000-01-01', label: 'x', startsAt: '09:00', endsAt: '10:00' }],
      })
    ).toEqual({ ok: false, error: 'shifts[0]: that date is in the past' });
    expect(checkShiftCreate({ shifts: [{ date: '2099-01-01', label: 'x' }] }).ok).toBe(false);
    expect(
      checkShiftCreate({
        shifts: [{ date: '2099-01-01', label: 'x', startsAt: '08:00', endsAt: '18:00' }],
      }).ok
    ).toBe(false);
    expect(checkShiftCreate({ shifts: [] }).ok).toBe(false);
  });
});

describe('replayAll', () => {
  const step = { method: 'POST' as const, path: '/api/admin/shifts', body: {} };

  it('runs every call and counts the failures', async () => {
    const statuses = [201, 400, 201];
    const outcome = await replayAll([step, step, step], async () => ({
      status: statuses.shift() ?? 500,
      body: { error: 'nope' },
    }));
    expect(outcome).toEqual({
      ok: true,
      failed: 1,
      total: 3,
      firstError: 'nope',
      lastFailed: false,
    });
  });

  it('says when the last call failed', async () => {
    const statuses = [201, 404];
    const outcome = await replayAll([step, step], async () => ({
      status: statuses.shift() ?? 500,
      body: { error: 'gone' },
    }));
    expect(outcome).toEqual({
      ok: true,
      failed: 1,
      total: 2,
      firstError: 'gone',
      lastFailed: true,
    });
  });

  it('fails when nothing went', async () => {
    const outcome = await replayAll([step], async () => ({ status: 403, body: { error: 'no' } }));
    expect(outcome).toEqual({ ok: false, error: 'no' });
  });
});

describe('replayAction for opening hours and new shifts', () => {
  const hours = (n: number): ApplyStep[] =>
    Array.from({ length: n }, (_, i) => ({
      method: 'POST' as const,
      path: '/api/admin/opening-hours',
      body: i < n - 1 ? { action: 'create-event', skipSync: true } : { action: 'create-event' },
    }));
  const newShifts = (n: number): ApplyStep[] =>
    Array.from({ length: n }, () => ({
      method: 'POST' as const,
      path: '/api/admin/shifts',
      body: {},
    }));
  const row = (kind: string, steps: ApplyStep[], done?: number[]) =>
    ({
      id: 'action-1',
      kind,
      summary: 'A change',
      request: {
        steps,
        target: { label: 'Opening hours', href: '/admin/schedule/settings' },
        ...(done ? { done } : {}),
      },
    }) as unknown as PyreAgentActionRow;
  /** Records each progress write to pyre_agent_actions. */
  const fakeDb = () => {
    const writes: unknown[] = [];
    const db = {
      from: (table: string) => ({
        update: (values: { request: { done: number[] } }) => ({
          eq: async () => {
            expect(table).toBe('pyre_agent_actions');
            writes.push([...values.request.done]);
            return { error: null };
          },
        }),
      }),
    };
    return { db: db as never, writes };
  };
  const replay = async (kind: string, steps: ApplyStep[], statuses: number[], done?: number[]) => {
    const calls: ApplyStep[] = [];
    const { db, writes } = fakeDb();
    const outcome = await replayAction(db, row(kind, steps, done), async (step) => {
      calls.push(step);
      return { status: statuses.shift() ?? 200, body: { error: 'Not found' } };
    });
    return { outcome, paths: calls.map((c) => c.path), calls, writes };
  };

  it('records each call that goes, so a second Apply skips it', async () => {
    const first = await replay('opening_hours.change', hours(3), [200, 404, 200]);
    expect(first.writes).toEqual([[0], [0, 2]]);

    const again = await replay('schedule_shift.create', newShifts(3), [201], [0, 2]);
    expect(again.calls).toHaveLength(1);
    expect(again.outcome).toMatchObject({ ok: true, warning: null });
    expect(again.writes).toEqual([[0, 1, 2]]);
  });

  it('counts the calls that went before when the rest fail', async () => {
    const { outcome } = await replay('schedule_shift.create', newShifts(2), [400], [0]);
    expect(outcome).toMatchObject({ ok: true, warning: '1 of 2 could not be applied (Not found)' });
  });

  it('counts a call that throws as failed and runs the rest', async () => {
    const statuses = [201];
    const { db, writes } = fakeDb();
    let calls = 0;
    const outcome = await replayAction(db, row('schedule_shift.create', newShifts(2)), async () => {
      calls += 1;
      if (calls === 1) throw new Error('timed out');
      return { status: statuses.shift() ?? 200, body: {} };
    });
    expect(outcome).toMatchObject({ ok: true, warning: '1 of 2 could not be applied (timed out)' });
    expect(writes).toEqual([[1]]);
  });

  it('logs a re-plan that answers with an error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const statuses = [200, 404, 500];
    const { db } = fakeDb();
    const outcome = await replayAction(db, row('opening_hours.change', hours(2)), async () => ({
      status: statuses.shift() ?? 200,
      body: { error: 'Sync failed' },
    }));
    expect(outcome.ok).toBe(true);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('HTTP 500'), 'Sync failed');
    error.mockRestore();
  });

  it('re-plans the shifts once when the last call failed but an earlier one went', async () => {
    const { outcome, paths } = await replay('opening_hours.change', hours(2), [200, 404]);
    expect(outcome).toEqual({
      ok: true,
      label: 'Opening hours',
      href: '/admin/schedule/settings',
      warning: '1 of 2 could not be applied (Not found)',
    });
    expect(paths).toEqual([
      '/api/admin/opening-hours',
      '/api/admin/opening-hours',
      '/api/admin/sync-shifts',
    ]);
  });

  it('keeps the change applied when the re-plan throws', async () => {
    const statuses = [200, 404];
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const outcome = await replayAction(
      fakeDb().db,
      row('opening_hours.change', hours(2)),
      async (step) => {
        if (step.path === '/api/admin/sync-shifts') throw new Error('down');
        return { status: statuses.shift() ?? 200, body: { error: 'Not found' } };
      }
    );
    expect(outcome.ok).toBe(true);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('leaves the sync to the last call when it went', async () => {
    const { outcome, paths } = await replay('opening_hours.change', hours(2), [404, 200]);
    expect(outcome.ok).toBe(true);
    expect(paths).not.toContain('/api/admin/sync-shifts');
  });

  it('does not sync when nothing went', async () => {
    const { outcome, paths } = await replay('opening_hours.change', hours(2), [403, 403]);
    expect(outcome).toEqual({ ok: false, error: 'Not found' });
    expect(paths).not.toContain('/api/admin/sync-shifts');
  });

  it('does not sync after new shifts', async () => {
    const { outcome, paths } = await replay('schedule_shift.create', newShifts(2), [201, 400]);
    expect(outcome.ok).toBe(true);
    expect(paths).not.toContain('/api/admin/sync-shifts');
  });

  it('refuses a stored shift sync step', async () => {
    const steps = [{ method: 'POST' as const, path: '/api/admin/sync-shifts', body: {} }];
    const { outcome, paths } = await replay('opening_hours.change', steps, []);
    expect(outcome).toEqual({
      ok: false,
      error: 'This proposal is malformed and cannot be applied',
    });
    expect(paths).toEqual([]);
  });
});

describe('resolveRegulars', () => {
  const roster = [
    { id: 'a', name: 'Sarah Lee', email: 'sarah@example.com' },
    { id: 'b', name: 'Sam Park', email: null },
    { id: 'c', name: 'Sam Ortiz', email: null },
  ];

  it('takes full names, emails and unambiguous first names', () => {
    expect(resolveRegulars(roster, ['Sarah', 'sam park', 'sarah@example.com'])).toEqual({
      ok: true,
      ids: ['a', 'b'],
    });
  });

  it('refuses an ambiguous or unknown name', () => {
    expect(resolveRegulars(roster, ['Sam'])).toEqual({
      ok: false,
      error: '"Sam" could be Sam Park or Sam Ortiz; use the full name',
    });
    expect(resolveRegulars(roster, ['Omar']).ok).toBe(false);
  });
});
