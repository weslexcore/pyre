import { createWebhookLogger } from '@pyre/webhook-core';
import { waitUntil } from '@vercel/functions';
import { getDb } from '@/lib/db';
import { verifySvixSignature } from '@/lib/email/svix';
import { json } from '@/lib/http/route';
import {
  parseReceivedEvent,
  processInboundEmail,
  recordInboundEmail,
} from '@/lib/pyre-agent/inbound-email';
import { agentMailbox } from '@/lib/pyre-agent/mailbox';
import { instrumentWebhook, type TracedAPIRoute } from '@/lib/webhooks/instrument';

export const prerender = false;

const log = createWebhookLogger('ResendInbound');

// Email received at Pyre Agent's own address (Resend Inbound, svix-signed,
// its own webhook endpoint and secret: RESEND_INBOUND_WEBHOOK_SECRET). Only
// email.received is handled; anything else is acknowledged and dropped.
//
// The fast part runs here: verify, check the email is to the agent, and
// claim it by Resend's id (a redelivery starts nothing twice). Fetching the
// email, checking the sender and starting the agent run after the answer
// has gone out (waitUntil), so Resend never waits on the agent
// (lib/pyre-agent/inbound-email).

const handler: TracedAPIRoute = async ({ request }, tracer) => {
  // process.env fallback: a secret added in Vercel after the cached build only exists at runtime.
  const secret =
    import.meta.env.RESEND_INBOUND_WEBHOOK_SECRET ?? process.env.RESEND_INBOUND_WEBHOOK_SECRET;
  const mailbox = agentMailbox();
  if (!secret || !mailbox) {
    log.error('RESEND_INBOUND_WEBHOOK_SECRET or AGENT_EMAIL_ADDRESS not configured');
    return json({ error: 'Not configured' }, 503);
  }

  const rawBody = await request.text();
  const verified = await tracer.span('Verify svix signature', async () =>
    verifySvixSignature(rawBody, request.headers, secret)
  );
  if (!verified) return json({ error: 'Unauthorized' }, 401);

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }
  const event = parseReceivedEvent(body);
  if (!event) return json({ ok: true, ignored: 'not an email.received event' });

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  // A database error here is a 500, so Resend retries the delivery.
  const recorded = await tracer.span('Record inbound email', () =>
    recordInboundEmail(db, mailbox, event)
  );
  if (recorded.outcome !== 'recorded') return json({ ok: true, outcome: recorded.outcome });

  waitUntil(processInboundEmail(db, mailbox, recorded.id, recorded.token));
  return json({ ok: true, outcome: 'accepted' });
};

export const POST = instrumentWebhook('resend-inbound', handler);
