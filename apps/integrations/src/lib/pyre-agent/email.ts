// Pyre Agent's send_email: an internal email the agent writes on behalf of
// the person in the conversation — a shift-note digest, a re-order list, a
// heads-up to the team — most often from a saved routine nobody is watching.
//
// Internal only, enforced here rather than trusted to the model: every
// recipient must resolve to an active person on the staff roster ("me", a
// group, a display name, or the email on their staff row). Anything else is
// refused before a single email goes out, so the agent can never write to a
// guest, a vendor, or an address it was fed in a document.
//
// Each email goes through sendTemplate (the dev-mode gate, the send log), as
// the 'pyre-agent-email' template, from the agent's own address when it has
// one (lib/pyre-agent/mailbox). A reply goes back to the conversation or
// routine run that sent it, for everyone who can use Pyre Agent, and to the
// person it is from as well; to that person alone for anyone who cannot.
// Answering is not seeing: recipients are given the conversation only when the
// person asked for that (`shareChat`), and only its owner may.
// An email asked for in plain text (`plain`) skips the branded layout: the
// body goes out as the only part, text alone, with nothing added around
// it — same template key, so the same gate, log and limits apply. The send_key is derived from the session and the email's content, so
// a replayed tool step (eve redelivers after a timeout) cannot send the same
// email twice, and a session may send at most MAX_EMAILS_PER_SESSION distinct
// emails. Recipients come back to the agent by display name — no addresses
// leave the database through it, as with every other Pyre Agent read.
// Server-only.

import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeEmail } from '@/lib/email/address';
import { sendToEach } from '@/lib/email/send-each';
import {
  conversationAccess,
  MAX_SHARED_WITH,
  sharedWith,
  shareWith,
} from '@/lib/knowledge/sharing';
import { pageMentionCandidates } from '@/lib/mentions';
import { absolutizeLinks } from '@/lib/notifications/messages';
import { nameFor, type RosterRow } from '@/lib/notifications/recipients';
import { threadForSentEmail } from './inbound-email';
import { agentMailbox, threadAddress } from './mailbox';
import { PYRE_AGENT_HREF } from './types';

export const TEMPLATE = 'pyre-agent-email';
export const MAX_RECIPIENTS = 40;
export const MAX_EMAILS_PER_SESSION = 10;
export const SUBJECT_MAX = 150;
export const BODY_MAX = 20_000;

/** Groups a recipient may name instead of a person. */
export const RECIPIENT_GROUPS = ['me', 'admins', 'shift leads', 'everyone'] as const;

export interface EmailInput {
  to: string[];
  subject: string;
  bodyMd: string;
  /** Plain text, no branded template: the body is sent as written. */
  plain?: boolean;
  /** Give the recipients this conversation too. Off: they get the email and can answer it. */
  shareChat?: boolean;
}

export type ParsedEmail = { ok: true; email: EmailInput } | { ok: false; error: string };

/** Validate the agent's input: recipients, a one-line subject, a markdown body. */
export function parseEmailInput(input: Record<string, unknown>): ParsedEmail {
  const to = Array.isArray(input.to)
    ? input.to.filter((t): t is string => typeof t === 'string' && !!t.trim()).map((t) => t.trim())
    : [];
  if (to.length === 0) return { ok: false, error: 'Name at least one recipient in "to".' };
  if (to.length > MAX_RECIPIENTS) {
    return { ok: false, error: `At most ${MAX_RECIPIENTS} recipients per email.` };
  }
  const subject =
    typeof input.subject === 'string' ? input.subject.replace(/\s+/g, ' ').trim() : '';
  if (!subject) return { ok: false, error: 'A subject is required.' };
  if (subject.length > SUBJECT_MAX) {
    return { ok: false, error: `The subject is too long (max ${SUBJECT_MAX} characters).` };
  }
  const bodyMd = typeof input.bodyMd === 'string' ? input.bodyMd.trim() : '';
  if (!bodyMd) return { ok: false, error: 'The email needs a body.' };
  if (bodyMd.length > BODY_MAX) {
    return { ok: false, error: `The body is too long (max ${BODY_MAX} characters).` };
  }
  return {
    ok: true,
    email: {
      to,
      subject,
      bodyMd,
      ...(input.plain === true && { plain: true }),
      ...(input.shareChat === true && { shareChat: true }),
    },
  };
}

