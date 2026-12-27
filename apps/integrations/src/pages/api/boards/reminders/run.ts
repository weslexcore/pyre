// The reminder worker: QStash posts here at a card's remind_at, for every
// message lib/boards/reminders scheduleReminder publishes, and retries with
// backoff on any non-2xx. Delivery claims the reminder before sending, so a
// retry, a duplicate message, or the hourly sweep never sends it twice.
//
//   POST { cardId, at } → 200 { state, … }
//                         503 when it could not be delivered, or the message
//                         came too early (retried)
//
// Auth: Bearer CRON_SECRET, forwarded by QStash (same as the cron tick).

import type { APIRoute } from 'astro';
import { deliverReminder } from '@/lib/boards/reminders';
import { isCronAuthorized, unauthorizedResponse } from '@/lib/cron/auth';
import { getDb } from '@/lib/db';
import { isUuid } from '@/lib/http/json';
import { json } from '@/lib/http/route';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!isCronAuthorized(request)) return unauthorizedResponse();

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    // A malformed job will never parse; a 4xx would only be retried, so ack.
    return json({ skipped: 'invalid body' });
  }
  const { cardId, at } = body;
  if (!isUuid(cardId) || typeof at !== 'string' || !Number.isFinite(Date.parse(at))) {
    return json({ skipped: 'invalid job' });
  }

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  try {
    const outcome = await deliverReminder(db, cardId, { expectedAt: at });
    // Acknowledged, an early message would leave the reminder to the sweep.
    const early = outcome.state === 'skipped' && outcome.reason === 'not-due';
    return json(outcome, early ? 503 : 200);
  } catch (error) {
    console.error(`[reminders] card ${cardId} failed:`, error);
    return json({ error: 'Reminder delivery failed' }, 503);
  }
};
