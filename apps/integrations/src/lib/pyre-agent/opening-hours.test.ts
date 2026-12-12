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
  const row = (kind: string, steps: ApplyStep[]) =>
    ({
      kind,
      summary: 'A change',
      request: { steps, target: { label: 'Opening hours', href: '/admin/schedule/settings' } },
    }) as unknown as PyreAgentActionRow;
  const replay = async (kind: string, steps: ApplyStep[], statuses: number[]) => {
    const calls: ApplyStep[] = [];
    const outcome = await replayAction({} as never, row(kind, steps), async (step) => {
      calls.push(step);
      return { status: statuses.shift() ?? 200, body: { error: 'Not found' } };
    });
    return { outcome, paths: calls.map((c) => c.path) };
  };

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
      {} as never,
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
