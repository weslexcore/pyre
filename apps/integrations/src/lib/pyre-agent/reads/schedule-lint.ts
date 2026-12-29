// What Pyre Agent reads of the schedule lint (/admin/schedule-lint): the
// problems the saved rules find in the Momence class schedule — special-event
// overlaps, untagged sessions, drafts starting soon, duplicates, capacity
// outliers, opening hours, and the admins' own rules — narrowed to the dates,
// rules, severities and resolved state a question asks about.
//
// Same gate as the page and its API (requirePage on /admin/schedule-lint):
// whoever holds the page reads every finding and every resolution. The lint
// itself is the page's: the saved rules (lib/schedule-lint/registry), run by
// runLint over the Momence v1 feed with the standard look-ahead, so a finding
// here carries the same key and wording as on the page and in the email. The
// feed is one request for the whole schedule; a short in-process cache keeps
// a run of follow-up questions from refetching it. Findings are then cut to
// the requested window. Who resolved a finding is named by display name,
// never by email.
//
// Pure shaping (parseLintInput, shapeLint) is split from the reads so
// schedule-lint.test.ts pins it down without a database or Momence.
// Server-only.

import {
  addDays,
  DOW_LABELS,
  minutesToTime,
  todayEastern,
  utcToEastern,
} from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, type PageAccess } from '@/components/admin/adminTools';
import { cachedQuery } from '@/lib/cached-query';
import { normalizeEmail } from '@/lib/email/address';
import { fetchMomenceEvents, type MomenceEvent } from '@/lib/momence-events';
import { runLint } from '@/lib/schedule-lint/lint';
import { resolveRules } from '@/lib/schedule-lint/registry';
import { resolveSettings } from '@/lib/schedule-lint/settings';
import { listResolutions, listRuleRows } from '@/lib/schedule-lint/store';
import {
  type Finding,
  HORIZON_DAYS,
  type LintReport,
  type RuleInstance,
  SCHEDULE_LINT_PAGE,
  type SessionRef,
  type Severity,
} from '@/lib/schedule-lint/types';
import type { AgentRead, AgentReader, ReadError } from './types';

export const SCHEDULE_LINT_HREF = SCHEDULE_LINT_PAGE;

/** Default window: today and the 13 days after it. */
export const DEFAULT_LINT_DAYS = 14;
/** The farthest ahead a read looks, in days from today. */
export const MAX_LINT_DAYS = 60;
export const DEFAULT_LINT_LIMIT = 25;
export const MAX_LINT_LIMIT = 100;
const MAX_TEXT = 80;
const MAX_FILTERS = 10;
/** The Momence feed is cached this long between agent reads. */
const FEED_TTL_MS = 60_000;

export const SEVERITIES: readonly Severity[] = ['cancel', 'fix', 'notice'];
export const LINT_STATUSES = ['unresolved', 'resolved', 'all'] as const;
export type LintStatus = (typeof LINT_STATUSES)[number];

/** Words a model is likely to use for a rule kind. */
const RULE_ALIASES: Record<string, string> = {
  overlap: 'special-event-overlap',
  overlaps: 'special-event-overlap',
  'special-event': 'special-event-overlap',
  tags: 'untagged',
  tag: 'untagged',
  draft: 'draft-soon',
  drafts: 'draft-soon',
  unpublished: 'draft-soon',
  duplicates: 'duplicate',
  capacity: 'capacity-outlier',
  capacities: 'capacity-outlier',
  horizon: 'horizon-short',
  'running-out': 'horizon-short',
  hours: 'opening-hours',
  'opening hours': 'opening-hours',
  duration: 'duration-variants',
  durations: 'duration-variants',
  lengths: 'duration-variants',
};

export interface LintInput {
  from: string;
  to: string;
  /** Rule kinds, rule ids, or words from a rule's label; empty = every rule. */
  rules: string[];
  severities: Severity[];
  status: LintStatus;
  /** Words matched against the session title and the finding's message. */
  query: string;
  /** Run the disabled rules too, as the page's preview does. */
  includeDisabled: boolean;
  limit: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_TEXT) : '';
}

function textList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  return raw
    .map(text)
    .filter((s) => s.length > 0)
    .slice(0, MAX_FILTERS);
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && DATE_RE.test(value);
}

/**
 * The model's input, defensively: unknown values fall back to the defaults
 * (the next two weeks, every rule and severity, unresolved only, 25 rows).
 * The lint only looks forward, so the window starts no earlier than today
 * and ends no later than MAX_LINT_DAYS out.
 */
