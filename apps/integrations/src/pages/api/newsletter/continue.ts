// The newsletter's next run: QStash calls this when a send stopped with people
// left (lib/email/newsletter/continue.ts), and it sends for most of a
// function's time, then queues the next one if the list still isn't done.
//
//   POST {} -> 200 { issues, continued } | 200 { skipped } | 503 on a failed run
//
// Auth: Bearer CRON_SECRET, forwarded by QStash (same as the cron tick).

import type { APIRoute } from 'astro';
import { isCronAuthorized, unauthorizedResponse } from '@/lib/cron/auth';
import { NEWSLETTER_RUN_BUDGET_MS, sendNewsletters } from '@/lib/email/newsletter/continue';
import { json } from '@/lib/http/route';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!isCronAuthorized(request)) return unauthorizedResponse();

  const started = Date.now();
  try {
    const summary = await sendNewsletters({
      dryRun: false,
      timeRemainingMs: () => NEWSLETTER_RUN_BUDGET_MS - (Date.now() - started),
    });
    return json(summary);
  } catch (error) {
    // QStash retries a non-2xx with backoff; nothing was lost, the cursor holds.
    console.error('[Newsletter] Continuation run failed', error);
    return json({ error: error instanceof Error ? error.message : String(error) }, 503);
  }
};
