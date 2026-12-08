import { describe, expect, it } from 'vitest';
import { checkShiftCreate, replayAll, resolveRegulars } from './opening-hours';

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
    expect(outcome).toEqual({ ok: true, failed: 1, total: 3, firstError: 'nope' });
  });

  it('fails when nothing went', async () => {
    const outcome = await replayAll([step], async () => ({ status: 403, body: { error: 'no' } }));
    expect(outcome).toEqual({ ok: false, error: 'no' });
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
