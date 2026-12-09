// Overtime and special-day pay on top of the hours rollup.

import { describe, expect, it } from 'vitest';
import { groupIntoPayPeriods, rollupHours, type WeekHours } from '../src/hours';
import type { ShiftAssignmentRow } from '../src/types';
import {
  applyPay,
  dayPayRulesOf,
  describePayRule,
  parseOvertimeAfterHours,
  parsePayRule,
  type PayRules,
  priceWeek,
  ruleRate,
  sumPay,
} from '../src/pay';
import { parseScheduleEventInput } from '../src/core-hours';

/** A Monday week from staffId -> { date: hours }, plus optional stipend hours. */
function week(
  weekStart: string,
  hours: Record<string, Record<string, number>>,
  stipendByStaff?: Record<string, number>
): WeekHours {
  const dates = new Set(Object.values(hours).flatMap((byDate) => Object.keys(byDate)));
  const days = [...dates].sort().map((date) => {
    const byStaff: Record<string, number> = {};
    for (const [id, byDate] of Object.entries(hours)) if (byDate[date]) byStaff[id] = byDate[date];
    return { date, byStaff, total: Object.values(byStaff).reduce((a, b) => a + b, 0) };
  });
  const byStaff: Record<string, number> = {};
  for (const day of days) {
    for (const [id, h] of Object.entries(day.byStaff)) byStaff[id] = (byStaff[id] ?? 0) + h;
  }
  for (const [id, h] of Object.entries(stipendByStaff ?? {})) byStaff[id] = (byStaff[id] ?? 0) + h;
  const total = Object.values(byStaff).reduce((a, b) => a + b, 0);
  return {
    weekStart,
    days,
    byStaff,
    total,
    founderShare: null,
    ...(stipendByStaff ? { stipendByStaff } : {}),
  };
}

function shiftOn(staffId: string, shiftDate: string, startsAt: string, endsAt: string) {
  return {
    shiftDate,
    assignment: {
      id: `${staffId}-${shiftDate}-${startsAt}`,
      shift_id: 'shift',
      staff_id: staffId,
      starts_at: startsAt,
      ends_at: endsAt,
    } as ShiftAssignmentRow,
  };
}

const NONE: PayRules = { overtime: null, days: {} };
const OT_40: PayRules = { overtime: { afterHours: 40, mode: 'multiplier', value: 1.5 }, days: {} };

describe('ruleRate', () => {
  it('multiplies, or sets a rate that never lowers pay, and keeps $0 at $0', () => {
    expect(ruleRate(20, { mode: 'multiplier', value: 1.5 })).toBe(30);
    expect(ruleRate(20, { mode: 'rate', value: 25 })).toBe(25);
    expect(ruleRate(30, { mode: 'rate', value: 25 })).toBe(30);
    expect(ruleRate(0, { mode: 'rate', value: 25 })).toBe(0);
    expect(ruleRate(0, { mode: 'multiplier', value: 2 })).toBe(0);
  });
});

