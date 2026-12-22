// What Pyre Agent reads of /admin/email, on behalf of the person in the
// conversation: how the emails the engine sends are doing over a window —
// sends, failures, suppressions, and deliverability (delivered, opened,
// clicked, bounced, stamped on each send by the Resend webhook) — grouped by
// template, journey, journey step, kind, campaign, or day, plus the recent
// failures and the suppression list's growth by reason.
//
// Gated exactly like GET /api/admin/email-stats: the /admin/email page. It
// reads the same tables (email_sends, email_suppressions, journey_enrollments)
// but never their email or member columns: groups
// are named by template and journey, a failure says which template and what
// went wrong (with any address in the error text masked), never to whom.
//
// The newsletter is in this log too: every copy is a row with template
// 'newsletter' and the issue's campaign slug (lib/email/newsletter/send-job),
// so filter or group by campaign to read one issue's delivery. Its site
// visits and signups are the campaign's (./campaigns). Shaping is pure and
// split from the queries so email-stats.test.ts needs no database. Server-only.

import {
  addDays,
  easternDate,
  easternToUtc,
  todayEastern,
  utcToEastern,
} from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, type PageAccess } from '@/components/admin/adminTools';
import { allRows } from '@/lib/all-rows';
import { loadJourneys } from '@/lib/email/journeys/store';
import type { AgentRead, AgentReader, ReadError } from './types';

export const EMAIL_HREF = '/admin/email';
export const JOURNEYS_HREF = '/admin/journeys';

/** The dashboard's widest window. */
export const MAX_DAYS = 90;
export const DEFAULT_DAYS = 14;
// The most rows one read goes through; `truncated` says when a window held more.
const MAX_SEND_ROWS = 10_000;
const MAX_ENROLLMENT_ROWS = 20_000;
const DEFAULT_GROUPS = 15;
const MAX_GROUPS = 100;
const DEFAULT_ERRORS = 10;
const MAX_ERRORS = 50;
const ERROR_CAP = 200;
const TEXT_CAP = 80;

// --- Input ---

function text(value: unknown, cap = TEXT_CAP): string {
  return typeof value === 'string' ? value.trim().slice(0, cap) : '';
}

