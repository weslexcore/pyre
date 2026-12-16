// How one journey is doing over the last 7 / 30 / 90 days: people entering,
// finishing and leaving (and why), and each step's emails — sent, delivered,
// opened, clicked, bounced — plus how often each step was skipped and why,
// and how many people a trigger handed to the journey that it turned away at
// the door, and why. Shared by the Performance tab
// (api/admin/journeys/[id]/performance.ts) and Pyre Agent's journey read
// (lib/pyre-agent/reads/journeys.ts). Counts only: no addresses, so
// email-only (non-customer) enrollments are safe to report. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { JourneyPerformanceResponse, StepPerformance } from './api-types';
import { describeReason } from './reasons';
import { getJourneyRow, toRecord } from './store';

export const PERFORMANCE_DAYS = [7, 30, 90] as const;
const ROW_LIMIT = 50_000;

function topReasons(counts: Map<string, number>, limit = 5) {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([reason, count]) => ({ reason, count }));
}

/** One of the allowed windows, else 30. */
export function performanceDays(raw: unknown): number {
  const n = typeof raw === 'string' ? Number.parseInt(raw, 10) : raw;
  return (PERFORMANCE_DAYS as readonly unknown[]).includes(n) ? (n as number) : 30;
}

/** The journey's numbers for the window, or null when there is no such journey. Throws on a query error. */
export async function journeyPerformance(
  db: SupabaseClient,
  id: string,
  days: number
): Promise<JourneyPerformanceResponse | null> {
  const since = new Date(Date.now() - days * 24 * 3_600_000).toISOString();
  const row = await getJourneyRow(id);
  if (!row) return null;
  const definition = toRecord(row).record?.definition;

  const [entered, ended, active, sends, events, refused, firstEvent] = await Promise.all([
    db
      .from('journey_enrollments')
      .select('id', { count: 'exact', head: true })
      .eq('journey_id', row.id)
      .gte('enrolled_at', since),
    db
      .from('journey_enrollments')
      .select('status, exit_reason')
      .eq('journey_id', row.id)
      .neq('status', 'active')
      .gte('ended_at', since)
      .limit(ROW_LIMIT),
    db
      .from('journey_enrollments')
      .select('id', { count: 'exact', head: true })
      .eq('journey_id', row.id)
      .eq('status', 'active'),
    db
      .from('email_sends')
      .select('step_id, delivered_at, opened_at, clicked_at, bounced_at')
      .eq('journey_id', row.id)
      .eq('status', 'sent')
      .gte('sent_at', since)
      .limit(ROW_LIMIT),
    db
      .from('journey_step_events')
      .select('step_key, detail')
      .eq('journey_id', row.id)
      .eq('kind', 'skipped')
      .gte('created_at', since)
      .limit(ROW_LIMIT),
    db
      .from('journey_step_events')
      .select('detail')
      .eq('journey_id', row.id)
      .eq('kind', 'not-enrolled')
      .gte('created_at', since)
      .limit(ROW_LIMIT),
    db
      .from('journey_step_events')
      .select('created_at')
      .eq('journey_id', row.id)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle(),
  ]);
  for (const res of [entered, ended, active, sends, events, refused, firstEvent]) {
    if (res.error) throw new Error(res.error.message);
  }

  let finished = 0;
  let left = 0;
  const leaveCounts = new Map<string, number>();
  for (const e of (ended.data ?? []) as { status: string; exit_reason: string | null }[]) {
    if (e.status === 'completed') {
      finished += 1;
    } else {
      left += 1;
      // Group "removed by <who>" etc. under one heading.
      const code = (e.exit_reason ?? 'unknown').replace(
        /^(removed-by|restarted-by):.*/,
        '$1:someone'
      );
      const reason = describeReason(code).replace(/ someone$/, ' hand');
      leaveCounts.set(reason, (leaveCounts.get(reason) ?? 0) + 1);
    }
  }

  const byStep = new Map<string, StepPerformance>();
  const stepFor = (key: string): StepPerformance => {
    let s = byStep.get(key);
    if (!s) {
      const def = definition?.steps.find((st) => st.key === key);
      s = {
        key,
        name: def?.name || key,
        archived: def?.archived ?? true,
        sent: 0,
        delivered: 0,
        opened: 0,
        clicked: 0,
        bounced: 0,
        skipped: 0,
        skipReasons: [],
      };
      byStep.set(key, s);
    }
    return s;
  };
  // Every current step appears, in journey order, even with no activity yet.
  for (const st of definition?.steps ?? []) stepFor(st.key);

  const totals = { sent: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0 };
  for (const send of (sends.data ?? []) as {
    step_id: string | null;
    delivered_at: string | null;
    opened_at: string | null;
    clicked_at: string | null;
    bounced_at: string | null;
  }[]) {
    const s = stepFor(send.step_id ?? 'unknown');
    s.sent += 1;
    totals.sent += 1;
    if (send.delivered_at) {
      s.delivered += 1;
      totals.delivered += 1;
    }
    if (send.opened_at) {
      s.opened += 1;
      totals.opened += 1;
    }
    if (send.clicked_at) {
      s.clicked += 1;
      totals.clicked += 1;
    }
    if (send.bounced_at) {
      s.bounced += 1;
      totals.bounced += 1;
    }
  }

  const skipCounts = new Map<string, Map<string, number>>();
  for (const e of (events.data ?? []) as { step_key: string | null; detail: string | null }[]) {
    if (!e.step_key) continue;
    const s = stepFor(e.step_key);
    // A sent-but-not-delivered outcome ("suppressed:...") is logged as skipped too.
    s.skipped += 1;
    const reasons = skipCounts.get(e.step_key) ?? new Map<string, number>();
    const reason = describeReason(e.detail);
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    skipCounts.set(e.step_key, reasons);
  }
  for (const [key, reasons] of skipCounts) stepFor(key).skipReasons = topReasons(reasons, 3);

  const refusedRows = (refused.data ?? []) as { detail: string | null }[];
  const refusalCounts = new Map<string, number>();
  for (const r of refusedRows) {
    // Every failed check has its own message; group them under one heading.
    const code = (r.detail ?? 'unknown').replace(/^check-failed:.*/, 'check-failed');
    const reason = describeReason(code);
    refusalCounts.set(reason, (refusalCounts.get(reason) ?? 0) + 1);
  }

  return {
    days,
    entered: entered.count ?? 0,
    finished,
    left,
    active: active.count ?? 0,
    leaveReasons: topReasons(leaveCounts),
    turnedAway: refusedRows.length,
    turnedAwayReasons: topReasons(refusalCounts),
    totals,
    steps: [...byStep.values()],
    stepLogSince: (firstEvent.data as { created_at: string } | null)?.created_at ?? null,
  };
}
