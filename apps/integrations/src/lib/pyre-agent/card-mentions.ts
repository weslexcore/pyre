// Pyre Agent in a task's comments. A comment that names the agent (@pyre, or
// whatever the admins called it: lib/pyre-agent/mention) opens a Pyre Agent
// conversation as the person who wrote it — their access resolved now, the
// same scope a question on the Pyre Agent page gets — with the task and its
// thread as context. A task has one conversation: the first mention opens
// it and every later one, from anybody, continues it
// (lib/pyre-agent/task-conversations), so the agent sees all that was asked
// and done on the task. It is in the history of everyone who named the agent
// there, which is where a change the agent proposed is applied.
//
// The agent reports back when the turn ends (pyre-agents posts to
// /api/agent/card-mentions), and its answer is posted on the task as a
// comment of its own, under the agent's name. A mention the agent never
// reports on is settled by the hourly tick from the audit log, so the thread
// never says a reply is coming forever. One row per comment
// (public.pyre_agent_card_mentions). Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage } from '@/components/admin/adminTools';
import { agentsEveConfig } from '@/lib/agent/eve-config';
import type { AdminGate } from '@/lib/auth/admin';
import { addCardComment } from '@/lib/boards/comment';
import { loadEventsFor } from '@/lib/boards/events';
import { loadCard, loadColumn } from '@/lib/boards/store';
import { BOARD_LIMITS } from '@/lib/boards/types';
import type { CronJobContext } from '@/lib/cron/jobs';
import type { BoardCardRow, BoardEventRow, BoardRow } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { buildCarryOver } from '@/lib/knowledge/carry';
import { conversationTurns, linkSession } from '@/lib/knowledge/conversation';
import {
  buildCardMentionMessage,
  knowledgeHeaders,
  knowledgeScopeForAccess,
} from '@/lib/knowledge/scope';
import { buildSenderBlock } from '@/lib/knowledge/sharing';
import { mentionedAddresses, mentionsAsNames } from '@/lib/mentions';
import { createNotifications } from '@/lib/notifications/notify';
import { boardCommentText } from '@/lib/notifications/text';
import { daysFromNow, excerpt } from '@/lib/notifications/types';
import { readEveSessionTail, sendEveFollowUp, startEveSession } from '@/lib/schedule/eve-session';
import { getSetting } from '@/lib/settings/store';
import { type PeopleNames, personName } from '@/lib/sops/names';
import { getPeopleNames } from '@/lib/sops/people';
import { cardHref } from '@/lib/suggestions/types';
import { mentionsAgent, PYRE_AGENT_ACTOR, PYRE_AGENT_NAME } from './mention';
import { addToTaskConversation, taskConversationOf } from './task-conversations';
import { PYRE_AGENT_HREF } from './types';

export interface CardMentionRow {
  id: string;
  card_id: string;
  event_id: string;
  asker_email: string;
  status: 'running' | 'answered' | 'failed';
  session_id: string | null;
  reply_event_id: string | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
  created_at: string;
}

const TABLE = 'pyre_agent_card_mentions';
/** A mention the agent has not reported on in this long is settled from the audit log. */
const STALE_MS = 30 * 60 * 1000;
/** The reply's notice drops out of the inbox when a comment's would. */
const NOTICE_DAYS = 30;

/** What the comment route tells the page about the mention it just saved. */
export type MentionStart = { started: true } | { started: false; error: string };

/** Whether the agent answers in task comments, and the name it answers to. */
export async function agentMentionSettings(): Promise<{ enabled: boolean; handle: string }> {
  const [enabled, handle] = await Promise.all([
    getSetting('pyre_agent.taskMentions'),
    getSetting('pyre_agent.mentionHandle'),
  ]);
  return { enabled: enabled === true, handle };
}

/** Whether this person can set the agent off from a comment: they hold its page. */
export function canMentionAgent(access: AdminGate['access']): boolean {
  return canViewPage(access, PYRE_AGENT_HREF);
}

async function loadBoard(db: SupabaseClient, boardId: string): Promise<BoardRow | null> {
  const { data } = await db.from('boards').select('*').eq('id', boardId).maybeSingle();
  return (data as BoardRow | null) ?? null;
}

async function closeRun(
  db: SupabaseClient,
  runId: string,
  change: Partial<Pick<CardMentionRow, 'status' | 'error' | 'reply_event_id'>>
): Promise<void> {
  const { error } = await db
    .from(TABLE)
    .update({
      ...change,
      ...(change.error ? { error: change.error.slice(0, 1000) } : {}),
      ...(change.status ? { finished_at: new Date().toISOString() } : {}),
    })
    .eq('id', runId);
  if (error) console.error('[card-mentions] could not update the run:', error.message);
}