export type ResolvedRecipients =
  | { ok: true; recipients: string[] }
  | { ok: false; error: string; unknown: string[] };

function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Resolve each requested recipient to the email on an active roster row.
 * Pure over the roster. A name must pick out one person: the full display
 * name, or a first name only one active person has. Unknown or ambiguous
 * entries refuse the whole email, with the roster's names so the agent can
 * correct itself.
 */
export function resolveRecipients(
  rows: RosterRow[],
  senderEmail: string,
  requested: string[]
): ResolvedRecipients {
  const sender = normalizeEmail(senderEmail);
  const reachable = rows.filter((row) => row.active && normalizeEmail(row.email));
  const byEmail = new Map(reachable.map((row) => [normalizeEmail(row.email), row]));
  const emails = new Set<string>();
  const unknown: string[] = [];

  for (const raw of requested) {
    const key = normalizeName(raw);
    if (key === 'me' || key === 'myself') {
      if (sender && byEmail.has(sender)) emails.add(sender);
      else unknown.push(raw);
      continue;
    }
    if (key === 'admins' || key === 'shift leads' || key === 'everyone') {
      const group = reachable.filter((row) =>
        key === 'admins' ? row.is_admin : key === 'shift leads' ? row.is_shift_lead : true
      );
      if (group.length === 0) unknown.push(raw);
      for (const row of group) emails.add(normalizeEmail(row.email));
      continue;
    }
    if (key.includes('@')) {
      // Only an address on an active staff row: never an outside one.
      if (byEmail.has(key)) emails.add(key);
      else unknown.push(raw);
      continue;
    }
    const full = reachable.filter((row) => normalizeName(row.display_name ?? '') === key);
    const match =
      full.length > 0
        ? full
        : reachable.filter((row) => normalizeName(row.display_name ?? '').split(' ')[0] === key);
    if (match.length === 1) emails.add(normalizeEmail(match[0].email));
    else unknown.push(raw);
  }

  if (unknown.length > 0) {
    const names = reachable
      .map((row) => (row.display_name ?? '').trim())
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    return {
      ok: false,
      unknown,
      error:
        `Not a person on the staff roster (or more than one person by that name): ${unknown.join(', ')}. ` +
        'Pyre Agent only emails the team. Use a full name from the roster, or one of: ' +
        `${RECIPIENT_GROUPS.join(', ')}. The roster: ${names.join(', ') || '(empty)'}.`,
    };
  }
  if (emails.size > MAX_RECIPIENTS) {
    return {
      ok: false,
      unknown: [],
      error: `That is ${emails.size} people; at most ${MAX_RECIPIENTS} per email.`,
    };
  }
  return { ok: true, recipients: [...emails].sort() };
}

/** One email's identity within a session: same session, content and recipients → same key. */
export function emailDigest(email: EmailInput, recipients: string[]): string {
  return createHash('sha256')
    .update(
      JSON.stringify([email.subject, email.bodyMd, recipients, ...(email.plain ? ['plain'] : [])])
    )
    .digest('hex')
    .slice(0, 16);
}

/**
 * Dashboard paths in a plain-text body ("/admin/inventory") made absolute,
 * since nothing there is a link to resolve. Markdown links are covered too,
 * should the agent have written one anyway.
 */
