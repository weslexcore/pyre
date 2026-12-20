// Pyre Agent's send_push: a heads-up the agent sends the person it is
// working for — in a chat, in a routine they saved, or on a task they gave
// it — that lands in their inbox as a Pyre Agent alert and, on every device
// they turned push on for, as a push notification. "Every morning at 7, push
// me who is on today", "let me know when the re-order list is ready".
//
// Only ever to that one person: the recipient is the email on the request
// (stamped by the agents app from the session, never chosen by the model),
// so the agent cannot push to anyone else. Their own switches decide: a
// person who switched Pyre Agent alerts off gets nothing, one who keeps them
// off push gets the inbox row only, and the result says which, so the agent
// can tell them. The link must be a dashboard page they can open
// (lib/pyre-agent/pages resolvePage).
//
// A replayed tool step (eve redelivers after a timeout) does not alert twice:
// the same title and text from the same session within DEDUPE_MS is reported
// as already sent. A session may send at most MAX_ALERTS_PER_SESSION, and a
// person receives at most MAX_ALERTS_PER_HOUR from all their sessions.
// Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { PageAccess } from '@/components/admin/adminTools';
import { createNotificationsAndPush } from '@/lib/notifications/notify';
import { pushConfig } from '@/lib/notifications/push';
import { daysFromNow } from '@/lib/notifications/types';
import { resolvePage } from './pages';

export const TITLE_MAX = 120;
export const BODY_MAX = 300;
export const MAX_ALERTS_PER_SESSION = 10;
export const MAX_ALERTS_PER_HOUR = 20;
const DEDUPE_MS = 10 * 60 * 1000;
const SOURCE_TYPE = 'pyre_agent';
/** An alert is about now: it leaves the inbox after a week. */
const EXPIRES_DAYS = 7;

export interface PushInput {
  title: string;
  body: string;
  url: string | null;
}

export type ParsedPush = { ok: true; push: PushInput } | { ok: false; error: string };

function oneLine(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

/** Validate the agent's input: a short title, optional text, an optional link. */
export function parsePushInput(input: Record<string, unknown>): ParsedPush {
  const title = oneLine(input.title);
  if (!title) return { ok: false, error: 'A title is required: one short line.' };
  if (title.length > TITLE_MAX) {
    return { ok: false, error: `The title is too long (max ${TITLE_MAX} characters).` };
  }
  const body = oneLine(input.body);
  if (body.length > BODY_MAX) {
    return {
      ok: false,
      error: `The text is too long (max ${BODY_MAX} characters): a push is a heads-up, link the detail.`,
    };
  }
  const url = typeof input.url === 'string' && input.url.trim() ? input.url.trim() : null;
  return { ok: true, push: { title, body, url } };
}

export type PushResult =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; error: string; status: number };

/** Send one alert to `email` from the session `sessionId`. */
export async function sendAgentPush(
  db: SupabaseClient,
  access: PageAccess,
  opts: { email: string; sessionId: string; push: PushInput; now?: Date }
): Promise<PushResult> {
  const { email, sessionId, push } = opts;
  const now = opts.now ?? new Date();

  let href: string | null = null;
  if (push.url) {
    const page = resolvePage(access, push.url);
    if (!page.ok) return { ok: false, error: page.error, status: page.status };
    href = page.url;
  }

  // Replays and limits: this person's recent alerts.
  const hourAgo = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
  const { data: recent, error: recentError } = await db
    .from('staff_notifications')
    .select('title, body, source_id, created_at')
    .eq('recipient_email', email)
    .eq('kind', 'agent_alert')
    .gte('created_at', hourAgo)
    .order('created_at', { ascending: false })
    .limit(100);
  if (recentError) return { ok: false, error: recentError.message, status: 500 };
  const rows = (recent ?? []) as {
    title: string;
    body: string;
    source_id: string;
    created_at: string;
  }[];
  const dedupeAfter = new Date(now.getTime() - DEDUPE_MS).toISOString();
  if (
    rows.some(
      (r) =>
        r.source_id === sessionId &&
        r.title === push.title &&
        r.body === push.body &&
        r.created_at >= dedupeAfter
    )
  ) {
    return {
      ok: true,
      result: { alreadySent: true, note: 'This alert was already sent a moment ago.' },
    };
  }
  if (rows.length >= MAX_ALERTS_PER_HOUR) {
    return {
      ok: false,
      error: `They have had ${MAX_ALERTS_PER_HOUR} alerts in the last hour; nothing more was sent. Put the rest in your answer.`,
      status: 429,
    };
  }
  const { count, error: countError } = await db
    .from('staff_notifications')
    .select('id', { count: 'exact', head: true })
    .eq('recipient_email', email)
    .eq('kind', 'agent_alert')
    .eq('source_type', SOURCE_TYPE)
    .eq('source_id', sessionId);
  if (countError) return { ok: false, error: countError.message, status: 500 };
  if ((count ?? 0) >= MAX_ALERTS_PER_SESSION) {
    return {
      ok: false,
      error: `This conversation has already sent ${MAX_ALERTS_PER_SESSION} alerts; nothing more was sent.`,
      status: 429,
    };
  }

  const { written, push: outcome } = await createNotificationsAndPush(db, [email], {
    kind: 'agent_alert',
    title: push.title,
    body: push.body,
    href,
    source: { type: SOURCE_TYPE, id: sessionId },
    expiresAt: daysFromNow(EXPIRES_DAYS, now.getTime()),
  });

  if (written.length === 0) {
    return {
      ok: true,
      result: {
        sent: false,
        inbox: false,
        push: false,
        note: 'Nothing was sent: they have switched Pyre Agent alerts off in their notification preferences (/admin/notifications). Tell them, and give the news in your answer instead.',
      },
    };
  }

  const person = outcome.people.get(email);
  const base = { sent: true, inbox: true, title: push.title, ...(href ? { url: href } : {}) };
  if (!outcome.configured || !pushConfig()) {
    return {
      ok: true,
      result: {
        ...base,
        push: false,
        note: 'It is in their inbox (the bell). Push notifications are not set up on this site yet, so no device was alerted.',
      },
    };
  }
  if (person && !person.wanted) {
    return {
      ok: true,
      result: {
        ...base,
        push: false,
        note: 'It is in their inbox (the bell). They keep Pyre Agent alerts off push, so no device was alerted; they can change that on /admin/notifications.',
      },
    };
  }
  if (!person || person.devices === 0) {
    return {
      ok: true,
      result: {
        ...base,
        push: false,
        note: 'It is in their inbox (the bell), but they have not turned push notifications on for any device. They can on /admin/notifications (on an iPhone, after adding the dashboard to the home screen).',
      },
    };
  }
  return {
    ok: true,
    result: {
      ...base,
      push: person.delivered > 0,
      devices: person.devices,
      delivered: person.delivered,
      note:
        person.delivered > 0
          ? `Pushed to ${person.delivered} of their ${person.devices} device${person.devices === 1 ? '' : 's'}, and it is in their inbox.`
          : 'It is in their inbox, but no device accepted the push just now.',
    },
  };
}
