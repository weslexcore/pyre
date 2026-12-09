import type { CronJobContext } from '@/lib/cron/jobs';
import { getDb } from '@/lib/db';
import { appOrigin } from '@/lib/origins';
import { workerQueue } from '@/lib/qstash';
import { type NewsletterSendSummary, runNewsletterSends } from './send-job';

// Keeps a newsletter going until everyone has it, instead of a slice an hour.
// One function can send for about 40 seconds; when a run stops with people
// left, it queues the next run on QStash (/api/newsletter/continue), which
// starts within seconds. Each run picks up from the issue's cursor.
//
// Every way a send starts goes through sendNewsletters: the admin's "send
// now", the hourly tick (scheduled issues, and the backstop), and the
// continuation itself. Without QStash (local dev, E2E) nothing is queued and
// the hourly tick carries on as before.
//
// The chain can't run away: a run that made no progress (Resend down, the
// content broken) doesn't queue another, so a stuck issue is retried by the
// hourly tick, not every few seconds. Progress is something that lasts: a copy
// sent or closed, or the cursor further down the list. Finding copies an
// earlier run sent is not progress: behind a batch Resend keeps refusing, the
// batches after it are found sent on every run, with the cursor where it was. QStash runs the continuations one at a
// time (flow control), and the send lock in send-job.ts covers the rest.

/** The time a continuation run sends for, under the function's 60s limit. */
export const NEWSLETTER_RUN_BUDGET_MS = 50_000;

const CONTINUE_RETRIES = 3;

export function newsletterContinueUrl(): string {
  return `${appOrigin()}/api/newsletter/continue`;
}

export type ContinueOutcome =
  | { queued: true; messageId: string }
  | { queued: false; reason: string };

export type NewsletterRunSummary = NewsletterSendSummary & { continued: ContinueOutcome };

/** Run the due newsletters, then queue the next run if any still has people left. */
export async function sendNewsletters(
  ctx: CronJobContext,
  options: { onlyId?: string } = {}
): Promise<NewsletterRunSummary> {
  const summary = await runNewsletterSends(ctx, options);
  return { ...summary, continued: await continueIfUnfinished(summary) };
}

/** Whether this run left any issue further along than it found it. */
export function madeProgress(summary: NewsletterSendSummary): boolean {
  return summary.issues.some((i) => i.finished || i.advanced);
}

async function continueIfUnfinished(summary: NewsletterSendSummary): Promise<ContinueOutcome> {
  if (summary.dryRun) return { queued: false, reason: 'dry-run' };
  // already-sending: the run holding the lock queues its own continuation.
  if (summary.skipped) return { queued: false, reason: summary.skipped };
  if (!madeProgress(summary)) return { queued: false, reason: 'no-progress' };

  const db = getDb();
  if (!db) return { queued: false, reason: 'no-db' };
  const { count, error } = await db
    .from('newsletters')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'sending')
    .or(`send_after.is.null,send_after.lte.${new Date().toISOString()}`);
  if (error) {
    console.error(`[Newsletter] Could not check for unfinished sends: ${error.message}`);
    return { queued: false, reason: 'db-error' };
  }
  if (!count) return { queued: false, reason: 'all-sent' };

  try {
    const queue = await workerQueue();
    if (!queue) return { queued: false, reason: 'no-qstash' };
    const { messageId } = await queue.client.publishJSON({
      url: newsletterContinueUrl(),
      body: {},
      retries: CONTINUE_RETRIES,
      flowControl: { key: 'newsletter-send', parallelism: 1 },
      headers: queue.headers,
    });
    return { queued: true, messageId };
  } catch (error) {
    // The hourly tick still carries on from the cursor.
    console.error('[Newsletter] Could not queue the next run:', error);
    return { queued: false, reason: 'qstash-error' };
  }
}