describe('priceWeek', () => {
  it('prices plain hours at the base rate with no rules', () => {
    const pay = priceWeek(week('2026-12-07', { a: { '2026-12-07': 8 } }), { a: 20 }, NONE);
    expect(pay.byStaff.a).toEqual({ amount: 160, overtimeHours: 0, specialDayHours: 0, extra: 0 });
    expect(pay.total).toBe(160);
    expect(pay.byDate['2026-12-07']).toEqual({ a: 160 });
  });

  it('pays the hours past the weekly threshold as overtime, in date order', () => {
    // 5 × 9h = 45h: the last 5 (on Friday) are overtime.
    const days = Object.fromEntries(
      ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'].map((d) => [d, 9])
    );
    const pay = priceWeek(week('2026-12-07', { a: days }), { a: 20 }, OT_40);
    expect(pay.byStaff.a.overtimeHours).toBe(5);
    expect(pay.byStaff.a.amount).toBe(40 * 20 + 5 * 30);
    expect(pay.byStaff.a.extra).toBe(50);
    expect(pay.byDate['2026-12-11'].a).toBe(4 * 20 + 5 * 30);
    expect(pay.byDate['2026-12-10'].a).toBe(180);
  });

  it('pays a set overtime rate', () => {
    const rules: PayRules = { overtime: { afterHours: 10, mode: 'rate', value: 35 }, days: {} };
    const pay = priceWeek(week('2026-12-07', { a: { '2026-12-07': 12 } }), { a: 20 }, rules);
    expect(pay.byStaff.a.amount).toBe(10 * 20 + 2 * 35);
  });

  it('pays special-day hours at the day rule', () => {
    const rules: PayRules = {
      overtime: null,
      days: { '2026-12-25': [{ mode: 'multiplier', value: 2, title: 'Christmas' }] },
    };
    const pay = priceWeek(
      week('2026-12-21', { a: { '2026-12-24': 5, '2026-12-25': 6 } }),
      { a: 20 },
      rules
    );
    expect(pay.byStaff.a).toEqual({
      amount: 5 * 20 + 6 * 40,
      overtimeHours: 0,
      specialDayHours: 6,
      extra: 120,
    });
  });

  it('takes the higher rate, not both, when overtime lands on a special day', () => {
    const rules: PayRules = {
      overtime: { afterHours: 4, mode: 'multiplier', value: 1.5 },
      days: { '2026-12-25': [{ mode: 'multiplier', value: 2, title: 'Christmas' }] },
    };
    // Thu 4h (regular), Fri 4h on Christmas, all past the threshold: 2x beats 1.5x.
    const pay = priceWeek(
      week('2026-12-21', { a: { '2026-12-24': 4, '2026-12-25': 4 } }),
      { a: 20 },
      rules
    );
    expect(pay.byStaff.a.amount).toBe(4 * 20 + 4 * 40);
    expect(pay.byStaff.a.overtimeHours).toBe(4);
    expect(pay.byStaff.a.specialDayHours).toBe(4);
  });

  it('uses the higher of two special days on one date', () => {
    const rules: PayRules = {
      overtime: null,
      days: {
        '2026-12-25': [
          { mode: 'rate', value: 25, title: 'A' },
          { mode: 'multiplier', value: 1.5, title: 'B' },
        ],
      },
    };
    const pay = priceWeek(week('2026-12-21', { a: { '2026-12-25': 2 } }), { a: 20 }, rules);
    expect(pay.byStaff.a.amount).toBe(60);
  });

  it('pays stipend hours at the base rate, outside the overtime count', () => {
    const pay = priceWeek(
      week('2026-12-07', { a: { '2026-12-07': 39 } }, { a: 3 }),
      { a: 20 },
      OT_40
    );
    expect(pay.byStaff.a.overtimeHours).toBe(0);
    expect(pay.byStaff.a.amount).toBe(42 * 20);
    // Stipends have no date: the day keeps only its shift hours' pay.
    expect(pay.byDate['2026-12-07'].a).toBe(780);
  });

  it('pays a timed special day only for the hours inside it', () => {
    // Worked 10:00–21:00; the private event runs 18:00–22:00 at 2x.
    const [w] = rollupHours([shiftOn('a', '2026-12-09', '10:00:00', '21:00:00')], new Set());
    const rules: PayRules = {
      overtime: null,
      days: dayPayRulesOf([
        {
          date: '2026-12-09',
          title: 'Private event',
          startsAt: '18:00',
          endsAt: '22:00',
          pay: { mode: 'multiplier', value: 2 },
        },
      ]),
    };
    const pay = priceWeek(w, { a: 20 }, rules);
    expect(pay.byStaff.a.specialDayHours).toBe(3);
    expect(pay.byStaff.a.amount).toBe(8 * 20 + 3 * 40);
  });

  it('counts overtime in time order across a timed special day', () => {
    // 6h threshold. Worked 10:00–14:00 then 16:00–20:00 with 1.5x overtime;
    // the event pays $50 from 13:00 to 17:00.
    const [w] = rollupHours(
      [
        shiftOn('a', '2026-12-09', '16:00:00', '20:00:00'),
        shiftOn('a', '2026-12-09', '10:00:00', '14:00:00'),
      ],
      new Set()
    );
    const rules: PayRules = {
      overtime: { afterHours: 6, mode: 'multiplier', value: 1.5 },
      days: dayPayRulesOf([
        {
          date: '2026-12-09',
          title: 'Event',
          startsAt: '13:00',
          endsAt: '17:00',
          pay: { mode: 'rate', value: 50 },
        },
      ]),
    };
    const pay = priceWeek(w, { a: 20 }, rules);
    // 10–13 base (3h), 13–14 $50 (1h), 16–17 $50 (1h), then 17–18 base (1h) reaches 6h;
    // 18–20 is overtime at $30 (2h).
    expect(pay.byStaff.a.overtimeHours).toBe(2);
    expect(pay.byStaff.a.specialDayHours).toBe(2);
    expect(pay.byStaff.a.amount).toBe(3 * 20 + 2 * 50 + 1 * 20 + 2 * 30);
  });

  it('leaves founders at $0 and skips people whose rate is hidden', () => {
    const rules: PayRules = {
      overtime: { afterHours: 1, mode: 'rate', value: 50 },
      days: { '2026-12-07': [{ mode: 'rate', value: 40, title: 'Holiday' }] },
    };
    const pay = priceWeek(
      week('2026-12-07', { founder: { '2026-12-07': 10 }, hidden: { '2026-12-07': 4 } }),
      { founder: 0 },
      rules
    );
    expect(pay.byStaff.founder).toEqual({
      amount: 0,
      overtimeHours: 0,
      specialDayHours: 0,
      extra: 0,
    });
    expect(pay.byStaff.hidden).toBeUndefined();
    expect(pay.total).toBe(0);
  });
});

