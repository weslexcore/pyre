// Emailing Pyre Agent. Staff write to the agent's own address
// (AGENT_EMAIL_ADDRESS, received through Resend Inbound), and the agent
// answers by email in the same thread. It works like naming the agent in a
// task comment (lib/pyre-agent/card-mentions): the email opens a Pyre Agent
// conversation as the person who sent it, with the access they have now, and
// the agent reports back when its turn ends (pyre-agents posts to
// /api/agent/email-runs), at which point its answer is emailed back to them.
//
// An email thread is one conversation (public.pyre_agent_email_threads). Its
// token rides in the agent's Reply-To (agent+<token>@…), so a reply continues
// it. Only the thread's owner can continue it; anyone else on the thread who
// writes in starts a conversation of their own.
//
// Email is easy to forge, so nothing reaches the agent until:
//   1. it is to the agent's address and is not automated (auto-replies,
//      bounces and list mail are never answered, so no mail loops);
//   2. the From address is an active person on the staff roster with Pyre
//      Agent on their dashboard;
//   3. a mail server we trust (AGENT_EMAIL_AUTHSERV_IDS) vouches for the From
//      domain: DMARC, or aligned DKIM or SPF (lib/pyre-agent/mailbox);
//   4. that person has sent fewer than MAX_PER_HOUR emails in the last hour.
// A rejected email is logged with its reason and gets no answer, so nobody
// can use the address to send mail at someone else (backscatter).
//
// Each email is a row in public.pyre_agent_inbound_emails, claimed by
// Resend's email id, so a redelivered webhook starts nothing twice. A run the
// agent never reports on is settled by the hourly tick from the audit log.
// Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage } from '@/components/admin/adminTools';
import { agentsEveConfig } from '@/lib/agent/eve-config';
import { getAccess, listStaff } from '@/lib/auth/access';
import type { CronJobContext } from '@/lib/cron/jobs';
import { getResend } from '@/lib/email/resend';
import { sendTemplate } from '@/lib/email/send';
import { buildCarryOver } from '@/lib/knowledge/carry';
import { conversationTurns, linkSession } from '@/lib/knowledge/conversation';
import {
  buildEmailMessage,
  EMAIL_BODY_MAX,
  type EmailMessageContext,
  knowledgeHeaders,
  knowledgeScopeForAccess,
} from '@/lib/knowledge/scope';
import { absolutizeLinks } from '@/lib/notifications/messages';
import { appOrigin } from '@/lib/origins';
import { readEveSessionTail, sendEveFollowUp, startEveSession } from '@/lib/schedule/eve-session';
import {
  type AgentMailbox,
  agentMailbox,
  agentRecipient,
  automatedReason,
  bareAddress,
  checkSender,
  headerValues,
  htmlToText,
  messageIdOf,
  newThreadToken,
  parseRawHeaders,
  replySubject,
  stripQuotedReply,
  threadAddress,
  threadingHeaders,
  trustedAuthServIds,
} from './mailbox';
import { PYRE_AGENT_HREF } from './types';

export const INBOUND_TABLE = 'pyre_agent_inbound_emails';
export const THREADS_TABLE = 'pyre_agent_email_threads';
export const REPLY_TEMPLATE = 'pyre-agent-reply';
/** Emails one person may send the agent in an hour; the rest are logged and dropped. */
export const MAX_PER_HOUR = 20;
/** A run the agent has not reported on in this long is settled from the audit log. */
const STALE_MS = 30 * 60 * 1000;
/** Bytes of the raw message read for its headers; the body is fetched as text and HTML. */
const RAW_HEADER_BYTES = 128 * 1024;

