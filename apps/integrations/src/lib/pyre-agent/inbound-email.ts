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
// it.
//
// The answer goes to everyone on the thread (reply all), and the ones who hold
// the Pyre Agent page have the conversation shared with them. They can carry it
// on from their own email, each answered with their own access, as in any
// shared conversation. An email the agent sends from a chat or a routine run
// (./email) has a thread as well: a reply from anyone it was sent to continues
// that conversation. Nobody is given the conversation by such a thread: whether
// they can see it was the person's choice when it was sent, so the agent is
// told when a reader has only the emails. Anyone else on the team who writes in to the thread
// starts a conversation of their own; people outside it are never answered.
// What is not an answer (busy, no access, could not finish) goes to the sender
// alone.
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
// What it came with goes too: images, PDFs and text files, as in the chat
// (lib/pyre-agent/email-files). A file the agent cannot take is named to it.
//
// Each email is a row in public.pyre_agent_inbound_emails, claimed by
// Resend's email id, so a redelivered webhook starts nothing twice. The hourly
// tick picks up whatever stopped half way: an email received but never
// processed is processed again, a run the agent never reported on is settled
// from the audit log, and a reply still owed (reply_due_at) is sent again.
// Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage } from '@/components/admin/adminTools';
import { agentsEveConfig } from '@/lib/agent/eve-config';
import { getAccess, listStaff } from '@/lib/auth/access';
import type { CronJobContext } from '@/lib/cron/jobs';
import { getResend } from '@/lib/email/resend';
import { sendTemplate } from '@/lib/email/send';
import { buildCarryOver } from '@/lib/knowledge/carry';
import { conversationTurns, linkSession, sessionsOf } from '@/lib/knowledge/conversation';
import { storeChatFiles } from '@/lib/knowledge/file-store';
import { withFileParts } from '@/lib/knowledge/files';
import {
  buildEmailMessage,
  EMAIL_BODY_MAX,
  type EmailMessageContext,
  knowledgeHeaders,
  knowledgeScopeForAccess,
} from '@/lib/knowledge/scope';
import {
  buildEmailOnlySenderBlock,
  buildSenderBlock,
  conversationAccess,
  sharedWith,
  shareWith,
} from '@/lib/knowledge/sharing';
import { pageMentionCandidates } from '@/lib/mentions';
import { absolutizeLinks } from '@/lib/notifications/messages';
import { nameFor } from '@/lib/notifications/recipients';
import { appOrigin } from '@/lib/origins';
import { readEveSessionTail, sendEveFollowUp, startEveSession } from '@/lib/schedule/eve-session';
import { emailFiles } from './email-files';
import {
  type AgentMailbox,
  agentMailbox,
  agentRecipient,
  automatedReason,
  bareAddress,
  checkSender,
  headerValues,
  htmlToText,
  isForward,
  messageIdOf,
  newThreadToken,
  parseRawHeaders,
  replyAllTo,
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
/** An email still 'received', or a reply still owed, this long after was dropped half way. */
const DROPPED_MS = 10 * 60 * 1000;
/** After this the tick stops trying: an answer this late is no use. */
const GIVE_UP_MS = 24 * 60 * 60 * 1000;
/** Time the tick needs left to process another email, and to send another reply. */
const PROCESS_BUDGET_MS = 30_000;
const SEND_BUDGET_MS = 5_000;
const RAW_TIMEOUT_MS = 10_000;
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
  /** The token in the address it was sent to, when that was a thread's. */
  thread_token: string | null;
  status: 'received' | 'running' | 'answered' | 'failed' | 'rejected' | 'ignored';
  reason: string | null;
  session_id: string | null;
  /** The turn that answers it, when the agent named one. */
  turn_id: string | null;
  /** When a reply came to be owed; null once it is sent, or none is owed. */
  reply_due_at: string | null;
  /** What to reply, when it is not the agent's answer. */
  reply_md: string | null;
  /** Everyone else on the email, who the agent's answer is copied to. */
  cc_addresses: string[] | null;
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
  /** 'agent' when an email the agent sent started it (./email), else 'email'. */
  started_by?: 'email' | 'agent';
  /** Who the agent sent that email to: they may answer into the conversation. */
  invited_emails?: string[];
  /** What that email said. */
  sent_md?: string | null;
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
  | { outcome: 'recorded'; id: string };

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
      thread_token: recipient.token,
    })
    .select('id')
    .single();
  if (error) {
    if (error.code === '23505') return { outcome: 'duplicate' };
    throw new Error(error.message);
  }
  return { outcome: 'recorded', id: (data as { id: string }).id };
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