describe('pay periods', () => {
  it('sums the weeks of a period, each priced on its own threshold', () => {
    const weeks = applyPay(
      [
        week('2026-08-17', { a: { '2026-08-17': 45 } }),
        week('2026-08-24', { a: { '2026-08-24': 35 } }),
      ],
      { a: 20 },
      OT_40
    );
    const [period] = groupIntoPayPeriods(weeks);
    // 80h over two weeks: 5h overtime in the first, none in the second.
    expect(period.pay?.byStaff.a.overtimeHours).toBe(5);
    expect(period.pay?.total).toBe(45 * 20 + 5 * 10 + 35 * 20);
  });

  it('sumPay adds people and totals', () => {
    const sum = sumPay([
      { byStaff: { a: { amount: 10, overtimeHours: 1, specialDayHours: 0, extra: 2 } }, total: 10 },
      { byStaff: { a: { amount: 5, overtimeHours: 0, specialDayHours: 2, extra: 1 } }, total: 5 },
    ]);
    expect(sum).toEqual({
      byStaff: { a: { amount: 15, overtimeHours: 1, specialDayHours: 2, extra: 3 } },
      total: 15,
    });
  });
});

describe('parsing', () => {
  it('parses pay rules and rejects out-of-range values', () => {
    expect(parsePayRule(null)).toBeNull();
    expect(parsePayRule({ mode: 'multiplier', value: '1.5' })).toEqual({
      mode: 'multiplier',
      value: 1.5,
    });
    expect(parsePayRule({ mode: 'rate', value: 30 })).toEqual({ mode: 'rate', value: 30 });
    expect(parsePayRule({ mode: 'multiplier', value: 0.5 })).toMatch(/from 1 to 5/);
    expect(parsePayRule({ mode: 'rate', value: 0 })).toMatch(/more than \$0/);
    expect(parsePayRule({ mode: 'bonus', value: 2 })).toMatch(/mode/);
  });

  it('parses an overtime threshold', () => {
    expect(parseOvertimeAfterHours(40)).toBe(40);
    expect(parseOvertimeAfterHours('37.5')).toBe(37.5);
    expect(parseOvertimeAfterHours(0)).toBeNull();
    expect(parseOvertimeAfterHours(81)).toBeNull();
  });

  it('carries pay on a special day', () => {
    const event = parseScheduleEventInput({
      date: '2026-12-25',
      kind: 'label',
      title: 'Christmas',
      pay: { mode: 'multiplier', value: 2 },
    });
    expect(typeof event).not.toBe('string');
    if (typeof event === 'string') return;
    expect(event.pay).toEqual({ mode: 'multiplier', value: 2 });
    expect(
      dayPayRulesOf([
        { ...event, date: '2026-12-25' },
        { date: '2026-12-26', title: 'No pay', pay: null },
      ])
    ).toEqual({
      '2026-12-25': [
        { mode: 'multiplier', value: 2, title: 'Christmas', startsAt: null, endsAt: null },
      ],
    });
    expect(describePayRule({ mode: 'multiplier', value: 2 })).toBe('2x pay');
    expect(describePayRule({ mode: 'rate', value: 30 })).toBe('$30.00/h');
  });
});