export function parseLintInput(input: Record<string, unknown>, today: string): LintInput {
  let from = isDate(input.from) ? input.from : null;
  let to = isDate(input.to) ? input.to : null;
  if (!from && !to) {
    from = today;
    to = addDays(today, DEFAULT_LINT_DAYS - 1);
  } else if (from && !to) {
    to = addDays(from, DEFAULT_LINT_DAYS - 1);
  } else if (!from && to) {
    from = today;
  }
  if ((from as string) > (to as string)) [from, to] = [to, from];
  const lastDay = addDays(today, MAX_LINT_DAYS - 1);
  if ((from as string) < today) from = today;
  if ((to as string) > lastDay) to = lastDay;
  if ((to as string) < (from as string)) to = from;

  const severityWords = textList(input.severity ?? input.severities).map((s) => s.toLowerCase());
  const severities = SEVERITIES.filter((s) => severityWords.includes(s));

  const statusWord = text(input.status).toLowerCase();
  // Anything else ("open", "", nonsense) is the default: still unresolved.
  const status: LintStatus =
    statusWord === 'resolved' || statusWord === 'all' ? statusWord : 'unresolved';

  const limit =
    typeof input.limit === 'number' && Number.isFinite(input.limit)
      ? Math.min(Math.max(Math.trunc(input.limit), 1), MAX_LINT_LIMIT)
      : DEFAULT_LINT_LIMIT;

  return {
    from: from as string,
    to: to as string,
    rules: textList(input.rule ?? input.rules),
    severities,
    status,
    query: text(input.query),
    includeDisabled: input.includeDisabled === true,
    limit,
  };
}

/** How many ET days from today the lint must scan to cover `to`. */
export function horizonDaysFor(today: string, to: string, usual: number = HORIZON_DAYS): number {
  const days = Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 864e5
  );
  return Math.max(usual, days + 1);
}

const slug = (s: string) => s.trim().toLowerCase().replace(/\s+/g, '-');

/**
 * The rule instances a filter names: an exact kind or id, a known alias, or
 * words found in the kind or the label. Null = no filter.
 */
export function matchRules(rules: RuleInstance[], wanted: string[]): Set<string> | null {
  if (wanted.length === 0) return null;
  const ids = new Set<string>();
  for (const raw of wanted) {
    const word = raw.trim().toLowerCase();
    const kind = RULE_ALIASES[word] ?? RULE_ALIASES[slug(word)] ?? slug(word);
    for (const rule of rules) {
      if (
        rule.id === raw.trim() ||
        rule.kind === kind ||
        rule.kind.includes(kind) ||
        rule.label.toLowerCase().includes(word)
      ) {
        ids.add(rule.id);
      }
    }
  }
  return ids;
}

/** ET date and HH:MM of an ISO instant. */
function eastern(iso: string): { date: string; time: string } {
  const local = utcToEastern(iso);
  return { date: local.date, time: minutesToTime(local.minutes) };
}