/**
 * The raw message's headers, in order; null when Resend gives no raw copy.
 * Throws when there is one and it cannot be read, so it is tried again.
 */
async function rawHeaders(url: string | undefined | null): Promise<[string, string][] | null> {
  if (!url) return null;
  const response = await fetch(url, { signal: AbortSignal.timeout(RAW_TIMEOUT_MS) });
  if (!response.ok || !response.body) {
    throw new Error(`Could not read the raw message (HTTP ${response.status})`);
  }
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
}

/** The new words of an email, from its text part (or its HTML when it has none). */
export function emailBody(email: {
  text: string | null;
  html: string | null;
  subject?: string | null;
}): string {
  const subject = email.subject ?? '';
  let text = email.text?.trim() ? email.text : '';
  if (!text && email.html) {
    text = htmlToText(email.html);
    // Some clients put the forwarded email itself in a quote.
    if (isForward(text, subject)) text = htmlToText(email.html, true);
  }
  const body = stripQuotedReply(text, subject);
  return body.length > EMAIL_BODY_MAX ? `${body.slice(0, EMAIL_BODY_MAX - 1).trimEnd()}…` : body;
}

async function loadThread(
  db: SupabaseClient,
  row: Pick<InboundEmailRow, 'thread_id' | 'thread_token'>,
  sender: string
): Promise<EmailThreadRow | null> {
  // An earlier try at this email may have started its thread already.
  const [column, value] = row.thread_id
    ? (['id', row.thread_id] as const)
    : (['token', row.thread_token] as const);
  if (!value) return null;
  const { data, error } = await db.from(THREADS_TABLE).select('*').eq(column, value).maybeSingle();
  if (error) throw new Error(`Could not read the email thread: ${error.message}`);
  const thread = data as EmailThreadRow | null;
  if (!thread || thread.owner_email === sender) return thread;
  // Someone the conversation is shared with, or the agent wrote to from it,
  // carries it on; anyone else starts their own.
  if (!thread.conversation_id) return null;
  if (thread.invited_emails?.includes(sender)) return thread;
  const { role } = await conversationAccess(db, sender, thread.conversation_id);
  return role === 'collaborator' ? thread : null;
}

/**
 * A thread for an email the agent sends from a conversation, so a reply comes
 * back to it. One per email: a replayed send finds the one it made. Null when
 * it could not be stored; the email then goes out without it.
 */
export async function threadForSentEmail(
  db: SupabaseClient,
  sent: {
    /** The email's identity: the same for a replay of the same send. */
    key: string;
    conversationId: string;
    sessionId: string;
    ownerEmail: string;
    subject: string;
    bodyMd: string;
    recipients: string[];
  }
): Promise<{ token: string } | null> {
  const existing = async () => {
    const { data } = await db
      .from(THREADS_TABLE)
      .select('token')
      .eq('sent_key', sent.key)
      .maybeSingle();
    return data as { token: string } | null;
  };
  const made = await existing();
  if (made) return made;
  const { data, error } = await db
    .from(THREADS_TABLE)
    .insert({
      token: newThreadToken(),
      owner_email: sent.ownerEmail,
      subject: sent.subject,
      conversation_id: sent.conversationId,
      session_id: sent.sessionId,
      started_by: 'agent',
      invited_emails: sent.recipients,
      sent_key: sent.key,
      sent_md: sent.bodyMd,
    })
    .select('token')
    .single();
  if (error?.code === '23505') return existing();
  if (error) {
    console.warn('[agent-email] could not store the thread of a sent email:', error.message);
    return null;
  }
  return data as { token: string };
}