export interface InboundEmailRow {
  id: string;
  resend_email_id: string;
  from_address: string;
  asker_email: string | null;
  subject: string;
  message_id: string | null;
  thread_id: string | null;
  status: 'received' | 'running' | 'answered' | 'failed' | 'rejected' | 'ignored';
  reason: string | null;
  session_id: string | null;
  reply_resend_id: string | null;
  error: string | null;
  received_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface EmailThreadRow {
  id: string;
  token: string;
  owner_email: string;
  subject: string;
  conversation_id: string | null;
  session_id: string | null;
  message_ids: string[];
  created_at: string;
  updated_at: string;
}

/** The part of Resend's email.received event this needs. */
export interface ReceivedEvent {
  emailId: string;
  from: string;
  /** Envelope recipients when Resend gives them, else To and Cc. */
  recipients: string[];
  subject: string;
  messageId: string | null;
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** The received email from a webhook body, or null when it is not an email.received event. */
export function parseReceivedEvent(body: unknown): ReceivedEvent | null {
  const event = body as { type?: unknown; data?: Record<string, unknown> } | null;
  if (event?.type !== 'email.received' || !event.data) return null;
  const data = event.data;
  const emailId = typeof data.email_id === 'string' ? data.email_id.trim() : '';
  if (!emailId || emailId.length > 200) return null;
  const receivedFor = strings(data.received_for);
  return {
    emailId,
    from: typeof data.from === 'string' ? data.from.slice(0, 320) : '',
    recipients: receivedFor.length > 0 ? receivedFor : [...strings(data.to), ...strings(data.cc)],
    subject:
      typeof data.subject === 'string'
        ? data.subject.replace(/\s+/g, ' ').trim().slice(0, 300)
        : '',
    messageId: messageIdOf(typeof data.message_id === 'string' ? data.message_id : null),
  };
}

export type RecordOutcome =
  | { outcome: 'not-for-agent' }
  | { outcome: 'duplicate' }
  | { outcome: 'recorded'; id: string; token: string | null };

/**
 * Claim a received email: the webhook's fast part. Mail to other addresses
 * on the domain is not the agent's and leaves no row.
 */
export async function recordInboundEmail(
  db: SupabaseClient,
  mailbox: AgentMailbox,
  event: ReceivedEvent
): Promise<RecordOutcome> {
  const recipient = agentRecipient(mailbox, event.recipients);
  if (!recipient.addressed) return { outcome: 'not-for-agent' };
  const { data, error } = await db
    .from(INBOUND_TABLE)
    .insert({
      resend_email_id: event.emailId,
      from_address: event.from,
      subject: event.subject,
      message_id: event.messageId,
    })
    .select('id')
    .single();
  if (error) {
    if (error.code === '23505') return { outcome: 'duplicate' };
    throw new Error(error.message);
  }
  return { outcome: 'recorded', id: (data as { id: string }).id, token: recipient.token };
}

async function update(
  db: SupabaseClient,
  id: string,
  change: Partial<Omit<InboundEmailRow, 'id' | 'resend_email_id'>>
): Promise<void> {
  const { error } = await db
    .from(INBOUND_TABLE)
    .update({
      ...change,
      ...(change.error ? { error: change.error.slice(0, 1000) } : {}),
      ...(change.reason ? { reason: change.reason.slice(0, 200) } : {}),
    })
    .eq('id', id);
  if (error) console.error('[agent-email] could not update the inbound email:', error.message);
}

/** Logged, never answered. */
function reject(
  db: SupabaseClient,
  id: string,
  status: 'rejected' | 'ignored',
  reason: string,
  askerEmail?: string | null
): Promise<void> {
  console.info(`[agent-email] ${status} ${id}: ${reason}`);
  return update(db, id, {
    status,
    reason,
    finished_at: new Date().toISOString(),
    ...(askerEmail ? { asker_email: askerEmail } : {}),
  });
}

/** The raw message's headers, in order; null when Resend gives no raw copy. */
async function rawHeaders(url: string | undefined | null): Promise<[string, string][] | null> {
  if (!url) return null;
  try {
    const response = await fetch(url);
    if (!response.ok || !response.body) return null;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (text.length < RAW_HEADER_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (/\r?\n\r?\n/.test(text)) break;
    }
    await reader.cancel().catch(() => {});
    return parseRawHeaders(text);
  } catch (error) {
    console.warn('[agent-email] could not read the raw message:', error);
    return null;
  }
}

/** The new words of an email, from its text part (or its HTML when it has none). */
export function emailBody(email: { text: string | null; html: string | null }): string {
  const text = email.text?.trim() ? email.text : email.html ? htmlToText(email.html) : '';
  const body = stripQuotedReply(text);
  return body.length > EMAIL_BODY_MAX ? `${body.slice(0, EMAIL_BODY_MAX - 1).trimEnd()}…` : body;
}

async function loadThread(
  db: SupabaseClient,
  token: string | null,
  owner: string
): Promise<EmailThreadRow | null> {
  if (!token) return null;
  const { data } = await db.from(THREADS_TABLE).select('*').eq('token', token).maybeSingle();
  const thread = data as EmailThreadRow | null;
  // Someone else on the thread writing in starts their own conversation.
  return thread && thread.owner_email === owner ? thread : null;
}

async function createThread(
  db: SupabaseClient,
  owner: string,
  subject: string
): Promise<EmailThreadRow> {
  const { data, error } = await db
    .from(THREADS_TABLE)
    .insert({ token: newThreadToken(), owner_email: owner, subject: subject.slice(0, 300) })
    .select('*')
    .single();
  if (error) throw new Error(`Could not start the email thread: ${error.message}`);
  return data as EmailThreadRow;
}

/**
 * Open the thread's conversation for this email, or continue it: the same
 * session while it is open, a new one carrying what was said when it has
 * ended. 'busy' when the thread's last email is still being answered.
 */
async function openConversation(
  db: SupabaseClient,
  runId: string,
  thread: EmailThreadRow,
  asker: string,
  context: Omit<EmailMessageContext, 'followUp' | 'earlier'>,
  scope: Awaited<ReturnType<typeof knowledgeScopeForAccess>>
): Promise<{ ok: true; sessionId: string } | { ok: false; error: string; busy?: boolean }> {
  const config = agentsEveConfig(knowledgeHeaders(scope, undefined, undefined, runId));
  if (!config)
    return {
      ok: false,
      error: 'Pyre Agent is not configured (AGENTS_BASE_URL / EVE_CHANNEL_SECRET)',
    };

  if (thread.session_id) {
    const tail = await readEveSessionTail(config, thread.session_id);
    if (tail.state === 'running')
      return { ok: false, busy: true, error: 'The thread was mid-turn' };
    if (tail.state === 'waiting') {
      const sent = await sendEveFollowUp(
        config,
        thread.session_id,
        buildEmailMessage({ ...context, followUp: true })
      );
      if (sent.ok) return { ok: true, sessionId: thread.session_id };
      if (sent.reason === 'running')
        return { ok: false, busy: true, error: 'The thread was mid-turn' };
      if (sent.reason === 'error') return { ok: false, error: sent.detail };
    }
    // Its session has ended: a new one is handed the conversation so far.
    const conversationId = thread.conversation_id ?? thread.session_id;
    const carried = buildCarryOver(await conversationTurns(db, asker, conversationId));
    const sessionId = await startEveSession(
      config,
      buildEmailMessage({ ...context, ...(carried ? { earlier: carried.block } : {}) })
    );
    if (!sessionId) return { ok: false, error: 'The agent did not return a session' };
    await linkSession(db, {
      sessionId,
      conversationId,
      email: asker,
      carriedTurns: carried?.count ?? 0,
    });
    return { ok: true, sessionId };
  }

  const sessionId = await startEveSession(config, buildEmailMessage(context));
  if (!sessionId) return { ok: false, error: 'The agent did not return a session' };
  return { ok: true, sessionId };
}

const BUSY_REPLY =
  "I'm still working on your last email in this thread. Send this again once I've replied.";
const FAILED_REPLY =
  'I could not finish an answer to this. Reply to try again, or ask on the Pyre Agent page.';
const NO_ACCESS_REPLY =
  "Pyre Agent isn't on your dashboard, so I can't answer emails from you yet. An admin can add it for you.";

/**
 * Everything after the webhook has answered: fetch the email, check it, and
 * start the agent. Never throws: a failure is logged on the row.
 */
export async function processInboundEmail(
  db: SupabaseClient,
  mailbox: AgentMailbox,
  runId: string,
  token: string | null
): Promise<void> {
  try {
    const { data: rowData } = await db
      .from(INBOUND_TABLE)
      .select('*')
      .eq('id', runId)
      .maybeSingle();
    const row = rowData as InboundEmailRow | null;
    if (row?.status !== 'received') return;

    const resend = getResend();
    if (!resend) {
      await update(db, runId, {
        status: 'failed',
        error: 'RESEND_API_KEY is not configured',
        finished_at: new Date().toISOString(),
      });
      return;
    }
    const { data: email, error } = await resend.emails.receiving.get(row.resend_email_id);
    if (error || !email) {
      await update(db, runId, {
        status: 'failed',
        error: `Could not fetch the email from Resend: ${error?.message ?? 'not found'}`,
        finished_at: new Date().toISOString(),
      });
      return;
    }

    const from = bareAddress(email.from);
    const headers = (await rawHeaders(email.raw?.download_url)) ?? email.headers ?? {};

    const automated = automatedReason(headers, from, mailbox);
    if (automated) return reject(db, runId, 'ignored', automated);

    const roster = await listStaff();
    if (!roster) {
      await update(db, runId, {
        status: 'failed',
        error: 'The staff roster is unavailable',
        finished_at: new Date().toISOString(),
      });
      return;
    }
    const staff = roster.find((person) => person.active && person.email === from);
    if (!staff) return reject(db, runId, 'rejected', 'not-staff');

    const sender = checkSender(
      headerValues(headers, 'authentication-results'),
      from,
      trustedAuthServIds()
    );
    if (!sender.ok) return reject(db, runId, 'rejected', `unverified: ${sender.reason}`, from);

    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { count } = await db
      .from(INBOUND_TABLE)
      .select('id', { count: 'exact', head: true })
      .eq('asker_email', from)
      .in('status', ['running', 'answered', 'failed'])
      .gte('received_at', since);
    if ((count ?? 0) >= MAX_PER_HOUR) return reject(db, runId, 'rejected', 'rate-limited', from);

    // A verified staff member from here on: they hear back whatever happens.
    const thread =
      (await loadThread(db, token, from)) ?? (await createThread(db, from, row.subject));
    const messageIds = row.message_id
      ? [...thread.message_ids.filter((id) => id !== row.message_id), row.message_id].slice(-20)
      : thread.message_ids;
    await Promise.all([
      update(db, runId, { asker_email: from, thread_id: thread.id }),
      db
        .from(THREADS_TABLE)
        .update({ message_ids: messageIds, updated_at: new Date().toISOString() })
        .eq('id', thread.id),
    ]);
    const current = { ...row, asker_email: from, thread_id: thread.id };
    const threadNow = { ...thread, message_ids: messageIds };

    const access = await getAccess(from);
    if (!access || !canViewPage(access, PYRE_AGENT_HREF)) {
      await update(db, runId, {
        status: 'rejected',
        reason: 'no-agent-access',
        finished_at: new Date().toISOString(),
      });
      await sendReply(db, mailbox, current, threadNow, NO_ACCESS_REPLY);
      return;
    }

    const scope = await knowledgeScopeForAccess(from, access);
    const context = {
      subject: row.subject || email.subject || '',
      body: emailBody(email),
      attachments: (email.attachments ?? [])
        .filter((a) => a.content_disposition !== 'inline')
        .map((a) => a.filename ?? 'unnamed'),
    };
    await update(db, runId, { status: 'running', started_at: new Date().toISOString() });
    const opened = await openConversation(db, runId, threadNow, from, context, scope);
    if (!opened.ok) {
      await update(db, runId, {
        status: 'failed',
        error: opened.error,
        finished_at: new Date().toISOString(),
      });
      await sendReply(db, mailbox, current, threadNow, opened.busy ? BUSY_REPLY : FAILED_REPLY);
      return;
    }
    // Only while it has none: a turn quick enough to report first has set it.
    await db
      .from(INBOUND_TABLE)
      .update({ session_id: opened.sessionId })
      .eq('id', runId)
      .is('session_id', null);
    await db
      .from(THREADS_TABLE)
      .update({
        session_id: opened.sessionId,
        conversation_id: thread.conversation_id ?? opened.sessionId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', thread.id);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[agent-email] processing ${runId} failed:`, message);
    await update(db, runId, {
      status: 'failed',
      error: message,
      finished_at: new Date().toISOString(),
    });
  }
}

/** Email the agent's words back to the person who wrote in, threaded under their email. */
async function sendReply(
  db: SupabaseClient,
  mailbox: AgentMailbox,
  row: Pick<InboundEmailRow, 'id' | 'asker_email' | 'subject' | 'message_id' | 'session_id'>,
  thread: EmailThreadRow,
  bodyMd: string,
  pendingNote?: string
): Promise<void> {
  if (!row.asker_email) return;
  const origin = appOrigin();
  const sessionId = row.session_id ?? thread.session_id;
  try {
    const result = await sendTemplate({
      to: row.asker_email,
      template: REPLY_TEMPLATE,
      props: {
        subject: replySubject(row.subject || thread.subject),
        bodyMd: absolutizeLinks(bodyMd, origin),
        ...(pendingNote ? { pendingNote } : {}),
        conversationUrl: sessionId
          ? `${origin}${PYRE_AGENT_HREF}?c=${encodeURIComponent(sessionId)}`
          : `${origin}${PYRE_AGENT_HREF}`,
      },
      kind: 'transactional',
      from: mailbox.from,
      replyTo: threadAddress(mailbox, thread.token),
      headers: threadingHeaders(thread.message_ids, messageIdOf(row.message_id)),
      sendKey: `${REPLY_TEMPLATE}:${row.id}`,
      campaign: 'pyre-agent',
    });
    if (result.status === 'sent') {
      if (result.id) await update(db, row.id, { reply_resend_id: result.id });
    } else {
      console.warn(`[agent-email] reply to ${row.id} not sent: ${result.reason}`);
      if (result.reason !== 'already-sent') {
        await update(db, row.id, { error: `Reply not sent: ${result.reason}` });
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[agent-email] reply to ${row.id} failed:`, message);
    await update(db, row.id, { error: `Reply not sent: ${message}` });
  }
}

/**
 * The answer to an email: its own turn's. The agent names the turn when it
 * reports; without that (the tick's sweep), the first answer the session
 * gave once the email's run had started.
 */
async function runAnswer(
  db: SupabaseClient,
  run: Pick<InboundEmailRow, 'session_id' | 'started_at' | 'received_at'>,
  turnId?: string | null
): Promise<string> {
  if (!run.session_id) return '';
  let query = db.from('knowledge_queries').select('answer').eq('session_id', run.session_id);
  query = turnId
    ? query.eq('turn_id', turnId)
    : query.gte('asked_at', run.started_at ?? run.received_at);
  const { data } = await query.order('asked_at', { ascending: true }).limit(1).maybeSingle();
  return ((data as { answer: string | null } | null)?.answer ?? '').trim();
}

/**
 * Close an email's run and email the answer back. Only a run still
 * 'running' is closed, so the agent's report and the tick's sweep cannot
 * both reply. Returns whether this call closed it.
 */
export async function finishEmailRun(
  db: SupabaseClient,
  runId: string,
  outcome: { ok: true } | { ok: false; error: string },
  reportedSessionId?: string | null,
  turnId?: string | null
): Promise<boolean> {
  const { data, error } = await db
    .from(INBOUND_TABLE)
    .update({
      status: outcome.ok ? 'answered' : 'failed',
      error: outcome.ok ? null : outcome.error.slice(0, 1000),
      finished_at: new Date().toISOString(),
    })
    .eq('id', runId)
    .eq('status', 'running')
    .select('*')
    .maybeSingle();
  if (error || !data) return false;
  const run = data as InboundEmailRow;
  if (!run.session_id && reportedSessionId) {
    run.session_id = reportedSessionId;
    await update(db, run.id, { session_id: reportedSessionId });
  }

  const mailbox = agentMailbox();
  const { data: threadData } = run.thread_id
    ? await db.from(THREADS_TABLE).select('*').eq('id', run.thread_id).maybeSingle()
    : { data: null };
  const thread = threadData as EmailThreadRow | null;
  if (!mailbox || !thread) {
    await update(db, run.id, { error: 'No agent mailbox or thread to reply from' });
    return true;
  }

  const answer = outcome.ok ? await runAnswer(db, run, turnId) : '';
  if (outcome.ok && !answer) {
    await update(db, run.id, { status: 'failed', error: 'The agent ended without an answer' });
  }

  let pendingNote: string | undefined;
  if (answer && run.session_id && run.started_at) {
    // What this answer proposed: the conversation takes one turn at a time.
    const { count } = await db
      .from('pyre_agent_actions')
      .select('id', { count: 'exact', head: true })
      .eq('session_id', run.session_id)
      .eq('status', 'pending')
      .gte('created_at', run.started_at);
    const n = count ?? 0;
    if (n > 0) {
      pendingNote = `${n} proposed ${n === 1 ? 'change is' : 'changes are'} waiting for you to apply in Pyre Agent.`;
    }
  }
  await sendReply(db, mailbox, run, thread, answer || FAILED_REPLY, pendingNote);
  return true;
}

/** The cron job: runs the agent never reported on, settled so the sender hears back either way. */
export async function settleStaleEmailRuns(ctx: CronJobContext): Promise<Record<string, unknown>> {
  const { getDb } = await import('@/lib/db');
  const db = getDb();
  if (!db) return { skipped: 'no-db' };

  const { data, error } = await db
    .from(INBOUND_TABLE)
    .select('*')
    .eq('status', 'running')
    .lt('started_at', new Date(Date.now() - STALE_MS).toISOString())
    .limit(50);
  // A database without the table yet (the migration applies on merge) has nothing to settle.
  if (error) return { skipped: error.message };
  const runs = (data ?? []) as InboundEmailRow[];
  if (ctx.dryRun) return { stale: runs.length, dryRun: true };

  let settled = 0;
  for (const run of runs) {
    if (ctx.timeRemainingMs() < 5_000) break;
    const answered = !!(await runAnswer(db, run));
    const closed = await finishEmailRun(
      db,
      run.id,
      answered ? { ok: true } : { ok: false, error: 'The agent never finished this answer' }
    );
    if (closed) settled += 1;
  }
  return { stale: runs.length, settled, dryRun: false };
}
