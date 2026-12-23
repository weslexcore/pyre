// When a Pyre Agent routine runs: every so many days, weeks (on chosen
// weekdays) or months (on a date, or a weekday like the first Monday), at one
// or more hours on the studio's wall clock (Eastern) — or never on its own ('manual': a draft, or one only ever started with Run now). Pure and
// client-bundle-safe — the form previews the next run with the same math the
// runner schedules by — and DST-correct, because every slot is a wall-clock
// date and hour turned into an instant by easternToUtc.

import { addDays, easternDate, easternToUtc, weekStartOf } from '@pyre/schedule-core';
import { type Intelligence, parseIntelligence } from '@/lib/knowledge/intelligence';
import {
  parseRoutineApproval,
  parseToolsOff,
  type RoutineApproval,
  type ToolGroup,
} from './chat-capabilities';
import { ACTION_KINDS, type ActionKind } from './types';

export const FREQUENCIES = ['daily', 'weekly', 'monthly', 'manual'] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export interface Cadence {
  frequency: Frequency;
  /** 0 = Sunday … 6 = Saturday; used when weekly, and one of them with monthWeek. */
  weekdays: number[];
  /** 1–31, used when monthly; a month without that day runs on its last. */
  monthDay: number | null;
  /** 0–23, Eastern: the first run of the day. */
  hour: number;
  // The rest are left out at their usual values, so two equal cadences are
  // equal as JSON (cadence()).
  /** Every this many days, weeks or months, counted from startDate; absent: every one. */
  every?: number;
  /** YYYY-MM-DD, with `every`: nothing runs before it, and its week or month is the first that counts. */
  startDate?: string;
  /** Monthly on a weekday instead of a date: 1–4 the first to fourth, 5 the last. */
  monthWeek?: number;
  /** Later hours it also runs at the same day. */
  moreHours?: number[];
}

/** The most `every` may be, by frequency. */
export const MAX_EVERY: Record<Exclude<Frequency, 'manual'>, number> = {
  daily: 30,
  weekly: 12,
  monthly: 12,
};
/** How many times a day at most. */
export const MAX_HOURS = 12;
export const LAST_WEEK = 5;
/** The month day that is the last one of every month. */
export const LAST_DAY = 31;

/** A cadence with whatever is at its usual value, or does not apply, left out. */
export function cadence(parts: {
  frequency: Frequency;
  weekdays: number[];
  monthDay: number | null;
  hour: number;
  every?: number | null;
  startDate?: string | null;
  monthWeek?: number | null;
  moreHours?: number[] | null;
}): Cadence {
  const { frequency, weekdays, monthDay, hour, every, startDate, monthWeek, moreHours } = parts;
  const spaced = frequency !== 'manual' && !!every && every > 1 && !!startDate;
  return {
    frequency,
    weekdays,
    monthDay,
    hour,
    ...(spaced ? { every, startDate } : {}),
    ...(frequency === 'monthly' && monthWeek ? { monthWeek } : {}),
    ...(frequency !== 'manual' && moreHours?.length ? { moreHours } : {}),
  };
}

/** Every hour of the day it runs, earliest first. */
export function hoursOf(value: Pick<Cadence, 'hour' | 'moreHours'>): number[] {
  return [...new Set([value.hour, ...(value.moreHours ?? [])])].sort((a, b) => a - b);
}

export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export const ROUTINE_LIMITS = { title: 100, prompt: 20_000 } as const;

/** Far enough past its start to find any slot: at most every 12 months, twice over for a late start. */
const SEARCH_DAYS = 800;
/** How far ahead a start date may be. */
const MAX_START_DAYS = 366;

const dayNumber = (date: string): number => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