async function createThread(
  db: SupabaseClient,
  owner: string,
  subject: string,
  messageIds: string[] = []
): Promise<EmailThreadRow> {
  const { data, error } = await db
    .from(THREADS_TABLE)
    .insert({
      token: newThreadToken(),
      owner_email: owner,
      subject: subject.slice(0, 300),
      message_ids: messageIds,
    })
    .select('*')
    .single();
  if (error) throw new Error(`Could not start the email thread: ${error.message}`);
  return data as EmailThreadRow;
}

/**
 * Open the thread's conversation for this email, or continue it: the same
 * session while it is open, a new one carrying what was said when it has
 * ended. 'busy' when the thread's last email is still being answered.
 *
 * The log files a session under whoever opens it. So when someone the
 * conversation is shared with writes after its session has ended, the new
 * one is a conversation and a thread of their own, shared back with its owner.
 */
async function openConversation(
  db: SupabaseClient,
  runId: string,
  thread: EmailThreadRow,
  asker: string,
  context: Omit<
    EmailMessageContext,
    'followUp' | 'earlier' | 'senderBlock' | 'answers' | 'emailOnly'
  >,
  scope: Awaited<ReturnType<typeof knowledgeScopeForAccess>>
): Promise<
  | { ok: true; sessionId: string; thread: EmailThreadRow }
  | { ok: false; error: string; busy?: boolean }
> {
  const config = agentsEveConfig(knowledgeHeaders(scope, undefined, undefined, runId));
  if (!config)
    return {
      ok: false,
      error: 'Pyre Agent is not configured (AGENTS_BASE_URL / EVE_CHANNEL_SECRET)',
    };

  const messageFor = (
    more: Pick<
      EmailMessageContext,
      'followUp' | 'earlier' | 'senderBlock' | 'answers' | 'emailOnly'
    > = {}
  ) => withFileParts(buildEmailMessage({ ...context, ...more }), context.files ?? []);

  const guest = thread.owner_email !== asker;
  const agentEmail =
    thread.started_by === 'agent' ? { subject: thread.subject, body: thread.sent_md ?? '' } : null;
  if (thread.session_id) {
    // Its latest session: the conversation may have gone on in the dashboard.
    const conversationId = thread.conversation_id ?? thread.session_id;
    const canSee = new Set([
      thread.owner_email,
      ...(await sharedWith(db, thread.owner_email, conversationId)),
    ]);
    const emailOnly =
      agentEmail !== null &&
      [asker, ...(context.copied ?? []).map((p) => p.address)].some((email) => !canSee.has(email));
    const current =
      (await sessionsOf(db, thread.owner_email, conversationId)).at(-1) ?? thread.session_id;
    const tail = await readEveSessionTail(config, current);
    if (tail.state === 'running')
      return { ok: false, busy: true, error: 'The thread was mid-turn' };
    if (tail.state === 'waiting') {
      const sent = await sendEveFollowUp(
        config,
        current,
        messageFor({
          followUp: true,
          ...(agentEmail ? { answers: { subject: agentEmail.subject } } : {}),
          ...(emailOnly ? { emailOnly } : {}),
          ...(guest
            ? {
                senderBlock: canSee.has(asker)
                  ? buildSenderBlock(asker)
                  : buildEmailOnlySenderBlock(asker),
              }
            : {}),
        })
      );
      if (sent.ok) return { ok: true, sessionId: current, thread };
      if (sent.reason === 'running')
        return { ok: false, busy: true, error: 'The thread was mid-turn' };
      if (sent.reason === 'error') return { ok: false, error: sent.detail };
    }
    // Its session has ended: a new one is handed the conversation so far.
    // For someone who was only emailed, that is the email they answer and no more:
    // the new conversation is theirs to open.
    const carried = canSee.has(asker)
      ? buildCarryOver(await conversationTurns(db, thread.owner_email, conversationId))
      : null;
    let continued = thread;
    if (guest) {
      // Before the session: a quick answer already needs the thread to reply from.
      continued = await createThread(db, asker, thread.subject, thread.message_ids);
      await update(db, runId, { thread_id: continued.id });
    }
    const sessionId = await startEveSession(
      config,
      messageFor({
        ...(carried ? { earlier: carried.block } : {}),
        ...(agentEmail ? { answers: agentEmail } : {}),
        ...(emailOnly ? { emailOnly } : {}),
      })
    );
    if (!sessionId) return { ok: false, error: 'The agent did not return a session' };
    if (guest) {
      await shareWith(db, { conversationId: sessionId, ownerEmail: asker }, [thread.owner_email]);
    } else {
      await linkSession(db, {
        sessionId,
        conversationId,
        email: asker,
        carriedTurns: carried?.count ?? 0,
      });
    }
    return { ok: true, sessionId, thread: continued };
  }

  const sessionId = await startEveSession(config, messageFor());
  if (!sessionId) return { ok: false, error: 'The agent did not return a session' };
  return { ok: true, sessionId, thread };
}

