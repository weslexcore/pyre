// The cron job registry. A single hourly QStash schedule hits /api/cron/tick,
// which runs every registered job sequentially inside a shared time budget —
// one schedule entry, one code path for staggering and dry runs.
//
// Job contract: read the world (Momence is the source of truth), decide, act
// idempotently (send-log claims / redis cursors make repeat runs no-ops), and
// return a small summary object for the tick response. A job that overruns the
// budget should persist a resumable cursor (`sweep:{name}:cursor` in redis) and
// pick up on the next tick.

export interface CronJobContext {
  /** When true, report what WOULD happen without sending or writing state. */
  dryRun: boolean;
  /**
   * When true, a job that gates itself on the clock (daily, Monday) runs
   * anyway. Set by `?force=1` on the tick; only meaningful with `?job=`.
   */
  force?: boolean;
  /** Deadline check — jobs should stop cleanly (persisting cursors) when out of time. */
  timeRemainingMs(): number;
}

export interface CronJob {
  name: string;
  run(ctx: CronJobContext): Promise<Record<string, unknown>>;
}

// Lazy imports keep the webhook routes' cold starts free of engine code — the
// registry is only materialized when the cron tick runs.
export const CRON_JOBS: CronJob[] = [
  {
    // Sends what is already due first, so a slow sweep can never hold up
    // emails that are waiting.
    name: 'journey-advance',
    run: async (ctx) => (await import('@/lib/email/journeys/engine')).advanceDueJourneys(ctx),
  },
  {
    name: 'journey-sweeps',
    run: async (ctx) => (await import('@/lib/email/journeys/engine')).runEnrollmentSweeps(ctx),
  },
  {
    // A second pass for the people the sweeps just enrolled, so their first
    // email goes out this tick rather than the next. Idempotent (send keys),
    // and a quick no-op when nothing new is due.
    name: 'journey-advance-new',
    run: async (ctx) => (await import('@/lib/email/journeys/engine')).advanceDueJourneys(ctx),
  },
  {
    // Partner verification upkeep: expire stale requests, quarterly
    // reconciliation email (send_key-gated, so hourly runs are no-ops).
    name: 'partner-maintenance',
    run: async (ctx) => (await import('@/lib/partner/verification')).runPartnerMaintenance(ctx),
  },
  {
    // Referral program upkeep: reconcile conversions the webhook missed,
    // expire stale redemptions/rewards (removing their Momence tags), retry
    // failed tag removals, clean crashed pending rows.
    name: 'referral-maintenance',
    run: async (ctx) => (await import('@/lib/referral/maintenance')).runReferralMaintenance(ctx),
  },
  {
    // Momence → shifts coverage-window sync for staff scheduling. Idempotent;
    // never touches sync_locked/staffed shifts beyond flagging them.
    name: 'sync-shifts',
    run: async (ctx) => {
      const summary = await (await import('@/lib/schedule/sync')).syncShifts({
        dryRun: ctx.dryRun,
      });
      return summary as unknown as Record<string, unknown>;
    },
  },
  {
    // The schedule lint: regular sessions under a special event, untagged
    // sessions, late drafts, duplicates, odd capacities, a schedule running
    // out — emailed to the admins when the list turns up something they have
    // not been told about this week. Once a day at 3am ET, so at most one
    // email a day.
    name: 'schedule-lint',
    run: async (ctx) => {
      const summary = await (await import('@/lib/schedule-lint/job')).runScheduleLint(ctx);
      return summary as unknown as Record<string, unknown>;
    },
  },
  {
    // Daily (first tick at/after 6am ET): pull the Momence total-sales report
    // into Supabase for the business numbers. Runs after sync-shifts so the
    // dashboard's labor join sees fresh shifts.
    name: 'business-report-sync',
    run: async (ctx) => {
      const summary = await (await import('@/lib/reports/sync')).runBusinessReportSync(ctx);
      return summary as unknown as Record<string, unknown>;
    },
  },
  {
    // Daily companion to business-report-sync: the business numbers
    // with no report behind them (attendance, no-shows, occupancy, member
    // counts), swept a week at a time out of the host endpoints. Resumes on
    // later ticks when the shared budget runs out mid-sweep.
    name: 'business-activity-sync',
    run: async (ctx) => {
      const summary = await (await import('@/lib/reports/activity')).runActivityMetricsSync(ctx);
      return summary as unknown as Record<string, unknown>;
    },
  },
  {
    // Once a day: everyone's phone number and tags in Momence, onto the mailing list.
    name: 'mailing-list-momence',
    run: async (ctx) => (await import('@/lib/mailing-list/from-momence')).refreshFromMomence(ctx),
  },
  {
    // Flags lost-and-found items nobody claimed in 30 days as due for
    // donation. Only ever flags — a person confirms the Furbish drop-off.
    name: 'lost-found-sweep',
    run: async (ctx) => {
      const summary = await (await import('@/lib/lost-found/sweep')).runLostFoundSweep(ctx);
      return summary as unknown as Record<string, unknown>;
    },
  },
  {
    // Purges picked-up and donated items, including photos, after 30 days.
    name: 'lost-found-cleanup',
    run: async (ctx) => (await import('@/lib/lost-found/cleanup')).runLostFoundCleanup(ctx),
  },
  {
    // Removes board files that were uploaded but never saved onto a card
    // within a day — an abandoned drawer or a form closed half-filled.
    name: 'board-media-sweep',
    run: async (ctx) => {
      const summary = await (await import('@/lib/boards/card-media')).sweepStagedAttachments(ctx);
      return summary as unknown as Record<string, unknown>;
    },
  },
  {
    // Closes SOP checklist runs left open from an earlier studio day as
    // abandoned, so the run log shows them as left unfinished. The SOP pages
    // already ignore stale runs; this settles the record. Idempotent.
    name: 'sop-run-expiry',
    run: async (ctx) => {
      const db = (await import('@/lib/db')).getDb();
      if (!db) return { skipped: 'no-db' };
      const { abandoned, error } = await (await import('@/lib/sops/runs')).abandonStaleRuns(db, {
        dryRun: ctx.dryRun,
      });
      if (error) throw new Error(`SOP run expiry failed: ${error}`);
      return { abandoned, dryRun: ctx.dryRun };
    },
  },
  {
    // Pyre Agent routines: requests people saved to run on a cadence. Starts
    // each one that is due as a conversation in its owner's history, and
    // settles runs the agent never reported back on. Hour granularity, Eastern.
    name: 'pyre-agent-routines',
    run: async (ctx) => (await import('@/lib/pyre-agent/routines')).runDueRoutines(ctx),
  },
  {
    // Card reminders that are due and have not gone off: the backstop for
    // the QStash message each one is scheduled with (lib/boards/reminders),
    // which normally sends it on the minute. Claimed per card, so never twice.
    name: 'board-reminders',
    run: async (ctx) => (await import('@/lib/boards/reminders')).deliverDueReminders(ctx),
  },
  {
    // Task comments that named Pyre Agent and never got its report back:
    // settled from the audit log, so the task gets a reply either way.
    name: 'pyre-agent-card-mentions',
    run: async (ctx) =>
      (await import('@/lib/pyre-agent/card-mentions')).settleStaleCardMentions(ctx),
  },
  {
    // Emails to Pyre Agent's address that stopped half way: never processed,
    // never reported back on, or the reply not sent. The sender hears either way.
    name: 'pyre-agent-email-runs',
    run: async (ctx) => (await import('@/lib/pyre-agent/inbound-email')).settleStaleEmailRuns(ctx),
  },
  {
    // Monday morning: each employee's locked-in shifts for the week ahead,
    // one deep link per shift. Runs after sync-shifts so the roundup reflects
    // the latest Momence coverage. No-op on every other day/hour.
    name: 'weekly-shifts',
    run: async (ctx) => {
      const summary = await (await import('@/lib/schedule/weekly-shifts')).runWeeklyShiftEmails(
        ctx
      );
      return summary as unknown as Record<string, unknown>;
    },
  },
  {
    // The newsletter: starts a scheduled issue once it's due, and is the
    // backstop for any send whose chain of continuations stopped
    // (lib/email/newsletter/continue.ts). A send runs its own continuations
    // as soon as a run's time is up, so it doesn't wait for the next tick.
    // Last in the list: it takes whatever time the tick has left. Each copy's
    // send_key keeps a resumed send from mailing anyone twice.
    name: 'newsletter-send',
    run: async (ctx) => {
      const summary = await (await import('@/lib/email/newsletter/continue')).sendNewsletters(ctx);
      return summary as unknown as Record<string, unknown>;
    },
  },
];
