// Core hours and one-off schedule events: the opening hours the admins set on
// /admin/schedule/opening-hours, expanded day by day into the open spans the
// shift sync covers. Each span becomes a CoverageEvent like a Momence session,
// so the sync's lead, shutdown buffer, merging, splitting and staffing rules
// all apply unchanged (windows.ts). Pure functions — the DB reads live in
// apps/integrations lib/schedule/core-hours.ts.
//
//   * A core hours row is one open span on one weekday, optionally bounded by
//     the dates it applies between.
//   * An 'open' event adds a span on its date.
//   * A 'closed' event removes core hours on its date (all day without
//     times). It never removes an 'open' event or a Momence booking.

import { dayOfWeek, minutesToTime, timeToMinutes } from './availability';
import { DOW_LABELS } from './constants';
import { addDays } from './hours';
import { describePayRule, type PayRule, parsePayRule } from './pay';
import type { CoverageEvent } from './windows';

export interface CoreHoursRule {
  id: string;
  /** 0 = Sunday .. 6 = Saturday. */
  dayOfWeek: number;
  /** HH:MM, local wall-clock. */
  opensAt: string;
  closesAt: string;
  label: string | null;
  /** Inclusive YYYY-MM-DD bounds; null = open-ended. */
  startsOn: string | null;
  endsOn: string | null;
  notes: string | null;
}

/**
 * open adds hours that day; closed takes core hours (and the slots it mostly
 * covers) away; label only marks the day on the schedule ("Payday").
 */
export type ScheduleEventKind = 'open' | 'closed' | 'label';

/** The palette a special day can be drawn in (schedule_events.color). */
export const SCHEDULE_EVENT_COLORS = ['gold', 'sage', 'red', 'blue', 'purple', 'gray'] as const;
export type ScheduleEventColor = (typeof SCHEDULE_EVENT_COLORS)[number];

export const REPEAT_UNITS = ['week', 'month', 'year'] as const;
export type RepeatUnit = (typeof REPEAT_UNITS)[number];

/** What a repeat landing on a weekend or bank holiday does (as paydays always have). */
export type BusinessDayRule = 'before' | 'after' | 'none';

/** How a special day repeats from its date (repeats.ts expands it). */
export interface EventRepeat {
  unit: RepeatUnit;
  /** Every this many weeks / months / years. */
  every: number;
  /** Monthly only: days of the month, 31 = the last day; empty = the start date's day. */
  daysOfMonth: number[];
  /** Last date it can land on (inclusive); null = no end. */
  until: string | null;
  businessDayRule: BusinessDayRule;
}

export interface ScheduleEvent {
  id: string;
  /** The day it happens; for a repeating one, the first day (or, expanded, each day). */
  date: string;
  kind: ScheduleEventKind;
  /** Both null = all day (closures and labels only). */
  startsAt: string | null;
  endsAt: string | null;
  title: string;
  /** 'open' events only: head count over the staffing rules. */
  staffNeeded: number | null;
  notes: string | null;
  /** Null = the kind's own color (gold open, red closed, gray label). */
  color?: ScheduleEventColor | null;
  /** Null = this date only. */
  repeat?: EventRepeat | null;
  /** Extra pay for hours worked inside it (its times, or all day without), pay.ts; null = normal pay. */
  pay?: PayRule | null;
}

/** What a core hours span is called in shift notes when it has no label. */
export const DEFAULT_CORE_HOURS_TITLE = 'Open hours';

/** Planning horizon bounds (schedule_settings.planning_horizon_days). */
export const DEFAULT_PLANNING_HORIZON_DAYS = 56;
export const MIN_PLANNING_HORIZON_DAYS = 21;
export const MAX_PLANNING_HORIZON_DAYS = 90;

export function isValidPlanningHorizonDays(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_PLANNING_HORIZON_DAYS &&
    value <= MAX_PLANNING_HORIZON_DAYS
  );
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const DAY_MIN = 24 * 60;

interface Span {
  startMin: number;
  endMin: number;
}

/** Remove `cut` from every span, keeping the pieces either side. */
function subtract(spans: Span[], cut: Span): Span[] {
  const out: Span[] = [];
  for (const span of spans) {
    if (cut.endMin <= span.startMin || cut.startMin >= span.endMin) {
      out.push(span);
      continue;
    }
    if (cut.startMin > span.startMin) out.push({ startMin: span.startMin, endMin: cut.startMin });
    if (cut.endMin < span.endMin) out.push({ startMin: cut.endMin, endMin: span.endMin });
  }
  return out;
}