const BUSY_REPLY =
  "I'm still working on your last email in this thread. Send this again once I've replied.";
const FAILED_REPLY =
  'I could not finish an answer to this. Reply to try again, or ask on the Pyre Agent page.';
const NO_ACCESS_REPLY =
  "Pyre Agent isn't on your dashboard, so I can't answer emails from you yet. An admin can add it for you.";

/**
 * Everything after the webhook has answered: fetch the email, check it, and
 * start the agent. Never throws. Until the sender is verified, a failure
 * leaves the row 'received' with its error, and the tick tries again; from
 * then on the sender hears back whatever happens.
 */
export async function processInboundEmail(
  db: SupabaseClient,
  mailbox: AgentMailbox,
  runId: string
): Promise<void> {
  /** Set once the sender is verified: what a failure reply needs. */
  let verified: { row: InboundEmailRow; thread: EmailThreadRow | null } | null = null;
  let opened = false;
  try {
    const { data: rowData } = await db
      .from(INBOUND_TABLE)
      .select('*')
      .eq('id', runId)
      .maybeSingle();
    const row = rowData as InboundEmailRow | null;
    if (row?.status !== 'received') return;

    const resend = getResend();
    if (!resend) throw new Error('RESEND_API_KEY is not configured');
    const { data: email, error } = await resend.emails.receiving.get(row.resend_email_id, {
      // Images in the body stay references to their attachments (./email-files).
      html_format: 'cid',
    });
    if (error || !email) {
      throw new Error(`Could not fetch the email from Resend: ${error?.message ?? 'not found'}`);
    }

    const from = bareAddress(email.from);
    const raw = await rawHeaders(email.raw?.download_url);
    const headers = raw ?? email.headers ?? {};

    const automated = automatedReason(headers, from, mailbox);
    if (automated) return reject(db, runId, 'ignored', automated);

    const roster = await listStaff();
    if (!roster) throw new Error('The staff roster is unavailable');
    const staff = roster.find((person) => person.active && person.email === from);
    if (!staff) return reject(db, runId, 'rejected', 'not-staff');

    // Only the raw message says which result is topmost, so the parsed
    // headers are never enough to vouch for a sender.
    if (!raw) return reject(db, runId, 'rejected', 'unverified: no raw message', from);
    const sender = checkSender(
      headerValues(raw, 'authentication-results'),
      from,
      trustedAuthServIds()
    );
    if (!sender.ok) return reject(db, runId, 'rejected', `unverified: ${sender.reason}`, from);

    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { count } = await db
      .from(INBOUND_TABLE)
      .select('id', { count: 'exact', head: true })
      .eq('asker_email', from)
      // Everything that got a reply, so an auto-responder cannot loop on any of them.
      .or('status.in.(running,answered,failed),reason.eq.no-agent-access')
      .gte('received_at', since);
    if ((count ?? 0) >= MAX_PER_HOUR) return reject(db, runId, 'rejected', 'rate-limited', from);

    // A verified staff member from here on: they hear back whatever happens.
    verified = { row: { ...row, asker_email: from }, thread: null };
    const thread = (await loadThread(db, row, from)) ?? (await createThread(db, from, row.subject));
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
    verified = { row: current, thread: threadNow };

    const access = await getAccess(from);
    if (!access || !canViewPage(access, PYRE_AGENT_HREF)) {
      await update(db, runId, {
        status: 'rejected',
        reason: 'no-agent-access',
        finished_at: new Date().toISOString(),
      });
      await replyWith(db, mailbox, current, threadNow, NO_ACCESS_REPLY);
      return;
    }

    // Everyone else on it hears the answer too. Kept on its own: without it
    // the answer still goes to the sender.
    const copied = replyAllTo(mailbox, from, [...(email.to ?? []), ...(email.cc ?? [])]);
    if (copied.length > 0) await update(db, runId, { cc_addresses: copied });
    const team = new Set(roster.filter((p) => p.active).map((p) => p.email));

    const scope = await knowledgeScopeForAccess(from, access);
    const { files, unopened } = await emailFiles(resend, row.resend_email_id, email);
    const context = {
      subject: row.subject || email.subject || '',
      body: emailBody(email),
      // Images and PDFs are kept, so the conversation can show them.
      files: await storeChatFiles(db, files),
      unopened,
      copied: copied.map((address) => ({ address, staff: team.has(address) })),
    };
    // Claimed from 'received', so the webhook and the tick cannot both start it.
    const { data: claimed } = await db
      .from(INBOUND_TABLE)
      .update({ status: 'running', started_at: new Date().toISOString(), error: null })
      .eq('id', runId)
      .eq('status', 'received')
      .select('id')
      .maybeSingle();
    if (!claimed) return;
    const conversation = await openConversation(db, runId, threadNow, from, context, scope);
    if (!conversation.ok) {
      await update(db, runId, {
        status: 'failed',
        error: conversation.error,
        finished_at: new Date().toISOString(),
      });
      const reply = conversation.busy ? BUSY_REPLY : FAILED_REPLY;
      await replyWith(db, mailbox, current, threadNow, reply);
      return;
    }
    opened = true;
    // Only while it has none: a turn quick enough to report first has set it.
    await db
      .from(INBOUND_TABLE)
      .update({ session_id: conversation.sessionId })
      .eq('id', runId)
      .is('session_id', null);
    const conversationId = conversation.thread.conversation_id ?? conversation.sessionId;
    await db
      .from(THREADS_TABLE)
      .update({
        session_id: conversation.sessionId,
        conversation_id: conversationId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', conversation.thread.id);
    // Whoever writes in to somebody else's conversation is in it from then on.
    const onTeam = [from, ...copied].filter((address) => team.has(address));
    if (conversation.thread.started_by !== 'agent' && onTeam.length > 0) {
      const holders = new Set(pageMentionCandidates(roster, PYRE_AGENT_HREF).map((p) => p.email));
      await shareWith(
        db,
        { conversationId, ownerEmail: conversation.thread.owner_email },
        onTeam.filter((address) => holders.has(address))
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[agent-email] processing ${runId} failed:`, message);
    // The agent has it: its report, or the tick's sweep, closes the run.
    if (opened) return;
    if (!verified) return update(db, runId, { error: message });
    await update(db, runId, {
      status: 'failed',
      error: message,
      finished_at: new Date().toISOString(),
      asker_email: verified.row.asker_email,
    });
    await replyWith(db, mailbox, verified.row, verified.thread, FAILED_REPLY);
  }
}

/** Reply in our own words, noted on the row first so the tick can send it if this cannot. */
async function replyWith(
  db: SupabaseClient,
  mailbox: AgentMailbox,
  row: InboundEmailRow,
  thread: EmailThreadRow | null,
  bodyMd: string
): Promise<void> {
  await update(db, row.id, { reply_due_at: new Date().toISOString(), reply_md: bodyMd });
  await sendReply(db, mailbox, row, thread, bodyMd);
}

/**
 * Email the agent's words back to the person who wrote in, threaded under
 * their email, and an answer to everyone else on it. The reply stops being
 * owed once it is sent or never can be; after any other failure the tick
 * sends it again (the send key keeps that from mailing anyone twice).
 */
async function sendReply(
  db: SupabaseClient,
  mailbox: AgentMailbox,
  row: Pick<InboundEmailRow, 'id' | 'asker_email' | 'subject' | 'message_id' | 'session_id'>,
  thread: EmailThreadRow | null,
  bodyMd: string,
  answer: { pendingNote?: string; sharedNote?: string; cc?: string[] | null } = {}
): Promise<void> {
  const { pendingNote, sharedNote, cc } = answer;
  if (!row.asker_email) return;
  const origin = appOrigin();
  const sessionId = row.session_id ?? thread?.session_id;
  const conversationUrl = sessionId
    ? `${origin}${PYRE_AGENT_HREF}?c=${encodeURIComponent(sessionId)}`
    : `${origin}${PYRE_AGENT_HREF}`;
  try {
    // Someone who was only emailed from the conversation cannot open it.
    const mayOpen =
      thread?.started_by !== 'agent' ||
      thread.owner_email === row.asker_email ||
      (thread.conversation_id !== null &&
        (await sharedWith(db, thread.owner_email, thread.conversation_id)).includes(
          row.asker_email
        ));
    const result = await sendTemplate({
      to: row.asker_email,
      ...(cc?.length ? { cc } : {}),
      template: REPLY_TEMPLATE,
      props: {
        subject: replySubject(row.subject || (thread?.subject ?? '')),
        bodyMd: absolutizeLinks(bodyMd, origin),
        ...(pendingNote ? { pendingNote } : {}),
        ...(sharedNote ? { sharedNote } : {}),
        ...(mayOpen ? { conversationUrl } : {}),
      },
      kind: 'transactional',
      from: mailbox.from,
      replyTo: thread ? threadAddress(mailbox, thread.token) : mailbox.address,
      headers: threadingHeaders(thread?.message_ids ?? [], messageIdOf(row.message_id)),
      sendKey: `${REPLY_TEMPLATE}:${row.id}`,
      campaign: 'pyre-agent',
    });
    if (result.status === 'sent') {
      await update(db, row.id, {
        reply_due_at: null,
        ...(result.id ? { reply_resend_id: result.id } : {}),
      });
    } else if (result.reason === 'already-sent') {
      await update(db, row.id, { reply_due_at: null });
    } else {
      console.warn(`[agent-email] reply to ${row.id} not sent: ${result.reason}`);
      await update(db, row.id, {
        error: `Reply not sent: ${result.reason}`,
        // Suppressed (the template is not live) is a decision, not an outage.
        ...(result.status === 'suppressed' ? { reply_due_at: null } : {}),
      });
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
  const now = new Date().toISOString();
  const { data, error } = await db
    .from(INBOUND_TABLE)
    .update({
      status: outcome.ok ? 'answered' : 'failed',
      error: outcome.ok ? null : outcome.error.slice(0, 1000),
      finished_at: now,
      // Owed from here, so an answer that cannot be sent now is sent later.
      reply_due_at: now,
      turn_id: turnId ?? null,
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
  if (mailbox) await deliverReply(db, mailbox, run);
  else await update(db, run.id, { error: 'No agent mailbox to reply from' });
  return true;
}

/**
 * The warning on an answer in a shared conversation: being on the email, or
 * replying to it, let these people read everything in it.
 */
async function sharedNoteFor(
  db: SupabaseClient,
  thread: EmailThreadRow | null
): Promise<string | undefined> {
  if (!thread?.conversation_id) return undefined;
  const people = await sharedWith(db, thread.owner_email, thread.conversation_id);
  if (people.length === 0) return undefined;
  const roster = (await listStaff()) ?? [];
  const names = [thread.owner_email, ...people].map((email) => nameFor(roster, email));
  return (
    `This conversation is shared: ${names.join(', ')} can read all of it in Pyre Agent, ` +
    'including anything said before they joined.'
  );
}

/** Send the reply a closed run owes: what was noted on it, else the agent's answer. */
async function deliverReply(
  db: SupabaseClient,
  mailbox: AgentMailbox,
  run: InboundEmailRow
): Promise<void> {
  const { data: threadData } = run.thread_id
    ? await db.from(THREADS_TABLE).select('*').eq('id', run.thread_id).maybeSingle()
    : { data: null };
  const thread = threadData as EmailThreadRow | null;
  if (run.reply_md) return sendReply(db, mailbox, run, thread, run.reply_md);

  const answer = run.status === 'answered' ? await runAnswer(db, run, run.turn_id) : '';
  if (run.status === 'answered' && !answer) {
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
      pendingNote = `${n} proposed ${n === 1 ? 'change is' : 'changes are'} waiting to be applied in Pyre Agent.`;
    }
  }
  if (!answer) return sendReply(db, mailbox, run, thread, FAILED_REPLY);
  await sendReply(db, mailbox, run, thread, answer, {
    pendingNote,
    sharedNote: await sharedNoteFor(db, thread),
    cc: run.cc_addresses,
  });
}

/**
 * The cron job: whatever stopped half way, picked up so the sender hears back
 * either way. Emails never processed, runs the agent never reported on, and
 * replies that could not be sent.
 */
export async function settleStaleEmailRuns(ctx: CronJobContext): Promise<Record<string, unknown>> {
  const { getDb } = await import('@/lib/db');
  const db = getDb();
  if (!db) return { skipped: 'no-db' };

  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const [unprocessed, stale, owed] = await Promise.all([
    db
      .from(INBOUND_TABLE)
      .select('*')
      .eq('status', 'received')
      .lt('received_at', ago(DROPPED_MS))
      .order('received_at', { ascending: true })
      .limit(50),
    db
      .from(INBOUND_TABLE)
      .select('*')
      .eq('status', 'running')
      .lt('started_at', ago(STALE_MS))
      .limit(50),
    db
      .from(INBOUND_TABLE)
      .select('*')
      .lt('reply_due_at', ago(DROPPED_MS))
      .gt('reply_due_at', ago(GIVE_UP_MS))
      .order('reply_due_at', { ascending: true })
      .limit(50),
  ]);
  // A database without the table yet (the migration applies on merge) has nothing to settle.
  const error = unprocessed.error ?? stale.error ?? owed.error;
  if (error) return { skipped: error.message };
  const received = (unprocessed.data ?? []) as InboundEmailRow[];
  const runs = (stale.data ?? []) as InboundEmailRow[];
  const replies = (owed.data ?? []) as InboundEmailRow[];
  const found = { unprocessed: received.length, stale: runs.length, owed: replies.length };
  if (ctx.dryRun) return { ...found, dryRun: true };

  // Cheapest first: an email to process opens a conversation.
  let settled = 0;
  for (const run of runs) {
    if (ctx.timeRemainingMs() < SEND_BUDGET_MS) break;
    const answered = !!(await runAnswer(db, run));
    const closed = await finishEmailRun(
      db,
      run.id,
      answered ? { ok: true } : { ok: false, error: 'The agent never finished this answer' }
    );
    if (closed) settled += 1;
  }

  const mailbox = agentMailbox();
  let resent = 0;
  let processed = 0;
  if (mailbox) {
    for (const run of replies) {
      if (ctx.timeRemainingMs() < SEND_BUDGET_MS) break;
      await deliverReply(db, mailbox, run);
      resent += 1;
    }
    for (const run of received) {
      if (Date.parse(run.received_at) < Date.now() - GIVE_UP_MS) {
        await update(db, run.id, {
          status: 'failed',
          error: run.error ?? 'Never processed',
          finished_at: new Date().toISOString(),
        });
        continue;
      }
      if (ctx.timeRemainingMs() < PROCESS_BUDGET_MS) break;
      await processInboundEmail(db, mailbox, run.id);
      processed += 1;
    }
  }
  return { ...found, settled, resent, processed, dryRun: false };
}