function weekday(date: string): string {
  return DOW_LABELS[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

function sessionView(s: SessionRef) {
  const start = eastern(s.startsAt);
  const end = eastern(s.endsAt);
  return {
    title: s.title,
    type: s.type,
    date: start.date,
    weekday: weekday(start.date),
    start: start.time,
    end: end.date === start.date ? end.time : `${end.date} ${end.time}`,
    bookings: s.bookingCount,
    capacity: s.capacity,
    link: s.link,
  };
}

/** The ET date a finding is about; null for schedule-wide findings. */
export function findingDate(f: Finding): string | null {
  const at = f.session?.startsAt ?? f.context?.startsAt;
  return at ? utcToEastern(at).date : null;
}

export interface ResolutionInfo {
  note: string | null;
  resolvedBy: string | null;
  resolvedAt: string;
}

/**
 * The findings a question asks about, flat and counted. Pure: the report is
 * runLint's, `rules` the saved rules it ran, and `resolutions` the stored
 * resolution details by key with the resolver already named.
 */
export function shapeLint(
  report: LintReport,
  rules: RuleInstance[],
  resolutions: Map<string, ResolutionInfo>,
  input: LintInput
) {
  const ruleFilter = matchRules(rules, input.rules);
  const query = input.query.toLowerCase();

  const tagged = [
    ...(input.status === 'resolved' ? [] : report.findings.map((f) => ({ f, resolved: false }))),
    ...(input.status === 'unresolved' ? [] : report.resolved.map((f) => ({ f, resolved: true }))),
  ];

  const matched = tagged.filter(({ f }) => {
    const date = findingDate(f);
    // Schedule-wide findings (no session) belong to every window.
    if (date && (date < input.from || date > input.to)) return false;
    if (ruleFilter && !ruleFilter.has(f.ruleId)) return false;
    if (input.severities.length > 0 && !input.severities.includes(f.severity)) return false;
    if (query) {
      const hay = [f.message, f.session?.title, f.context?.title, f.ruleLabel]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const bySeverity: Record<Severity, number> = { cancel: 0, fix: 0, notice: 0 };
  const byRule: Record<string, number> = {};
  let resolvedCount = 0;
  for (const { f, resolved } of matched) {
    bySeverity[f.severity] += 1;
    byRule[f.ruleLabel] = (byRule[f.ruleLabel] ?? 0) + 1;
    if (resolved) resolvedCount += 1;
  }

  const shown = matched.slice(0, input.limit);
  return {
    window: { from: input.from, to: input.to },
    status: input.status,
    count: matched.length,
    unresolved: matched.length - resolvedCount,
    resolved: resolvedCount,
    bySeverity,
    byRule,
    truncated: matched.length > shown.length,
    findings: shown.map(({ f, resolved }) => {
      const resolution = resolved ? resolutions.get(f.key) : undefined;
      return {
        key: f.key,
        rule: f.rule,
        ruleLabel: f.ruleLabel,
        severity: f.severity,
        message: f.message,
        ...(f.session ? { session: sessionView(f.session) } : { scheduleWide: true }),
        ...(f.context ? { relatedTo: sessionView(f.context) } : {}),
        resolved,
        ...(resolution
          ? {
              resolvedBy: resolution.resolvedBy,
              resolvedAt: resolution.resolvedAt,
              resolutionNote: resolution.note,
            }
          : {}),
      };
    }),
    rules: rules
      .filter((r) => !ruleFilter || ruleFilter.has(r.id))
      .map((r) => ({ id: r.id, kind: r.kind, label: r.label, enabled: r.enabled })),
  };
}

// --- Reads ---

const feedCache = cachedQuery<MomenceEvent[]>(() => fetchMomenceEvents(), FEED_TTL_MS);

async function staffNamesByEmail(db: SupabaseClient): Promise<Map<string, string>> {
  const { data, error } = await db.from('staff').select('display_name, email');
  if (error) throw new Error(error.message);
  const map = new Map<string, string>();
  for (const row of (data ?? []) as Array<{ display_name: string; email: string | null }>) {
    if (row.email) map.set(normalizeEmail(row.email), row.display_name);
  }
  return map;
}

async function scheduleLintForAgent(
  db: SupabaseClient,
  _reader: AgentReader,
  raw: Record<string, unknown>
): Promise<Record<string, unknown> | ReadError> {
  const now = new Date();
  const today = todayEastern();
  const input = parseLintInput(raw, today);

  const [ruleRows, resolutionRows, names] = await Promise.all([
    listRuleRows(db),
    listResolutions(db),
    staffNamesByEmail(db),
  ]);
  const saved = resolveRules(ruleRows);
  const settings = resolveSettings(ruleRows);
  const rules = input.includeDisabled ? saved.map((r) => ({ ...r, enabled: true })) : saved;

  let events: MomenceEvent[];
  try {
    events = (await feedCache.get()) ?? [];
  } catch (error) {
    return {
      error: `Could not read the Momence schedule: ${error instanceof Error ? error.message : 'unknown error'}`,
      status: 502,
    };
  }

  const report = runLint(
    events,
    {
      now,
      tagTypes: settings.tagTypes,
      horizonDays: horizonDaysFor(today, input.to, settings.horizonDays),
    },
    rules,
    new Set(resolutionRows.map((r) => r.key))
  );

  const resolutions = new Map<string, ResolutionInfo>(
    resolutionRows.map((r) => [
      r.key,
      {
        note: r.note,
        // Named, never by email; someone off the roster is "an admin".
        resolvedBy: r.resolved_by ? (names.get(normalizeEmail(r.resolved_by)) ?? 'an admin') : null,
        resolvedAt: r.created_at,
      },
    ])
  );

  return {
    today,
    ...shapeLint(report, saved, resolutions, input),
    ...(input.includeDisabled
      ? { disabledRulesIncluded: saved.filter((r) => !r.enabled).map((r) => r.label) }
      : {}),
    url: SCHEDULE_LINT_HREF,
  };
}

export const scheduleLintRead: AgentRead = {
  // The page's and the API's own gate: requirePage(SCHEDULE_LINT_PAGE).
  canRead: (access: PageAccess) => canViewPage(access, SCHEDULE_LINT_PAGE),
  noAccess:
    'This person does not have the Schedule Lint page, so they cannot see what the schedule checks found.',
  read: scheduleLintForAgent,
};