/** True when a rule applies on a date (its weekday, inside its bounds). */
export function coreHoursApplyOn(rule: CoreHoursRule, date: string): boolean {
  if (dayOfWeek(date) !== rule.dayOfWeek) return false;
  if (rule.startsOn && date < rule.startsOn) return false;
  if (rule.endsOn && date > rule.endsOn) return false;
  return true;
}

/**
 * Every open span from `from` to `to` (inclusive dates) as coverage events.
 * Ids are unique per occurrence (`<row id>@<date>#<piece>`), so the window
 * derivation never drops one as a duplicate and the sync planner matches the
 * same shift run after run.
 */
export function expandOpenHours(
  rules: CoreHoursRule[],
  events: ScheduleEvent[],
  from: string,
  to: string
): CoverageEvent[] {
  const out: CoverageEvent[] = [];
  const eventsByDate = new Map<string, ScheduleEvent[]>();
  for (const event of events) {
    if (event.date < from || event.date > to) continue;
    const list = eventsByDate.get(event.date) ?? [];
    list.push(event);
    eventsByDate.set(event.date, list);
  }

  for (let date = from; date <= to; date = addDays(date, 1)) {
    const dayEvents = eventsByDate.get(date) ?? [];
    const closures = dayEvents.filter((e) => e.kind === 'closed');
    const allDayClosed = closures.some((e) => e.startsAt === null);

    if (!allDayClosed) {
      for (const rule of rules) {
        if (!coreHoursApplyOn(rule, date)) continue;
        let spans: Span[] = [
          { startMin: timeToMinutes(rule.opensAt), endMin: timeToMinutes(rule.closesAt) },
        ];
        for (const closure of closures) {
          if (closure.startsAt === null || closure.endsAt === null) continue;
          spans = subtract(spans, {
            startMin: timeToMinutes(closure.startsAt),
            endMin: timeToMinutes(closure.endsAt),
          });
        }
        spans.forEach((span, piece) => {
          if (span.endMin <= span.startMin) return;
          out.push({
            kind: 'hours',
            id: `${rule.id}@${date}#${piece}`,
            title: rule.label?.trim() || DEFAULT_CORE_HOURS_TITLE,
            date,
            startMin: span.startMin,
            endMin: Math.min(span.endMin, DAY_MIN),
            tags: [],
          });
        });
      }
    }

    for (const event of dayEvents) {
      if (event.kind !== 'open' || event.startsAt === null || event.endsAt === null) continue;
      const startMin = timeToMinutes(event.startsAt);
      const endMin = timeToMinutes(event.endsAt);
      if (endMin <= startMin) continue;
      out.push({
        kind: 'event',
        id: `${event.id}@${date}#0`,
        title: event.title,
        date,
        startMin,
        endMin,
        tags: [],
        ...(event.staffNeeded !== null ? { staffNeeded: event.staffNeeded } : {}),
      });
    }
  }
  return out;
}

