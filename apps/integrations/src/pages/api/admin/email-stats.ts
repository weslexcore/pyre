// Aggregated email-system stats for the admin dashboard (/admin).
// Reads the three durable stores the email engine writes — email_sends,
// email_suppressions, journey_enrollments — via the service-role client, so
// the route itself must stay behind requirePage. Read-only. Postgres does the
// counting (email_performance_counts): a request returns at most 1000 rows.

import type { APIRoute } from 'astro';
import { requirePage } from '@/lib/auth/admin';
import { getDb } from '@/lib/db';
import { loadJourneys } from '@/lib/email/journeys/store';
import { json } from '@/lib/http/route';

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_DAYS = 7;
const MAX_DAYS = 90;
const DEFAULT_DAYS = 14;

const RECENT_LIMIT = 25;

type SendStatus = 'sent' | 'skipped' | 'suppressed' | 'failed';

interface StatusCounts {
  sent: number;
  failed: number;
  suppressed: number;
  skipped: number;
}

/** What email_performance_counts returns. */
interface PerformanceCounts {
  sends: {
    day: string;
    template: string;
    status: string;
    kind: string;
    journey_id: string | null;
    sends: number;
  }[];
  suppressions: { reason: string; total: number; recent: number }[];
  enrollments: {
    journey_id: string;
    status: 'active' | 'completed' | 'exited';
    people: number;
    overdue: number;
    next_due_at: string | null;
  }[];
}

function emptyCounts(): StatusCounts {
  return { sent: 0, failed: 0, suppressed: 0, skipped: 0 };
}

function dayKey(iso: string): string {
  return iso.slice(0, 10); // YYYY-MM-DD (UTC)
}

