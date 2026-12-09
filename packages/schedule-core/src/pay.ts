// Overtime and special-day pay: prices the Mon–Sun hours rollup (hours.ts,
// with stipends folded in by stipends.ts) at each person's rate, raised on
// the days a special day with a pay rule lands on and for the hours past the
// weekly overtime threshold. Pure functions, pinned down in pay.test.ts.
//
// The rules, in one place:
//   * A rule is a multiplier of the person's own rate (1.5 = time and a
//     half) or a set hourly rate. A set rate never lowers anyone's pay, and
//     a 0 rate (founders draw no wage) stays 0 under any rule.
//   * Overtime counts every hour in the week, in date order, with stipend
//     hours last (they have no date): hours past `afterHours` are overtime.
//   * An hour that is both overtime and on a special day is paid the higher
//     of the two rates, never both stacked. Two special days on one date:
//     the higher wins.

import type { WeekHours } from './hours';

export const PAY_MODES = ['multiplier', 'rate'] as const;
export type PayMode = (typeof PAY_MODES)[number];

/** Extra pay: a multiplier of each person's rate, or a set hourly rate. */
export interface PayRule {
  mode: PayMode;
  value: number;
}

export interface OvertimeRule extends PayRule {
  /** Hours in a Monday–Sunday week after which hours are overtime. */
  afterHours: number;
}

/** A special day's pay rule on one date, with its name for display. */
export interface DayPayRule extends PayRule {
  title: string;
}

/** Date (YYYY-MM-DD) -> the pay rules of the special days on it. */
export type DayPayRules = Record<string, DayPayRule[]>;

export const MIN_PAY_MULTIPLIER = 1;
export const MAX_PAY_MULTIPLIER = 5;
export const MAX_PAY_RATE = 9999.99;
export const DEFAULT_OVERTIME_AFTER_HOURS = 40;
export const MAX_OVERTIME_AFTER_HOURS = 80;

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** The hourly rate a rule pays someone whose own rate is `base`. */
export function ruleRate(base: number, rule: PayRule): number {
  if (base <= 0) return 0;
  return rule.mode === 'multiplier' ? base * rule.value : Math.max(base, rule.value);
}

/** "1.5x" or "$30/h". */
export function describePayRule(rule: PayRule): string {
  return rule.mode === 'multiplier'
    ? `${Number(rule.value.toFixed(2))}x pay`
    : `$${rule.value.toFixed(2)}/h`;
}

/** A pay rule from an API body ({ mode, value } or null), or the error to show. */
export function parsePayRule(raw: unknown, field = 'pay'): PayRule | null | string {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'object') return `${field} must be { mode, value } or null`;
  const r = raw as Record<string, unknown>;
  if (r.mode !== 'multiplier' && r.mode !== 'rate') {
    return `${field}.mode must be 'multiplier' or 'rate'`;
  }
  const value = typeof r.value === 'string' ? Number(r.value) : r.value;
  if (typeof value !== 'number' || !Number.isFinite(value)) return `${field}.value must be a number`;
  if (r.mode === 'multiplier' && (value < MIN_PAY_MULTIPLIER || value > MAX_PAY_MULTIPLIER)) {
    return `${field} multiplier must be from ${MIN_PAY_MULTIPLIER} to ${MAX_PAY_MULTIPLIER}`;
  }
  if (r.mode === 'rate' && (value <= 0 || value > MAX_PAY_RATE)) {
    return `${field} rate must be more than $0 and at most $${MAX_PAY_RATE}`;
  }
  return { mode: r.mode, value: round2(value) };
}

/** An overtime threshold if it's a number of hours in range (tenth-hour steps), else null. */
export function parseOvertimeAfterHours(raw: unknown): number | null {
  const n = typeof raw === 'string' ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  if (n <= 0 || n > MAX_OVERTIME_AFTER_HOURS) return null;
  return Math.round(n * 10) / 10;
}

/** Special days (expanded to the dates they land on) -> their pay rules by date. */
export function dayPayRulesOf(
  events: Array<{ date: string; title: string; pay?: PayRule | null }>
): DayPayRules {
  const out: DayPayRules = {};
  for (const event of events) {
    if (!event.pay) continue;
    out[event.date] = [...(out[event.date] ?? []), { ...event.pay, title: event.title }];
  }
  return out;
}