/** "Wed 4:00pm–8:00pm" style, for lists and agent summaries. */
export function formatClock(time: string): string {
  const minutes = timeToMinutes(time);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const suffix = h < 12 || h === 24 ? 'am' : 'pm';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${hour}${suffix}` : `${hour}:${String(m).padStart(2, '0')}${suffix}`;
}

export function describeCoreHours(rule: CoreHoursRule): string {
  const bounds =
    rule.startsOn && rule.endsOn
      ? ` (${rule.startsOn} to ${rule.endsOn})`
      : rule.startsOn
        ? ` (from ${rule.startsOn})`
        : rule.endsOn
          ? ` (until ${rule.endsOn})`
          : '';
  const label = rule.label ? ` · ${rule.label}` : '';
  return `${DOW_LABELS[rule.dayOfWeek]} ${formatClock(rule.opensAt)}–${formatClock(rule.closesAt)}${label}${bounds}`;
}

const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function ordinal(n: number): string {
  if (n >= 31) return 'last day';
  const suffix = n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th';
  return `${n}${suffix}`;
}

/** "every 2 weeks from 2026-12-11", "monthly on the 15th and last day", "yearly on Dec 25". */
export function describeRepeat(event: Pick<ScheduleEvent, 'date' | 'repeat'>): string | null {
  const r = event.repeat;
  if (!r) return null;
  const every = (unit: string) => (r.every === 1 ? `every ${unit}` : `every ${r.every} ${unit}s`);
  let text: string;
  if (r.unit === 'week') {
    text = `${every('week')} from ${event.date}`;
  } else if (r.unit === 'month') {
    const days = r.daysOfMonth.length ? r.daysOfMonth : [Number(event.date.slice(8))];
    const on = `on the ${days.map(ordinal).join(' and ')}`;
    text = r.every === 1 ? `monthly ${on}` : `${every('month')} ${on}`;
  } else {
    const on = `on ${MONTH_NAMES[Number(event.date.slice(5, 7)) - 1]} ${Number(event.date.slice(8))}`;
    text = r.every === 1 ? `yearly ${on}` : `${every('year')} ${on}`;
  }
  if (r.businessDayRule !== 'none') {
    text += `, moved to the business day ${r.businessDayRule} a weekend or bank holiday`;
  }
  if (r.until) text += `, until ${r.until}`;
  return text;
}

export function describeScheduleEvent(event: ScheduleEvent): string {
  const when =
    event.startsAt && event.endsAt
      ? `${formatClock(event.startsAt)}–${formatClock(event.endsAt)}`
      : 'all day';
  const verb = event.kind === 'open' ? 'Open' : event.kind === 'closed' ? 'Closed' : 'Label';
  const staff =
    event.kind === 'open' && event.staffNeeded !== null ? `, needs ${event.staffNeeded}` : '';
  const pay = event.pay ? `, pays ${describePayRule(event.pay)}` : '';
  const repeat = describeRepeat(event);
  return repeat
    ? `${verb} ${when}: ${event.title}${staff}${pay} (repeats ${repeat})`
    : `${event.date} ${verb} ${when}: ${event.title}${staff}${pay}`;
}

// --- Parsing (shared by the API routes and the agent proposals) ---

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function optionalText(value: unknown, field: string, max: number): string | null | Error {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return new Error(`${field} must be text`);
  const text = value.trim();
  if (text.length > max) return new Error(`${field} must be ${max} characters or fewer`);
  return text || null;
}

function optionalDate(value: unknown, field: string): string | null | Error {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string' && DATE_RE.test(value)) return value;
  return new Error(`${field} must be a YYYY-MM-DD date`);
}

/** HH:MM (seconds dropped), or null for not-a-time. */
export function normalizeTime(value: unknown): string | null {
  const text = str(value);
  if (!TIME_RE.test(text)) return null;
  return text.slice(0, 5);
}

/** Parse a weekday as 0–6 or a name ("Wed", "wednesday"). */
export function parseDayOfWeek(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) && value >= 0 && value <= 6 ? value : null;
  const text = str(value).toLowerCase();
  if (/^[0-6]$/.test(text)) return Number(text);
  const index = DOW_LABELS.findIndex((d) => text.startsWith(d.toLowerCase()));
  return index >= 0 && text.length >= 3 ? index : null;
}

/** A core hours row from an API body (camelCase), or the error to show. */
export function parseCoreHoursInput(
  raw: unknown
): Omit<CoreHoursRule, 'id'> | string {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const day = parseDayOfWeek(body.dayOfWeek);
  if (day === null) return 'dayOfWeek must be 0 (Sunday) to 6 (Saturday) or a day name';
  const opensAt = normalizeTime(body.opensAt);
  const closesAt = normalizeTime(body.closesAt);
  if (!opensAt || !closesAt) return 'opensAt and closesAt must be times as HH:MM (24-hour)';
  if (timeToMinutes(closesAt) <= timeToMinutes(opensAt)) return 'closesAt must be after opensAt';
  const label = optionalText(body.label, 'label', 80);
  if (label instanceof Error) return label.message;
  const notes = optionalText(body.notes, 'notes', 500);
  if (notes instanceof Error) return notes.message;
  const startsOn = optionalDate(body.startsOn, 'startsOn');
  if (startsOn instanceof Error) return startsOn.message;
  const endsOn = optionalDate(body.endsOn, 'endsOn');
  if (endsOn instanceof Error) return endsOn.message;
  if (startsOn && endsOn && endsOn < startsOn) return 'endsOn must be on or after startsOn';
  return { dayOfWeek: day, opensAt, closesAt, label, startsOn, endsOn, notes };
}

/** A one-off event from an API body (camelCase), or the error to show. */
export function parseScheduleEventInput(raw: unknown): Omit<ScheduleEvent, 'id'> | string {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const date = optionalDate(body.date, 'date');
  if (date instanceof Error || date === null) return 'date must be a YYYY-MM-DD date';
  const kind = body.kind;
  if (kind !== 'open' && kind !== 'closed' && kind !== 'label') {
    return "kind must be 'open', 'closed' or 'label'";
  }
  const title = str(body.title);
  if (!title) return 'title is required';
  if (title.length > 120) return 'title must be 120 characters or fewer';
  const hasTimes =
    (body.startsAt !== undefined && body.startsAt !== null && body.startsAt !== '') ||
    (body.endsAt !== undefined && body.endsAt !== null && body.endsAt !== '');
  let startsAt: string | null = null;
  let endsAt: string | null = null;
  if (hasTimes) {
    startsAt = normalizeTime(body.startsAt);
    endsAt = normalizeTime(body.endsAt);
    if (!startsAt || !endsAt) return 'startsAt and endsAt must both be times as HH:MM (24-hour)';
    if (timeToMinutes(endsAt) <= timeToMinutes(startsAt)) return 'endsAt must be after startsAt';
  } else if (kind === 'open') {
    return 'An open event needs startsAt and endsAt';
  }
  let staffNeeded: number | null = null;
  if (body.staffNeeded !== undefined && body.staffNeeded !== null && body.staffNeeded !== '') {
    const n = Number(body.staffNeeded);
    if (!Number.isInteger(n) || n < 0 || n > 20) return 'staffNeeded must be a whole number from 0 to 20';
    if (kind !== 'open') return 'Only extra open hours have staffNeeded';
    staffNeeded = n;
  }
  const notes = optionalText(body.notes, 'notes', 500);
  if (notes instanceof Error) return notes.message;
  let color: ScheduleEventColor | null = null;
  if (body.color !== undefined && body.color !== null && body.color !== '') {
    if (!(SCHEDULE_EVENT_COLORS as readonly unknown[]).includes(body.color)) {
      return `color must be one of ${SCHEDULE_EVENT_COLORS.join(', ')}`;
    }
    color = body.color as ScheduleEventColor;
  }
  const repeat = parseRepeat(body.repeat, date);
  if (typeof repeat === 'string') return repeat;
  const pay = parsePayRule(body.pay);
  if (typeof pay === 'string') return pay;
  return { date, kind, startsAt, endsAt, title, staffNeeded, notes, color, repeat, pay };
}

/** A repeat from an API body: null / absent for none, else { unit, every?, daysOfMonth?, until?, businessDayRule? }. */
function parseRepeat(raw: unknown, date: string): EventRepeat | null | string {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object') return 'repeat must be an object or null';
  const r = raw as Record<string, unknown>;
  if (!(REPEAT_UNITS as readonly unknown[]).includes(r.unit)) {
    return `repeat.unit must be one of ${REPEAT_UNITS.join(', ')}`;
  }
  const every = r.every === undefined ? 1 : Number(r.every);
  if (!Number.isInteger(every) || every < 1 || every > 12) {
    return 'repeat.every must be a whole number from 1 to 12';
  }
  let daysOfMonth: number[] = [];
  if (r.daysOfMonth !== undefined && r.daysOfMonth !== null) {
    if (
      !Array.isArray(r.daysOfMonth) ||
      r.daysOfMonth.length > 4 ||
      !r.daysOfMonth.every((d) => Number.isInteger(d) && d >= 1 && d <= 31)
    ) {
      return 'repeat.daysOfMonth must be up to 4 days from 1 to 31 (31 = the last day)';
    }
    if (r.unit !== 'month' && r.daysOfMonth.length > 0) {
      return 'repeat.daysOfMonth only applies to a monthly repeat';
    }
    daysOfMonth = [...new Set(r.daysOfMonth as number[])].sort((a, b) => a - b);
  }
  const until = optionalDate(r.until, 'repeat.until');
  if (until instanceof Error) return until.message;
  if (until && until < date) return 'repeat.until must be on or after the date';
  const rule = r.businessDayRule ?? 'none';
  if (rule !== 'before' && rule !== 'after' && rule !== 'none') {
    return "repeat.businessDayRule must be 'before', 'after' or 'none'";
  }
  return { unit: r.unit as RepeatUnit, every, daysOfMonth, until, businessDayRule: rule };
}

/** HH:MM:SS from the DB to HH:MM. */
export function shortTime(value: string | null): string | null {
  return value === null ? null : minutesToTime(timeToMinutes(value));
}

/**
 * Momence sessions and private appointments that start during a closure,
 * keyed `kind:id`, with the closure's title: the venue is shut then, so
 * they get no shift ("Closed from 5pm for the staff party" overrides a
 * Momence event at 6). A booking that starts before the closure keeps its
 * cover. Core hours are cut by closures in expandOpenHours; one-off open
 * days are the admins' own and always stand.
 */
export function closedMomenceEvents(
  events: CoverageEvent[],
  scheduleEvents: ScheduleEvent[]
): Map<string, string> {
  const closures = scheduleEvents.filter((e) => e.kind === 'closed');
  const out = new Map<string, string>();
  for (const event of events) {
    if (event.kind !== 'session' && event.kind !== 'appointment') continue;
    const closure = closures.find(
      (c) =>
        c.date === event.date &&
        (c.startsAt === null ||
          c.endsAt === null ||
          (timeToMinutes(c.startsAt) <= event.startMin && event.startMin < timeToMinutes(c.endsAt)))
    );
    if (closure) out.set(`${event.kind}:${event.id}`, closure.title);
  }
  return out;
}