function numberOf(raw: unknown): number | null {
  const n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function limitOf(raw: unknown, fallback: number, max: number, min = 1): number {
  const n = numberOf(raw);
  return n === null ? fallback : Math.min(Math.max(Math.trunc(n), min), max);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function isDate(value: unknown): value is string {
  return typeof value === 'string' && DATE_RE.test(value) && !Number.isNaN(Date.parse(value));
}

export const EMAIL_GROUPS = [
  'template',
  'journey',
  'step',
  'kind',
  'campaign',
  'day',
  'none',
] as const;
export type EmailGroup = (typeof EMAIL_GROUPS)[number];
export const EMAIL_SORTS = [
  'sent',
  'failed',
  'suppressed',
  'failureRate',
  'deliveryRate',
  'openRate',
  'clickRate',
  'bounceRate',
] as const;
export type EmailSort = (typeof EMAIL_SORTS)[number];

export interface EmailStatsInput {
  /** Eastern dates, inclusive. */
  from: string;
  to: string;
  days: number;
  groupBy: EmailGroup;
  template: string;
  journey: string;
  kind: 'marketing' | 'transactional' | null;
  campaign: string;
  sortBy: EmailSort;
  order: 'asc' | 'desc';
  minSent: number;
  limit: number;
  errors: number;
  clipped: boolean;
  /** Days list in date order unless a sort was asked for. */
  chronological: boolean;
}

/**
 * The window: explicit Eastern from/to, else the last `days` days ending
 * today (today counts as one), default 14, never more than 90.
 */
export function parseEmailStatsInput(
  input: Record<string, unknown>,
  today: string
): EmailStatsInput {
  let from = isDate(input.from) ? input.from : null;
  let to = isDate(input.to) ? input.to : null;
  const asked = numberOf(input.days);
  const span = asked !== null && asked >= 1 ? Math.trunc(asked) : DEFAULT_DAYS;
  if (!from && !to) {
    to = today;
    from = addDays(today, -(Math.min(span, MAX_DAYS) - 1));
  } else if (from && !to) {
    to = addDays(from, Math.min(span, MAX_DAYS) - 1);
  } else if (!from && to) {
    from = addDays(to, -(Math.min(span, MAX_DAYS) - 1));
  }
  if ((from as string) > (to as string)) [from, to] = [to, from];
  if ((to as string) > today) to = today;
  if ((from as string) > (to as string)) from = to;
  let clipped = span > MAX_DAYS;
  const earliest = addDays(to as string, -(MAX_DAYS - 1));
  if ((from as string) < earliest) {
    from = earliest;
    clipped = true;
  }
  const days = Math.round((Date.parse(to as string) - Date.parse(from as string)) / 86_400_000) + 1;

  const groupRaw = text(input.groupBy, 20).toLowerCase();
  const groupBy: EmailGroup =
    groupRaw === 'date' || groupRaw === 'daily'
      ? 'day'
      : groupRaw === 'journeys'
        ? 'journey'
        : groupRaw === 'templates'
          ? 'template'
          : groupRaw === 'campaigns'
            ? 'campaign'
            : groupRaw === 'total' || groupRaw === 'totals'
              ? 'none'
              : (EMAIL_GROUPS as readonly string[]).includes(groupRaw)
                ? (groupRaw as EmailGroup)
                : 'template';
  const sortRaw = text(input.sortBy, 20);
  const sortHit = EMAIL_SORTS.find((s) => s.toLowerCase() === sortRaw.toLowerCase());
  const sortBy: EmailSort = sortHit ?? 'sent';
  const orderRaw = text(input.order, 10).toLowerCase();
  const order: 'asc' | 'desc' = orderRaw === 'asc' || orderRaw === 'ascending' ? 'asc' : 'desc';
  const kindRaw = text(input.kind, 20).toLowerCase();
  const isRate = sortBy.endsWith('Rate');
  return {
    from: from as string,
    to: to as string,
    days,
    groupBy,
    template: text(input.template).toLowerCase(),
    journey: text(input.journey),
    kind: kindRaw === 'marketing' || kindRaw === 'transactional' ? kindRaw : null,
    campaign: text(input.campaign).toLowerCase(),
    sortBy,
    order,
    // A rate over one or two sends ranks nothing; by default a rate sort needs 5.
    minSent: limitOf(input.minSent, isRate ? 5 : 0, 100_000, 0),
    limit: limitOf(input.limit, groupBy === 'day' ? MAX_DAYS : DEFAULT_GROUPS, MAX_GROUPS),
    errors: limitOf(input.errors, DEFAULT_ERRORS, MAX_ERRORS, 0),
    clipped,
    chronological: groupBy === 'day' && !sortHit,
  };
}

// --- Rows (no email, no member id) ---

export interface SendRow {
  sent_at: string;
  status: 'sent' | 'skipped' | 'suppressed' | 'failed';
  kind: string;
  template: string;
  journey_id: string | null;
  step_id: string | null;
  campaign: string | null;
  error: string | null;
  delivered_at: string | null;
  opened_at: string | null;
  clicked_at: string | null;
  bounced_at: string | null;
}

export const SEND_COLUMNS =
  'sent_at, status, kind, template, journey_id, step_id, campaign, error, delivered_at, opened_at, clicked_at, bounced_at';

export interface JourneyRef {
  id: string;
  name: string;
  steps: Array<{ key: string; name: string }>;
}

export interface EnrollmentRow {
  journey_id: string;
  status: string;
  next_at: string | null;
}

/** Journeys a filter names: an exact id, else every one whose name or id holds all the words. */
export function matchJourneys(journeys: JourneyRef[], query: string): JourneyRef[] {
  const q = query.trim().toLowerCase();
  if (!q) return journeys;
  const exact = journeys.filter((j) => j.id.toLowerCase() === q || j.name.toLowerCase() === q);
  if (exact.length > 0) return exact;
  const words = q.split(/[^a-z0-9]+/).filter((w) => w && w !== 'journey' && w !== 'the');
  if (words.length === 0) return [];
  return journeys.filter((j) => {
    const hay = `${j.name} ${j.id}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** A value for an ilike pattern, its own % and _ matched literally. */
export function likeEscape(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

const EMAIL_IN_TEXT = /[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}/gi;

/** An error message with any address in it masked, cut to a line. */
export function redactError(error: string | null): string | null {
  if (!error) return null;
  const masked = error.replace(EMAIL_IN_TEXT, '[address]').replace(/\s+/g, ' ').trim();
  return masked.length > ERROR_CAP ? `${masked.slice(0, ERROR_CAP)}…` : masked;
}

interface Tally {
  sent: number;
  failed: number;
  suppressed: number;
  skipped: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
}

const emptyTally = (): Tally => ({
  sent: 0,
  failed: 0,
  suppressed: 0,
  skipped: 0,
  delivered: 0,
  opened: 0,
  clicked: 0,
  bounced: 0,
});

function add(t: Tally, row: SendRow) {
  if (row.status in t) t[row.status] += 1;
  if (row.status !== 'sent') return;
  if (row.delivered_at) t.delivered += 1;
  if (row.opened_at) t.opened += 1;
  if (row.clicked_at) t.clicked += 1;
  if (row.bounced_at) t.bounced += 1;
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

/** Counts plus rates in percent: failures per attempt, engagement per email sent. */
export function withRates(t: Tally) {
  return {
    ...t,
    failureRate: pct(t.failed, t.sent + t.failed),
    deliveryRate: pct(t.delivered, t.sent),
    openRate: pct(t.opened, t.sent),
    clickRate: pct(t.clicked, t.sent),
    bounceRate: pct(t.bounced, t.sent),
  };
}

export function easternStamp(iso: string): string {
  const { date, minutes } = utcToEastern(iso);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${date} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Whether a send row passes the template / kind / campaign / journey filters. */
function rowMatches(row: SendRow, input: EmailStatsInput, journeyIds: Set<string> | null) {
  if (input.kind && row.kind !== input.kind) return false;
  if (input.template && !row.template.toLowerCase().includes(input.template)) return false;
  if (input.campaign && !(row.campaign ?? '').toLowerCase().includes(input.campaign)) return false;
  if (journeyIds && !(row.journey_id && journeyIds.has(row.journey_id))) return false;
  return true;
}

export interface EmailStatsData {
  sends: SendRow[];
  sendsTruncated: boolean;
  /** Suppressions added inside the window, by reason. */
  newSuppressions: Record<string, number>;
  suppressionsTotal: number | null;
  journeys: JourneyRef[];
  enrollments: EnrollmentRow[] | null;
  enrollmentsTruncated: boolean;
  nowIso: string;
}

export function shapeEmailStats(
  data: EmailStatsData,
  input: EmailStatsInput,
  journeyIds: Set<string> | null
) {
  const journeyName = new Map(data.journeys.map((j) => [j.id, j.name]));
  const stepName = (journeyId: string | null, step: string | null) => {
    if (!step) return null;
    const j = data.journeys.find((x) => x.id === journeyId);
    return j?.steps.find((s) => s.key === step)?.name || step;
  };
  const nameOfJourney = (id: string | null) => (id ? (journeyName.get(id) ?? id) : null);

  const rows = data.sends.filter((r) => rowMatches(r, input, journeyIds));
  const totals = emptyTally();
  const groups = new Map<string, { label: Record<string, unknown>; tally: Tally }>();
  const keyOf = (row: SendRow): { key: string; label: Record<string, unknown> } | null => {
    switch (input.groupBy) {
      case 'template':
        return { key: row.template, label: { template: row.template, kind: row.kind } };
      case 'journey':
        return row.journey_id
          ? {
              key: row.journey_id,
              label: { journey: nameOfJourney(row.journey_id), id: row.journey_id },
            }
          : { key: '', label: { journey: 'Not in a journey' } };
      case 'step':
        return row.journey_id
          ? {
              key: `${row.journey_id}\u0000${row.step_id ?? ''}`,
              label: {
                journey: nameOfJourney(row.journey_id),
                step: stepName(row.journey_id, row.step_id) ?? '(no step)',
              },
            }
          : null;
      case 'kind':
        return { key: row.kind, label: { kind: row.kind } };
      case 'campaign':
        return row.campaign
          ? { key: row.campaign, label: { campaign: row.campaign } }
          : { key: '', label: { campaign: 'No campaign' } };
      case 'day': {
        const day = easternDate(new Date(row.sent_at));
        return { key: day, label: { date: day } };
      }
      default:
        return null;
    }
  };
  for (const row of rows) {
    add(totals, row);
    const k = keyOf(row);
    if (!k) continue;
    let g = groups.get(k.key);
    if (!g) {
      g = { label: k.label, tally: emptyTally() };
      groups.set(k.key, g);
    }
    add(g.tally, row);
  }

  // Enrollment state per journey, as the dashboard's journey table shows it.
  const enrollment = new Map<
    string,
    { active: number; completed: number; exited: number; overdue: number }
  >();
  for (const e of data.enrollments ?? []) {
    if (journeyIds && !journeyIds.has(e.journey_id)) continue;
    const s = enrollment.get(e.journey_id) ?? { active: 0, completed: 0, exited: 0, overdue: 0 };
    if (e.status === 'active' || e.status === 'completed' || e.status === 'exited') {
      s[e.status] += 1;
    }
    if (e.status === 'active' && e.next_at && e.next_at < data.nowIso) s.overdue += 1;
    enrollment.set(e.journey_id, s);
  }
  if (input.groupBy === 'journey' && data.enrollments) {
    // Journeys with people in them but no sends in the window still show.
    for (const id of enrollment.keys()) {
      if (!groups.has(id)) {
        groups.set(id, { label: { journey: nameOfJourney(id), id }, tally: emptyTally() });
      }
    }
  }

  type GroupRow = Record<string, unknown> & ReturnType<typeof withRates> & { key: string };
  let list = [...groups.entries()].map(
    ([key, g]): GroupRow => ({
      key,
      ...g.label,
      ...withRates(g.tally),
      ...(input.groupBy === 'journey' && enrollment.has(key)
        ? { enrollments: enrollment.get(key) }
        : {}),
    })
  );
  const ranked = input.minSent > 0 ? list.filter((g) => g.sent >= input.minSent) : list;
  const belowMin = list.length - ranked.length;
  list = ranked;
  if (input.chronological) {
    list.sort((a, b) => String(a.key).localeCompare(String(b.key)));
  } else {
    const dir = input.order === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      const av = a[input.sortBy];
      const bv = b[input.sortBy];
      // Groups with no rate (nothing sent) sort last either way.
      if (av === null && bv !== null) return 1;
      if (bv === null && av !== null) return -1;
      return dir * ((Number(av) || 0) - (Number(bv) || 0)) || b.sent - a.sent;
    });
  }
  const shown = list.slice(0, input.limit).map(({ key, ...rest }) => rest);

  const failures = rows
    .filter((r) => r.status === 'failed')
    .sort((a, b) => b.sent_at.localeCompare(a.sent_at));
  const errorRows = failures.slice(0, input.errors).map((r) => ({
    at: easternStamp(r.sent_at),
    template: r.template,
    ...(r.journey_id ? { journey: nameOfJourney(r.journey_id) } : {}),
    ...(r.step_id ? { step: stepName(r.journey_id, r.step_id) } : {}),
    error: redactError(r.error) ?? 'No error recorded',
  }));
  // The same error repeated is one problem: the most common messages, counted.
  const byMessage = new Map<string, number>();
  for (const r of failures) {
    const msg = redactError(r.error) ?? 'No error recorded';
    byMessage.set(msg, (byMessage.get(msg) ?? 0) + 1);
  }
  const topErrors = [...byMessage.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([error, count]) => ({ error, count }));

  const notes: string[] = [];
  if (input.clipped) notes.push(`The email log reaches back ${MAX_DAYS} days at most per read.`);
  if (data.sendsTruncated) {
    notes.push(
      `More than ${MAX_SEND_ROWS} sends in the window; counts cover the newest ${MAX_SEND_ROWS}.`
    );
  }
  if (data.enrollmentsTruncated) notes.push('Enrollment counts were capped.');
  if (belowMin > 0)
    notes.push(`${belowMin} groups with fewer than ${input.minSent} sends left out.`);
  notes.push(
    "Rates are percent: failures per attempt (sent + failed), delivered/opened/clicked/bounced per email sent. Opens are undercounted: open tracking is off, so lead with delivered and clicked. Newsletter copies are here under template newsletter and the issue's campaign slug."
  );

  return {
    from: input.from,
    to: input.to,
    days: input.days,
    ...(input.template || input.journey || input.kind || input.campaign
      ? {
          filters: {
            ...(input.template ? { template: input.template } : {}),
            ...(input.journey ? { journey: input.journey } : {}),
            ...(input.kind ? { kind: input.kind } : {}),
            ...(input.campaign ? { campaign: input.campaign } : {}),
          },
        }
      : {}),
    totals: withRates(totals),
    ...(input.groupBy !== 'none'
      ? {
          groupBy: input.groupBy,
          sortBy: input.sortBy,
          order: input.order,
          count: list.length,
          groups: shown,
        }
      : {}),
    ...(input.errors > 0
      ? { failures: errorRows, ...(topErrors.length > 0 ? { topErrors } : {}) }
      : {}),
    suppressions: {
      newInWindow: Object.values(data.newSuppressions).reduce((n, v) => n + v, 0),
      newByReason: data.newSuppressions,
      ...(data.suppressionsTotal !== null ? { total: data.suppressionsTotal } : {}),
    },
    truncated: list.length > shown.length || failures.length > errorRows.length,
    notes,
    url:
      journeyIds && journeyIds.size === 1
        ? `${JOURNEYS_HREF}/${encodeURIComponent([...journeyIds][0])}`
        : EMAIL_HREF,
  };
}

// --- The read ---

export interface EmailStatsDeps {
  journeys: () => Promise<JourneyRef[]>;
}

const defaultDeps: EmailStatsDeps = {
  journeys: async () =>
    (await loadJourneys()).map((j) => ({
      id: j.id,
      name: j.name,
      steps: j.definition.steps.map((s) => ({ key: s.key, name: s.name })),
    })),
};

export async function readEmailStats(
  db: SupabaseClient,
  _reader: AgentReader,
  raw: Record<string, unknown>,
  deps: EmailStatsDeps = defaultDeps,
  today: string = todayEastern()
): Promise<Record<string, unknown> | ReadError> {
  const input = parseEmailStatsInput(raw, today);
  const journeys = await deps.journeys();

  let journeyIds: Set<string> | null = null;
  if (input.journey) {
    const matches = matchJourneys(journeys, input.journey);
    // A journey since archived is still in the log under its id.
    journeyIds = new Set(matches.length > 0 ? matches.map((j) => j.id) : [input.journey]);
  }

  const startIso = easternToUtc(input.from, '00:00');
  const endIso = easternToUtc(addDays(input.to, 1), '00:00');
  const nowIso = new Date().toISOString();

  const sendsQuery = () => {
    let q = db
      .from('email_sends')
      .select(SEND_COLUMNS)
      .gte('sent_at', startIso)
      .lt('sent_at', endIso);
    if (input.kind) q = q.eq('kind', input.kind);
    if (journeyIds) q = q.in('journey_id', [...journeyIds]);
    // In the query, not only in memory: one newsletter is thousands of rows,
    // which would otherwise crowd the rest of the window out of the row cap.
    if (input.campaign) q = q.ilike('campaign', `%${likeEscape(input.campaign)}%`);
    return q.order('sent_at', { ascending: false }).order('id');
  };
  const wantEnrollments = input.groupBy === 'journey';
  const enrollments = () => {
    const q = db.from('journey_enrollments').select('journey_id, status, next_at');
    return (journeyIds ? q.in('journey_id', [...journeyIds]) : q).order('id');
  };

  const [sendsRes, newSupRes, totalSupRes, enrollRes] = await Promise.all([
    allRows<SendRow>(sendsQuery, MAX_SEND_ROWS),
    allRows<{ reason: string }>(() =>
      db
        .from('email_suppressions')
        .select('reason')
        .gte('created_at', startIso)
        .lt('created_at', endIso)
        .order('email')
    ),
    db.from('email_suppressions').select('id', { count: 'exact', head: true }),
    wantEnrollments
      ? allRows<EnrollmentRow>(enrollments, MAX_ENROLLMENT_ROWS)
      : Promise.resolve(null),
  ]);
  const failed = sendsRes.error ?? newSupRes.error ?? totalSupRes.error ?? enrollRes?.error;
  if (failed) return { error: `Email stats query failed: ${failed.message}`, status: 500 };

  const sends = sendsRes.data;
  const newSuppressions: Record<string, number> = {};
  for (const row of newSupRes.data) {
    newSuppressions[row.reason] = (newSuppressions[row.reason] ?? 0) + 1;
  }
  const enrollmentRows = enrollRes?.data ?? null;

  return shapeEmailStats(
    {
      sends,
      sendsTruncated: sends.length >= MAX_SEND_ROWS,
      newSuppressions,
      suppressionsTotal: totalSupRes.count ?? null,
      journeys,
      enrollments: enrollmentRows,
      enrollmentsTruncated: (enrollmentRows?.length ?? 0) >= MAX_ENROLLMENT_ROWS,
      nowIso,
    },
    input,
    journeyIds
  );
}

export function canReadEmailStats(access: PageAccess): boolean {
  return canViewPage(access, EMAIL_HREF);
}

export const emailStatsRead: AgentRead = {
  canRead: canReadEmailStats,
  noAccess:
    'Email performance is on the Performance view of Emails, which this person does not hold.',
  read: (db, reader, input) => readEmailStats(db, reader, input),
};