function weekdayOf(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

function daysInMonthOf(date: string): number {
  return new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate();
}

const monthNumber = (date: string): number =>
  Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

/** Whether this date's day, week (Monday to Sunday) or month is one that counts. */
function inStep({ frequency, every = 1, startDate }: Cadence, date: string): boolean {
  if (every <= 1 || !startDate) return true;
  if (date < startDate) return false;
  const steps =
    frequency === 'monthly'
      ? monthNumber(date) - monthNumber(startDate)
      : frequency === 'weekly'
        ? Math.round((dayNumber(weekStartOf(date)) - dayNumber(weekStartOf(startDate))) / 7)
        : Math.round(dayNumber(date) - dayNumber(startDate));
  return steps % every === 0;
}

function onMonthDay(value: Cadence, date: string): boolean {
  const day = Number(date.slice(8, 10));
  const last = daysInMonthOf(date);
  if (!value.monthWeek) return day === Math.min(value.monthDay ?? 1, last);
  if (weekdayOf(date) !== value.weekdays[0]) return false;
  return value.monthWeek === LAST_WEEK ? day + 7 > last : Math.ceil(day / 7) === value.monthWeek;
}

function runsOn(value: Cadence, date: string): boolean {
  if (!inStep(value, date)) return false;
  switch (value.frequency) {
    case 'daily':
      return true;
    case 'weekly':
      return value.weekdays.includes(weekdayOf(date));
    case 'monthly':
      return onMonthDay(value, date);
    case 'manual':
      return false;
  }
}

/** The first slot strictly after `after`, as an ISO instant; null if the cadence has none. */
export function nextRunAt(value: Cadence, after: Date): string | null {
  if (value.frequency === 'manual') return null;
  const today = easternDate(after);
  const start = value.startDate && value.startDate > today ? value.startDate : today;
  const hours = hoursOf(value);
  for (let offset = 0; offset <= SEARCH_DAYS; offset += 1) {
    const date = addDays(start, offset);
    if (!runsOn(value, date)) continue;
    for (const hour of hours) {
      const at = easternToUtc(date, `${String(hour).padStart(2, '0')}:00`);
      if (Date.parse(at) > after.getTime()) return at;
    }
  }
  return null;
}

/** "8am", "12pm", "5pm". */
export function formatHour(hour: number): string {
  const suffix = hour < 12 ? 'am' : 'pm';
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h}${suffix}`;
}

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** "a", "a and b", "a, b, and c". */
function listed(words: string[]): string {
  return words.length <= 2
    ? words.join(' and ')
    : `${words.slice(0, -1).join(', ')}, and ${words[words.length - 1]}`;
}

const WEEK_WORDS = ['first', 'second', 'third', 'fourth', 'last'] as const;

/**
 * "Mondays at 8am", "Every other week on Monday at 8am", "Every day at 6pm",
 * "The 1st of each month at 9am", "The last Friday of each month at 4pm",
 * "Not scheduled".
 */
export function describeCadence(value: Cadence): string {
  if (value.frequency === 'manual') return 'Not scheduled: runs when you press Run now';
  const at = `at ${listed(hoursOf(value).map(formatHour))}`;
  const every = value.every ?? 1;
  switch (value.frequency) {
    case 'daily':
      return every === 1
        ? `Every day ${at}`
        : `Every ${every === 2 ? 'other day' : `${every} days`} ${at}`;
    case 'weekly': {
      const days = [...value.weekdays].sort((a, b) => a - b);
      const weekdays = days.join() === '1,2,3,4,5';
      if (every > 1) {
        const weeks = every === 2 ? 'other week' : `${every} weeks`;
        const on =
          days.length === 7
            ? 'every day'
            : weekdays
              ? 'weekdays'
              : listed(days.map((d) => WEEKDAY_NAMES[d]));
        return `Every ${weeks} on ${on} ${at}`;
      }
      if (days.length === 7) return `Every day ${at}`;
      if (weekdays) return `Weekdays ${at}`;
      return `${listed(days.map((d) => `${WEEKDAY_NAMES[d]}s`))} ${at}`;
    }
    case 'monthly': {
      const day = value.monthWeek
        ? `${WEEK_WORDS[value.monthWeek - 1]} ${WEEKDAY_NAMES[value.weekdays[0] ?? 1]}`
        : value.monthDay === LAST_DAY
          ? 'last day'
          : ordinal(value.monthDay ?? 1);
      const months =
        every === 1 ? 'each month' : every === 2 ? 'every other month' : `every ${every} months`;
      return `The ${day} of ${months} ${at}`;
    }
  }
}

export interface RoutineInput {
  title: string;
  prompt: string;
  cadence: Cadence;
  /** Which model runs it. */
  intelligence: Intelligence;
  enabled: boolean;
  /** Groups of tools its runs go without. */
  toolsOff: ToolGroup[];
  /** How the changes it proposes are approved, and the kinds that apply at once when 'chosen'. */
  approval: RoutineApproval;
  autoApprove: ActionKind[];
}

export type RoutineParse = { ok: true; value: RoutineInput } | { ok: false; error: string };

function isDate(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    /^20\d{2}-\d{2}-\d{2}$/.test(raw) &&
    !Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) &&
    addDays(raw, 0) === raw
  );
}

/**
 * A create or edit body, checked: { title, prompt, frequency, weekdays?,
 * monthDay?, monthWeek?, every?, startDate?, hour, moreHours?, intelligence?,
 * enabled?, toolsOff?, approval?, autoApprove? }.
 */
export function parseRoutineInput(body: Record<string, unknown>): RoutineParse {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > ROUTINE_LIMITS.title) {
    return { ok: false, error: `Give it a name of 1–${ROUTINE_LIMITS.title} characters` };
  }
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt || prompt.length > ROUTINE_LIMITS.prompt) {
    return { ok: false, error: `The request must be 1–${ROUTINE_LIMITS.prompt} characters` };
  }
  const frequency = body.frequency;
  if (typeof frequency !== 'string' || !(FREQUENCIES as readonly string[]).includes(frequency)) {
    return { ok: false, error: 'frequency must be daily, weekly, monthly, or manual' };
  }
  const hour = typeof body.hour === 'number' ? body.hour : Number(body.hour);
  const more = body.moreHours ?? [];
  if (!Array.isArray(more)) return { ok: false, error: 'moreHours must be a list of hours' };
  const hours = hoursOf({ hour, moreHours: more.map(Number) });
  if (!hours.every((h) => Number.isInteger(h) && h >= 0 && h <= 23)) {
    return { ok: false, error: 'hour must be 0–23' };
  }
  if (hours.length > MAX_HOURS) {
    return { ok: false, error: `It can run at most ${MAX_HOURS} times a day` };
  }
  let monthWeek: number | null = null;
  let monthDay: number | null = null;
  if (frequency === 'monthly' && body.monthWeek != null) {
    monthWeek = Number(body.monthWeek);
    if (!Number.isInteger(monthWeek) || monthWeek < 1 || monthWeek > LAST_WEEK) {
      return { ok: false, error: 'monthWeek must be 1–4, or 5 for the last' };
    }
  } else if (frequency === 'monthly') {
    monthDay = Number(body.monthDay);
    if (!Number.isInteger(monthDay) || monthDay < 1 || monthDay > LAST_DAY) {
      return { ok: false, error: `Day of the month must be 1–${LAST_DAY}` };
    }
  }
  let weekdays: number[] = [];
  if (frequency === 'weekly' || monthWeek) {
    if (!Array.isArray(body.weekdays)) return { ok: false, error: 'Pick at least one day' };
    weekdays = [...new Set(body.weekdays.map(Number))].filter(
      (d) => Number.isInteger(d) && d >= 0 && d <= 6
    );
    if (weekdays.length === 0) return { ok: false, error: 'Pick at least one day' };
    if (monthWeek && weekdays.length > 1) {
      return { ok: false, error: 'Pick one day of the week' };
    }
    weekdays.sort((a, b) => a - b);
  }
  const every = body.every == null ? 1 : Number(body.every);
  let startDate: string | null = null;
  if (frequency !== 'manual') {
    const max = MAX_EVERY[frequency as Exclude<Frequency, 'manual'>];
    if (!Number.isInteger(every) || every < 1 || every > max) {
      return { ok: false, error: `It can repeat every 1–${max}` };
    }
    if (every > 1) {
      const today = easternDate(new Date());
      startDate = body.startDate == null ? today : isDate(body.startDate) ? body.startDate : null;
      if (!startDate) return { ok: false, error: 'startDate must be a date, YYYY-MM-DD' };
      if (startDate > addDays(today, MAX_START_DAYS)) {
        return { ok: false, error: 'Start it within a year' };
      }
    }
  }
  return {
    ok: true,
    value: {
      title,
      prompt,
      cadence: cadence({
        frequency: frequency as Frequency,
        weekdays,
        monthDay,
        hour: hours[0],
        every,
        startDate,
        monthWeek,
        moreHours: hours.slice(1),
      }),
      intelligence: parseIntelligence(body.intelligence),
      enabled: body.enabled !== false,
      toolsOff: parseToolsOff(body.toolsOff),
      approval: parseRoutineApproval(body.approval),
      autoApprove: parseKinds(body.autoApprove),
    },
  };
}

/** The kinds of change named by untrusted input, known ones only, in order. */
export function parseKinds(raw: unknown): ActionKind[] {
  return Array.isArray(raw) ? ACTION_KINDS.filter((kind) => raw.includes(kind)) : [];
}

/** A routine as the page reads it. */
export interface RoutineView {
  id: string;
  title: string;
  prompt: string;
  cadence: Cadence;
  intelligence: Intelligence;
  enabled: boolean;
  toolsOff: ToolGroup[];
  approval: RoutineApproval;
  autoApprove: ActionKind[];
  /** The heading it sits under, or null for the unnamed group, and its place there. */
  sectionId: string | null;
  sortOrder: number;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRun: {
    status: 'running' | 'answered' | 'failed';
    sessionId: string | null;
    error: string | null;
    startedAt: string;
  } | null;
}

/** Starting points the page offers; the first is the weekly team update. */
export const ROUTINE_PRESETS: { title: string; prompt: string; cadence: Cadence }[] = [
  {
    title: 'Weekly shift notes summary',
    prompt:
      'Read every shift note from the past seven days and summarize the week for our weekly team update. Group it into: guest feedback (praise and complaints), maintenance and facility issues, supplies and inventory, staffing and handoffs, and anything still unresolved that needs an owner. Call out patterns that came up more than once, quote short lines where they help, and link each point to its note. End with three to five suggested talking points for the team update.',
    cadence: { frequency: 'weekly', weekdays: [1], monthDay: null, hour: 8 },
  },
  {
    title: 'Monday goals status',
    prompt:
      'Give me a status update on every active goal: pace, tasks done of total, each KPI against its target, and days left. Lead with anything behind or overdue, then list overdue cards and cards waiting on someone, with who is on each.',
    cadence: { frequency: 'weekly', weekdays: [1], monthDay: null, hour: 9 },
  },
  {
    title: 'Daily water log check',
    prompt:
      'Check the cold tub water log for the last 24 hours. Flag any reading outside the ranges in the water care SOP, any tub with no test logged, and anything noted that needs follow-up.',
    cadence: { frequency: 'daily', weekdays: [], monthDay: null, hour: 7 },
  },
];