export const GET: APIRoute = async ({ cookies, url }) => {
  const gate = await requirePage(cookies, '/admin/email');
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) {
    return json({ error: 'Supabase not configured' }, 503);
  }

  const daysRaw = Number.parseInt(url.searchParams.get('days') ?? '', 10);
  const days = Number.isNaN(daysRaw)
    ? DEFAULT_DAYS
    : Math.min(MAX_DAYS, Math.max(MIN_DAYS, daysRaw));

  const now = Date.now();
  const cutoffIso = new Date(now - days * DAY_MS).toISOString();
  const nowIso = new Date(now).toISOString();

  const [
    countsRes,
    recentIssuesRes,
    recentSendsRes,
    recentSuppressionsRes,
    upcomingRes,
    recentEnrollmentsRes,
  ] = await Promise.all([
    db.rpc('email_performance_counts', { p_since: cutoffIso }),
    db
      .from('email_sends')
      .select('id, email, template, kind, journey_id, step_id, campaign, status, error, sent_at')
      .in('status', ['failed', 'suppressed'])
      .order('sent_at', { ascending: false })
      .limit(RECENT_LIMIT),
    db
      .from('email_sends')
      .select('id, email, template, kind, journey_id, step_id, campaign, status, error, sent_at')
      .order('sent_at', { ascending: false })
      .limit(RECENT_LIMIT),
    db
      .from('email_suppressions')
      .select('email, reason, source, created_at')
      .order('created_at', { ascending: false })
      .limit(10),
    db
      .from('journey_enrollments')
      .select('id, journey_id, email, current_step_key, next_at')
      .eq('status', 'active')
      .not('next_at', 'is', null)
      .order('next_at', { ascending: true })
      .limit(15),
    db
      .from('journey_enrollments')
      .select('id, journey_id, email, current_step_key, status, exit_reason, enrolled_at')
      .order('enrolled_at', { ascending: false })
      .limit(10),
  ]);

  const firstError =
    countsRes.error ??
    recentIssuesRes.error ??
    recentSendsRes.error ??
    recentSuppressionsRes.error ??
    upcomingRes.error ??
    recentEnrollmentsRes.error;

  if (firstError) {
    console.error('[EmailStats] Query failed:', firstError.message);
    return json({ error: 'Query failed' }, 500);
  }

  const { sends, suppressions, enrollments } = countsRes.data as PerformanceCounts;

  // --- Sends: totals, daily series (zero-filled), per-template breakdown ---

  const totals = emptyCounts();
  const byDay = new Map<string, StatusCounts>();
  const byTemplate = new Map<string, StatusCounts & { kind: string; journeyId: string | null }>();

  for (let i = 0; i < days; i++) {
    byDay.set(dayKey(new Date(now - i * DAY_MS).toISOString()), emptyCounts());
  }

  for (const row of sends) {
    const status = row.status as SendStatus;
    // A newsletter copy is 'pending' for the moment between its claim and
    // Resend's answer: not an outcome yet, so not counted.
    if (!(status in totals)) continue;
    totals[status] += row.sends;

    const day = byDay.get(row.day);
    if (day) day[status] += row.sends;

    let template = byTemplate.get(row.template);
    if (!template) {
      template = { ...emptyCounts(), kind: row.kind, journeyId: row.journey_id };
      byTemplate.set(row.template, template);
    }
    template[status] += row.sends;
  }

  const attempted = totals.sent + totals.failed;
  const daily = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, counts]) => ({ date, ...counts }));

  const templates = [...byTemplate.entries()]
    .map(([template, counts]) => ({ template, ...counts }))
    .sort((a, b) => b.sent + b.failed - (a.sent + a.failed));

  // --- Suppressions: all-time by reason + new inside the window ---

  const byReason: Record<string, number> = {};
  const newByReason: Record<string, number> = {};
  let newInWindow = 0;
  for (const { reason, total, recent } of suppressions) {
    byReason[reason] = total;
    if (recent > 0) newByReason[reason] = recent;
    newInWindow += recent;
  }

  // --- Journeys: enrollment state per journey, seeded from the registry so
  // defined-but-empty journeys still show up ---

  const journeyStats = new Map<
    string,
    {
      active: number;
      completed: number;
      exited: number;
      overdue: number;
      nextDueAt: string | null;
    }
  >();
  const registered = await loadJourneys();
  for (const journey of registered) {
    journeyStats.set(journey.id, {
      active: 0,
      completed: 0,
      exited: 0,
      overdue: 0,
      nextDueAt: null,
    });
  }

  for (const row of enrollments) {
    let stats = journeyStats.get(row.journey_id);
    if (!stats) {
      // Enrollment rows for a journey since removed from the registry.
      stats = { active: 0, completed: 0, exited: 0, overdue: 0, nextDueAt: null };
      journeyStats.set(row.journey_id, stats);
    }
    stats[row.status] += row.people;
    stats.overdue += row.overdue;
    if (row.next_due_at) stats.nextDueAt = row.next_due_at;
  }

  const registry = new Map(registered.map((j) => [j.id, j]));
  const journeys = [...journeyStats.entries()].map(([id, stats]) => ({
    id,
    kind: registry.has(id) ? ('marketing' as const) : null,
    stepCount: registry.get(id)?.definition.steps.filter((s) => !s.archived).length ?? null,
    registered: registry.has(id),
    ...stats,
  }));

  const body = {
    generatedAt: nowIso,
    days,
    totals: {
      ...totals,
      attempted,
      failureRate: attempted > 0 ? totals.failed / attempted : 0,
    },
    daily,
    templates,
    recentIssues: recentIssuesRes.data ?? [],
    recentSends: recentSendsRes.data ?? [],
    suppressions: {
      total: suppressions.reduce((sum, row) => sum + row.total, 0),
      byReason,
      newInWindow,
      newByReason,
      recent: recentSuppressionsRes.data ?? [],
    },
    journeys,
    upcomingSteps: upcomingRes.data ?? [],
    recentEnrollments: recentEnrollmentsRes.data ?? [],
  };

  return json(body);
};