export function absolutizePlainPaths(body: string, origin: string): string {
  return body.replace(/(^|[\s(<[])(\/admin(?=[/?#\s)>\].,;:!]|$))/gm, `$1${origin}$2`);
}

export function sendKeyPrefix(sessionId: string): string {
  return `${TEMPLATE}:${sessionId}:`;
}

/** How many distinct emails a session has already sent (one digest per email). */
async function emailsSentInSession(db: SupabaseClient, sessionId: string): Promise<Set<string>> {
  const prefix = sendKeyPrefix(sessionId);
  const { data } = await db
    .from('email_sends')
    .select('send_key')
    .like('send_key', `${prefix.replace(/[\\%_]/g, '\\$&')}%`)
    .limit(1000);
  const digests = new Set<string>();
  for (const row of (data ?? []) as { send_key: string | null }[]) {
    const digest = row.send_key?.slice(prefix.length).split(':')[0];
    if (digest) digests.add(digest);
  }
  return digests;
}

export interface AgentEmailResult {
  subject: string;
  /** Display names it went to. */
  sentTo: string[];
  /** Display names it had already gone to in this session (a replayed call). */
  alreadySent: string[];
  /** Display names it could not reach, and why. */
  notSent: { name: string; reason: string }[];
  /** Display names of those who can read this whole conversation. */
  chatSharedWith?: string[];
  /** Display names of the others it reached: they have the email alone. */
  emailOnly?: string[];
  note?: string;
}

const REASONS: Record<string, string> = {
  'template-not-live':
    'the Pyre Agent email template is not live yet — an admin turns it on at /admin/email-templates (until then only whitelisted addresses receive it)',
  'resend-not-configured': 'email is not configured on this deployment',
  'send-log-unavailable': 'the send log is unavailable, so it was not sent (to avoid duplicates)',
};

/**
 * Send one email to resolved recipients. The routine title, when given, is
 * looked up from the run — only a run the sender owns — never taken from the
 * model.
 */
export async function sendAgentEmail(
  db: SupabaseClient,
  roster: RosterRow[],
  args: {
    senderEmail: string;
    sessionId: string;
    routineRunId: string | null;
    origin: string;
    email: EmailInput;
    recipients: string[];
  }
): Promise<{ ok: true; result: AgentEmailResult } | { ok: false; error: string; status: number }> {
  const { senderEmail, sessionId, email, recipients, origin } = args;
  const sender = normalizeEmail(senderEmail);
  const holders = new Set(pageMentionCandidates(roster, PYRE_AGENT_HREF).map((p) => p.email));
  const { conversationId, ownerEmail, role } = await conversationAccess(db, sender, sessionId);
  const canSee = new Set([ownerEmail, ...(await sharedWith(db, ownerEmail, conversationId))]);
  if (email.shareChat) {
    // Decided before anything is sent: an email cannot promise a chat it does not give.
    if (role !== 'owner') {
      return {
        ok: false,
        status: 403,
        error:
          'Only the person who started this conversation can share it. Nothing was sent; it can go as an email only.',
      };
    }
    for (const to of recipients) if (holders.has(to)) canSee.add(to);
    // Its owner is not one of the people it is shared with.
    if (canSee.size - 1 > MAX_SHARED_WITH) {
      return {
        ok: false,
        status: 422,
        error: `A conversation can be shared with ${MAX_SHARED_WITH} people at most. Nothing was sent; send it as an email only, or to fewer people.`,
      };
    }
  }
  const digest = emailDigest(email, recipients);

  const sent = await emailsSentInSession(db, sessionId);
  if (!sent.has(digest) && sent.size >= MAX_EMAILS_PER_SESSION) {
    return {
      ok: false,
      status: 429,
      error: `This conversation has already sent ${MAX_EMAILS_PER_SESSION} emails, the most one may send. Combine what is left into the answer instead.`,
    };
  }

  let routineTitle: string | undefined;
  if (args.routineRunId) {
    const { data } = await db
      .from('pyre_agent_routine_runs')
      .select('routine_title, owner_email')
      .eq('id', args.routineRunId)
      .maybeSingle();
    const run = data as { routine_title: string; owner_email: string } | null;
    if (run && normalizeEmail(run.owner_email) === normalizeEmail(senderEmail)) {
      routineTitle = run.routine_title;
    }
  }

  const props = {
    senderName: nameFor(roster, senderEmail),
    subject: email.subject,
    bodyMd: email.plain
      ? absolutizePlainPaths(email.bodyMd, origin)
      : absolutizeLinks(email.bodyMd, origin),
    ...(email.plain && { plain: true }),
    ...(routineTitle ? { routineTitle } : {}),
    agentUrl: `${origin}${PYRE_AGENT_HREF}`,
  };
  // From the agent's own address when it has one (AGENT_EMAIL_ADDRESS).
  const mailbox = agentMailbox();
  const answering = recipients.filter((to) => holders.has(to));
  let thread: string | null = null;
  if (mailbox && answering.length > 0) {
    const stored =
      role === 'none'
        ? null
        : await threadForSentEmail(db, {
            key: `${sendKeyPrefix(sessionId)}${digest}`,
            conversationId,
            sessionId,
            ownerEmail,
            subject: email.subject,
            bodyMd: email.bodyMd,
            recipients: answering,
          });
    if (stored) thread = threadAddress(mailbox, stored.token);
  }
  const chatUrl = `${origin}${PYRE_AGENT_HREF}?c=${encodeURIComponent(sessionId)}`;
  /** Where this person's reply goes. */
  const replyTo = (to: string): string | string[] => {
    if (!thread || !holders.has(to)) return sender;
    return to === sender ? thread : [thread, sender];
  };
  const replyReaches = (to: string) =>
    !thread || !holders.has(to) ? 'sender' : to === sender ? 'agent' : 'both';
  const results = await sendToEach(
    recipients,
    (to) => ({
      template: TEMPLATE,
      props: {
        ...props,
        replyReaches: replyReaches(to),
        ...(to !== sender && holders.has(to) && canSee.has(to)
          ? { chatShared: true, agentUrl: chatUrl }
          : {}),
      },
      kind: 'transactional' as const,
      ...(mailbox ? { from: mailbox.from } : {}),
      replyTo: replyTo(to),
      sendKey: `${sendKeyPrefix(sessionId)}${digest}:${to}`,
      campaign: 'pyre-agent',
    }),
    'pyre-agent-email'
  );

  const reached = results
    .filter((r) => r.status === 'sent' || r.reason === 'already-sent')
    .map((r) => r.to);
  // Only with those the email reached: nobody is let in without being told.
  if (email.shareChat) {
    await shareWith(
      db,
      { conversationId, ownerEmail },
      reached.filter((to) => holders.has(to))
    );
  }

  const result: AgentEmailResult = {
    subject: email.subject,
    sentTo: [],
    alreadySent: [],
    notSent: [],
  };
  for (const r of results) {
    const name = nameFor(roster, r.to);
    if (r.status === 'sent') result.sentTo.push(name);
    else if (r.reason === 'already-sent') result.alreadySent.push(name);
    else {
      const reason = r.reason ?? 'unknown';
      result.notSent.push({ name, reason: REASONS[reason] ?? reason });
    }
  }
  if (result.sentTo.length === 0 && result.alreadySent.length === 0) {
    result.note = 'Nothing was delivered. Tell the person why, from notSent.';
  } else {
    const seeing = new Set(await sharedWith(db, ownerEmail, conversationId));
    const others = reached.filter((to) => to !== sender && to !== ownerEmail);
    const given = others.filter((to) => seeing.has(to)).map((to) => nameFor(roster, to));
    const withheld = others.filter((to) => !seeing.has(to)).map((to) => nameFor(roster, to));
    if (given.length > 0) result.chatSharedWith = given;
    if (withheld.length > 0) result.emailOnly = withheld;
    if (others.length > 0) {
      result.note =
        'Tell the person who can read this whole conversation (chatSharedWith) and who has only ' +
        'the email (emailOnly).';
    }
  }
  return { ok: true, result };
}