/** A comment's words with each person it names by address shown by name. */
function withNames(text: string, names: PeopleNames): string {
  return mentionsAsNames(text, names);
}

/**
 * Start the agent for a card comment that names it. Null when the comment
 * does not name it (or the feature is off); otherwise whether it started,
 * with the reason when it did not, for the page to show the writer.
 *
 * Never throws: the comment is already saved, and nothing here may fail it.
 */
export async function startCardMention(
  db: SupabaseClient,
  input: { event: BoardEventRow; askerEmail: string; access: AdminGate['access'] }
): Promise<MentionStart | null> {
  try {
    const { event } = input;
    const comment = (event.note ?? '').trim();
    if (!event.card_id || !comment) return null;
    const { enabled, handle } = await agentMentionSettings();
    if (!enabled || !mentionsAgent(comment, handle)) return null;

    if (!canMentionAgent(input.access)) {
      return {
        started: false,
        error: `Your comment is posted, but @${handle} did not start Pyre Agent: it is not on your dashboard. An admin can add it for you.`,
      };
    }
    if (!agentsEveConfig()) {
      return {
        started: false,
        error: `Your comment is posted, but @${handle} did not start Pyre Agent: it is not set up here.`,
      };
    }

    const card = await loadCard(db, event.card_id);
    const board = card ? await loadBoard(db, card.board_id) : null;
    if (!card || !board) return null;

    const asker = normalizeEmail(input.askerEmail);
    const { data: inserted, error: insertError } = await db
      .from(TABLE)
      .insert({ card_id: card.id, event_id: event.id, asker_email: asker })
      .select('id')
      .single();
    if (insertError) {
      // 23505: this comment already started it.
      if (insertError.code === '23505') return null;
      console.error('[card-mentions] could not record the mention:', insertError.message);
      return {
        started: false,
        error: 'Your comment is posted, but Pyre Agent could not be started. Try naming it again.',
      };
    }
    const runId = (inserted as { id: string }).id;
    const fail = async (
      error: string,
      shown = 'Your comment is posted, but Pyre Agent could not be started. Try naming it again.'
    ): Promise<MentionStart> => {
      console.error(`[card-mentions] run ${runId} did not start: ${error}`);
      await closeRun(db, runId, { status: 'failed', error });
      return { started: false, error: shown };
    };
    const busy = () =>
      fail(
        'The task conversation was mid-turn',
        `Your comment is posted, but Pyre Agent is still working on this ${board.card_noun || 'task'}. Name it again once it has replied.`
      );

    try {
      const [column, events] = await Promise.all([
        loadColumn(db, card.column_id),
        loadEventsFor(db, { cardId: card.id }),
      ]);
      const earlier = events.filter(
        (entry) => entry.action === 'comment' && entry.id !== event.id && (entry.note ?? '').trim()
      );
      const names = await getPeopleNames([
        ...card.assignee_emails,
        ...earlier.map((entry) => entry.actor),
        ...earlier.flatMap((entry) => mentionedAddresses(entry.note ?? '')),
        ...mentionedAddresses(comment),
      ]);
      const context = {
        handle,
        card: {
          id: card.id,
          title: card.title,
          notes: card.notes_md ?? '',
          url: cardHref(board.slug, card.id),
          column: column?.label ?? null,
          dueDate: card.due_date,
          assignees: card.assignee_emails.map((email) => personName(email, names)),
          waitingOn: card.waiting_on,
        },
        board: { name: board.name, slug: board.slug, noun: board.card_noun },
        thread: earlier.map((entry) => ({
          author: personName(entry.actor, names),
          at: entry.created_at,
          text: withNames(entry.note ?? '', names),
        })),
        comment: withNames(comment, names),
      };

      const scope = await knowledgeScopeForAccess(asker, input.access);
      const config = agentsEveConfig(knowledgeHeaders(scope, undefined, runId));
      if (!config) return fail('Pyre Agent is not configured');

      // The task's conversation, when it has one: this comment continues it.
      const existing = await taskConversationOf(db, card.id, runId);
      let sessionId: string | null = null;
      if (existing) {
        const guest = existing.ownerEmail !== asker;
        const tail = await readEveSessionTail(config, existing.sessionId);
        if (tail.state === 'running') return busy();
        if (tail.state === 'waiting') {
          const sent = await sendEveFollowUp(
            config,
            existing.sessionId,
            buildCardMentionMessage({
              ...context,
              followUp: true,
              ...(guest ? { senderBlock: buildSenderBlock(asker) } : {}),
            })
          );
          if (sent.ok) {
            sessionId = existing.sessionId;
            await addToTaskConversation(db, existing, asker);
          } else if (sent.reason === 'running') return busy();
          else if (sent.reason === 'error') return fail(sent.detail);
        }
        if (!sessionId) {
          // Its session has ended: a new one is handed the conversation so far.
          // Its owner's carries on as the same conversation. Anyone else's is
          // a conversation of their own (the log files a session under whoever
          // opens it), which the task's goes on in, with the last owner in it.
          const carried = buildCarryOver(
            await conversationTurns(db, existing.ownerEmail, existing.conversationId)
          );
          sessionId = await startEveSession(
            config,
            buildCardMentionMessage({ ...context, ...(carried ? { earlier: carried.block } : {}) })
          );
          if (sessionId && !guest) {
            await linkSession(db, {
              sessionId,
              conversationId: existing.conversationId,
              email: asker,
              carriedTurns: carried?.count ?? 0,
            });
          } else if (sessionId) {
            await addToTaskConversation(
              db,
              { conversationId: sessionId, ownerEmail: asker },
              existing.ownerEmail
            );
          }
        }
      } else {
        sessionId = await startEveSession(config, buildCardMentionMessage(context));
      }
      if (!sessionId) return fail('The agent did not return a session');
      // Only while it has none: a turn quick enough to report first has set it.
      await db.from(TABLE).update({ session_id: sessionId }).eq('id', runId).is('session_id', null);
      return { started: true };
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  } catch (error) {
    console.error('[card-mentions] start failed:', error);
    return null;
  }
}

/** Whether a reply to a mention on this card is still on its way. */
export async function cardAgentWorking(db: SupabaseClient, cardId: string): Promise<boolean> {
  const { count, error } = await db
    .from(TABLE)
    .select('id', { count: 'exact', head: true })
    .eq('card_id', cardId)
    .eq('status', 'running')
    .gte('started_at', new Date(Date.now() - STALE_MS).toISOString());
  // A database without the table yet (the migration applies on merge) reads as not working.
  if (error) return false;
  return (count ?? 0) > 0;
}

/**
 * The answer to a mention: its own turn's, in a conversation that holds the
 * task's other mentions and whatever its people asked there in between. The
 * agent names the turn when it reports; without that (the tick's sweep), it
 * is the first question the session took once the mention had started.
 */
async function mentionAnswer(
  db: SupabaseClient,
  run: Pick<CardMentionRow, 'id' | 'session_id' | 'started_at'>,
  turnId?: string | null
): Promise<string> {
  if (!run.session_id) return '';
  const read = async (narrow: 'turn' | 'since' | 'first') => {
    let query = db.from('knowledge_queries').select('answer').eq('session_id', run.session_id);
    if (narrow === 'turn') query = query.eq('turn_id', turnId);
    if (narrow === 'since') query = query.gte('asked_at', run.started_at);
    const { data } = await query.order('asked_at', { ascending: true }).limit(1).maybeSingle();
    return ((data as { answer: string | null } | null)?.answer ?? '').trim();
  };
  if (turnId) return read('turn');
  const since = await read('since');
  if (since) return since;
  // Clocks may disagree by a moment: a session this mention opened has only its turn to read.
  const { count } = await db
    .from(TABLE)
    .select('id', { count: 'exact', head: true })
    .eq('session_id', run.session_id)
    .lt('started_at', run.started_at);
  return (count ?? 0) === 0 ? read('first') : '';
}

const FAILED_REPLY =
  'I could not finish a reply to this. Name me again to retry, or ask on the Pyre Agent page.';

/** The agent's answer cut to what a comment holds, with what is waiting to be applied. */
export function replyNote(answer: string, pending: { count: number; who: string; href: string }) {
  const tail =
    pending.count > 0
      ? `\n\n_${pending.count} proposed ${pending.count === 1 ? 'change is' : 'changes are'} waiting for ${pending.who} to apply in [Pyre Agent](${pending.href})._`
      : '';
  const room = BOARD_LIMITS.comment - tail.length;
  const body = answer.trim();
  return (body.length > room ? `${body.slice(0, room - 1).trimEnd()}…` : body) + tail;
}

/**
 * Close a mention and post the agent's reply on the task. Only a run still
 * 'running' is closed, so the agent's report and the tick's sweep cannot
 * both reply. Returns whether this call closed it.
 */
export async function finishCardMention(
  db: SupabaseClient,
  runId: string,
  outcome: { ok: true } | { ok: false; error: string },
  /** The session reporting, for a report that lands before the start has stored it. */
  reportedSessionId?: string | null,
  /** The turn that ended, so the reply is that turn's answer. */
  turnId?: string | null
): Promise<boolean> {
  const { data, error } = await db
    .from(TABLE)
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
  const run = data as CardMentionRow;
  if (!run.session_id && reportedSessionId) {
    run.session_id = reportedSessionId;
    await db.from(TABLE).update({ session_id: reportedSessionId }).eq('id', run.id);
  }

  const answer = outcome.ok ? await mentionAnswer(db, run, turnId) : '';
  if (outcome.ok && !answer) {
    await closeRun(db, run.id, { status: 'failed', error: 'The agent ended without an answer' });
  }

  const card = await loadCard(db, run.card_id);
  if (!card) return true;

  let note = FAILED_REPLY;
  if (answer && run.session_id) {
    // What this reply proposed, not what earlier ones on the task left waiting:
    // the conversation takes one turn at a time, so anything since the
    // mention started is its own.
    const { count } = await db
      .from('pyre_agent_actions')
      .select('id', { count: 'exact', head: true })
      .eq('session_id', run.session_id)
      .eq('status', 'pending')
      .gte('created_at', run.started_at);
    const names = await getPeopleNames([run.asker_email]);
    note = replyNote(answer, {
      count: count ?? 0,
      who: personName(run.asker_email, names),
      href: `${PYRE_AGENT_HREF}?c=${encodeURIComponent(run.session_id)}`,
    });
  }

  const added = await addCardComment(db, {
    cardId: card.id,
    note,
    actor: PYRE_AGENT_ACTOR,
    detail: { agent: true, reply_to: run.event_id },
  });
  if (!added.ok) {
    await closeRun(db, run.id, { status: 'failed', error: `Reply not posted: ${added.error}` });
    return true;
  }
  await closeRun(db, run.id, { reply_event_id: added.event.id });
  await notifyAsker(db, run, card, note);
  return true;
}

/**
 * The reply reaches the card's assignees as any comment does (addCardComment);
 * the person who asked hears too when the card is not on them.
 */
async function notifyAsker(
  db: SupabaseClient,
  run: CardMentionRow,
  card: BoardCardRow,
  note: string
): Promise<void> {
  const asker = normalizeEmail(run.asker_email);
  if (!asker || card.assignee_emails.map(normalizeEmail).includes(asker)) return;
  const board = await loadBoard(db, card.board_id);
  await createNotifications(db, [asker], {
    kind: 'goal_activity',
    ...boardCommentText({
      subjectTitle: card.title,
      commenterName: PYRE_AGENT_NAME,
      excerpt: excerpt(note, 160),
    }),
    href: board ? cardHref(board.slug, card.id) : null,
    source: { type: 'board_card', id: card.id },
    actorEmail: null,
    expiresAt: daysFromNow(NOTICE_DAYS),
  });
}

/**
 * The cron job: mentions the agent never reported on, settled from the audit
 * log (answered if it holds an answer), or failed as lost. Either way the
 * task gets its reply.
 */
export async function settleStaleCardMentions(
  ctx: CronJobContext
): Promise<Record<string, unknown>> {
  const { getDb } = await import('@/lib/db');
  const db = getDb();
  if (!db) return { skipped: 'no-db' };

  const { data, error } = await db
    .from(TABLE)
    .select('*')
    .eq('status', 'running')
    .lt('started_at', new Date(Date.now() - STALE_MS).toISOString())
    .limit(50);
  if (error) throw new Error(error.message);
  const runs = (data ?? []) as CardMentionRow[];
  if (ctx.dryRun) return { stale: runs.length, dryRun: true };

  let settled = 0;
  for (const run of runs) {
    if (ctx.timeRemainingMs() < 5_000) break;
    const answered = !!(await mentionAnswer(db, run));
    const closed = await finishCardMention(
      db,
      run.id,
      answered ? { ok: true } : { ok: false, error: 'The agent never finished this reply' }
    );
    if (closed) settled += 1;
  }
  return { stale: runs.length, settled, dryRun: false };
}