/** One person's pay for one week (or, summed, a pay period). */
export interface StaffPay {
  amount: number;
  /** Hours past the weekly overtime threshold (people with a 0 rate never have any). */
  overtimeHours: number;
  /** Hours on special days whose pay rule raised this person's rate. */
  specialDayHours: number;
  /** What the extra pay added over hours × the person's own rate. */
  extra: number;
}

export interface PeriodPay {
  byStaff: Record<string, StaffPay>;
  total: number;
}

export interface WeekPay extends PeriodPay {
  /** Date -> staffId -> amount for that day's shift hours (stipends have no date). */
  byDate: Record<string, Record<string, number>>;
}

export interface PayRules {
  overtime: OvertimeRule | null;
  days: DayPayRules;
}

/**
 * Price one week. Staff with no known rate (redacted for this viewer) are
 * left out of byStaff, byDate and the total, as amountsDue() does.
 */
export function priceWeek(
  week: WeekHours,
  rates: Record<string, number>,
  rules: PayRules
): WeekPay {
  const byStaff: Record<string, StaffPay> = {};
  const byDate: Record<string, Record<string, number>> = {};
  const overtime = rules.overtime;
  const days = [...week.days].sort((a, b) => a.date.localeCompare(b.date));

  for (const staffId of Object.keys(week.byStaff)) {
    const base = rates[staffId];
    if (base === undefined) continue;
    const otRate = overtime ? ruleRate(base, overtime) : base;
    let worked = 0;
    const pay: StaffPay = { amount: 0, overtimeHours: 0, specialDayHours: 0, extra: 0 };

    // Hours past the threshold out of the next `hours`, given `worked` so far.
    const overtimeOf = (hours: number): number =>
      overtime
        ? Math.max(0, worked + hours - overtime.afterHours) -
          Math.max(0, worked - overtime.afterHours)
        : 0;

    const add = (hours: number, dayRate: number): number => {
      const ot = overtimeOf(hours);
      worked += hours;
      const amount = (hours - ot) * dayRate + ot * Math.max(dayRate, otRate);
      if (base > 0) pay.overtimeHours += ot;
      pay.amount += amount;
      pay.extra += amount - hours * base;
      return amount;
    };

    for (const day of days) {
      const hours = day.byStaff[staffId] ?? 0;
      if (hours <= 0) continue;
      const dayRate = Math.max(
        base,
        ...(rules.days[day.date] ?? []).map((rule) => ruleRate(base, rule))
      );
      if (dayRate > base) pay.specialDayHours += hours;
      const amount = add(hours, dayRate);
      byDate[day.date] = { ...byDate[day.date], [staffId]: round2(amount) };
    }
    const stipend = week.stipendByStaff?.[staffId] ?? 0;
    if (stipend > 0) add(stipend, base);

    byStaff[staffId] = {
      amount: round2(pay.amount),
      overtimeHours: pay.overtimeHours,
      specialDayHours: pay.specialDayHours,
      extra: round2(pay.extra),
    };
  }

  const total = round2(Object.values(byStaff).reduce((sum, p) => sum + p.amount, 0));
  return { byStaff, byDate, total };
}

/** Sum week (or period) pays into one, per person and in total. */
export function sumPay(pays: PeriodPay[]): PeriodPay {
  const byStaff: Record<string, StaffPay> = {};
  for (const pay of pays) {
    for (const [staffId, p] of Object.entries(pay.byStaff)) {
      const sum = (byStaff[staffId] ??= {
        amount: 0,
        overtimeHours: 0,
        specialDayHours: 0,
        extra: 0,
      });
      sum.amount = round2(sum.amount + p.amount);
      sum.overtimeHours += p.overtimeHours;
      sum.specialDayHours += p.specialDayHours;
      sum.extra = round2(sum.extra + p.extra);
    }
  }
  const total = round2(Object.values(byStaff).reduce((sum, p) => sum + p.amount, 0));
  return { byStaff, total };
}

/** Amounts only (staffId -> dollars), the shape amountsDue() returns. */
export function amountsOf(pay: PeriodPay): { byStaff: Record<string, number>; total: number } {
  return {
    byStaff: Object.fromEntries(Object.entries(pay.byStaff).map(([id, p]) => [id, p.amount])),
    total: pay.total,
  };
}

/** Price every week of a rollup: each week gains `pay` (inputs not mutated). */
export function applyPay(
  weeks: WeekHours[],
  rates: Record<string, number>,
  rules: PayRules
): WeekHours[] {
  return weeks.map((week) => ({ ...week, pay: priceWeek(week, rates, rules) }));
}
