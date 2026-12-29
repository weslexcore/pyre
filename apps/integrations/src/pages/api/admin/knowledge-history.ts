// A staff member's own conversations with the knowledge assistant, for the
// history sidebar on /admin/ask. Reads the assistant's audit log
// (public.knowledge_queries, written by pyre-agents) filtered to the
// caller's session email — nobody sees anyone else's questions here; the
// admin-only review of everyone's is /api/admin/knowledge-log.
//
//   GET                → { conversations } — the caller's conversations, newest activity first
//   GET ?sessionId=…   → { sessionId, conversationId, token, turns, routine } — one
//                        conversation's questions,
//                        answers and trails in order, plus a signed token that lets the caller
//                        continue it (the ask route decides whether the session is
//                        still there; if not, the next question starts fresh)
//
//   POST { sessionId, action } → { ok } — action is archive, unarchive or delete: how
//                        the caller wants one of their conversations listed
//                        (public.pyre_agent_conversation_states). Archived ones come
//                        back in the list marked `archived`; deleted ones are left out
//                        and no longer open. Neither touches the audit log itself.
//
//   POST { sessionId, action } → { ok } — pin or unpin: whether the caller's own list
//                        shows it under Pinned (public.pyre_agent_conversation_pins).
//                        Anyone who can open a conversation can pin it, a shared
//                        one included; nobody else's list changes. 409 past
//                        MAX_PINNED. Pinned ones come back marked `pinned`, however
//                        long ago they were last written in.
//
//   POST { sessionId, action: 'rename', title } → { title } — the owner's own name
//                        for it, replacing whatever it was called.
//   POST { sessionId, action: 'title' } → { title } — the conversation's written
//                        title (lib/knowledge/title.ts): returned if it has one, else
//                        a small model writes it from the first question and answer,
//                        once. 409 until there is a question to go on; 503 when no
//                        model can be reached. The list and a single read carry it.
//
// A conversation a saved routine opened (lib/pyre-agent/routines) carries
// `routine` — which routine, when and how it ran, its schedule — in both
// reads, so the page can mark it as the routine's rather than a question
// someone typed. A routine run's conversation is readable as soon as the
// run starts, before its first turn is logged (turns: []), so Run now can
// open it and stream the answer in.
//
// A conversation can span sessions: when its agent session ended and the
// person wrote again, it carried on in a new session linked to the first
// (lib/knowledge/conversation). The list shows it once, under its first
// session's id; reading it returns every session's turns in order, marks
// where a new session picked up, and hands back the live (newest) session
// with its token, so the next question goes there.
//
// The token is minted here because the log proves ownership: a row with
// this session id and the caller's email means they opened it. Same gate as
// the ask route — the Ask page grant on /admin/users.

import type { APIRoute } from 'astro';
import { listStaff } from '@/lib/auth/access';
import { requirePage } from '@/lib/auth/admin';
import { getDb } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { beginMutation, dbError, json } from '@/lib/http/route';
import { createAskSessionToken } from '@/lib/knowledge/ask-token';
import { conversationMap, conversationOf, sessionsOf } from '@/lib/knowledge/conversation';
import { filesFromJson } from '@/lib/knowledge/files';
import {
  applyConversationStates,
  applyConversationTitles,
  type ConversationAction,
  type ConversationStateRow,
  type ConversationSummary,
  type ConversationTurn,
  cleanTypedTitle,
  groupConversations,
  type HistoryRow,
  limitConversations,
  MAX_PINNED,
  quotesFromJson,
  type RoutineRunOrigin,
  steersFromJson,
  TYPED_TITLE_MAX_LENGTH,
} from '@/lib/knowledge/history';
import { conversationAccess, MAX_SHARED_WITH, SHARES, sharedWith } from '@/lib/knowledge/sharing';
import { generateConversationTitle, TITLE_MODEL } from '@/lib/knowledge/title';
import { trailFromJson } from '@/lib/knowledge/trail';
import { pageMentionCandidates } from '@/lib/mentions';
import { describeCadence } from '@/lib/pyre-agent/cadence';
import { emailLinksFor } from '@/lib/pyre-agent/email-conversations';
import { cadenceOf, type RoutineRow, type RoutineRunRow } from '@/lib/pyre-agent/routines';
import { taskLinksFor } from '@/lib/pyre-agent/task-conversations';

export const prerender = false;

const PAGE = '/admin/ask';

/** Rows scanned for the list — plenty of questions for one person's sidebar. */
const MAX_ROWS = 600;
/** Conversations the sidebar shows. */
const MAX_CONVERSATIONS = 100;
/** Questions in one conversation. */
const MAX_TURNS = 200;
const STATES = 'pyre_agent_conversation_states';
const TITLES = 'pyre_agent_conversation_titles';
const PINS = 'pyre_agent_conversation_pins';
const ACTIONS: readonly ConversationAction[] = ['archive', 'unarchive', 'delete'];

interface TurnRow {
  id: string;
  session_id: string;
  question: string;
  answer: string | null;
  status: ConversationTurn['status'];
  error: string | null;
  trail: unknown;
  steers: unknown;
  quotes?: unknown;
  attachments?: unknown;
  sent_by?: string | null;
  asked_at: string;
}

export const GET: APIRoute = async ({ cookies, request }) => {
  const gate = await requirePage(cookies, PAGE);
  if (gate instanceof Response) return gate;

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const email = normalizeEmail(gate.user.email);
  if (!email) return json({ error: 'No session email' }, 403);

  const params = new URL(request.url).searchParams;
  const sessionId = (params.get('sessionId') ?? '').trim();

  // Who a conversation can be shared with: the page's other holders.
  if (params.get('people') === '1') {
    const people = pageMentionCandidates((await listStaff()) ?? [], PAGE)
      .filter((person) => person.email !== email)
      .map((person) => ({ email: person.email, name: person.name }));
    return json({ people });
  }

  if (!sessionId) {
    const pinned = await pinnedBy(db, email);
    const { data, error } = await db
      .from('knowledge_queries')
      .select('session_id, question, asked_at')
      .eq('asked_by', email)
      .order('asked_at', { ascending: false })
      .limit(MAX_ROWS);
    if (error) return dbError(error);
    // Continuing sessions fold into the conversation they continue.
    const scanned = (data ?? []) as HistoryRow[];
    const folded = await conversationMap(db, email, [...new Set(scanned.map((r) => r.session_id))]);
    const recent = scanned.map((row) => ({
      ...row,
      session_id: folded.get(row.session_id) ?? row.session_id,
    }));
    const rows = [...recent, ...(await olderPinnedRows(db, email, pinned, recent))];
    const { data: states, error: statesError } = await db
      .from(STATES)
      .select('conversation_id, state, updated_at')
      .eq('owner_email', email);
    // The list still loads on a database that does not have the table yet.
    if (statesError) console.warn('[knowledge-history] conversation states:', statesError.message);
    // Every conversation first, so the ones deleted do not use up the limit.
    const listed = limitConversations(
      applyConversationStates(
        groupConversations(rows, Math.max(1, rows.length)),
        (states ?? []) as ConversationStateRow[]
      ),
      pinned,
      MAX_CONVERSATIONS
    );
    const { data: titles } =
      listed.length > 0
        ? await db
            .from(TITLES)
            .select('conversation_id, title')
            .eq('owner_email', email)
            .in(
              'conversation_id',
              listed.map((c) => c.sessionId)
            )
        : { data: [] };
    const conversations = applyConversationTitles(
      listed,
      (titles ?? []) as { conversation_id: string; title: string }[]
    );
    if (conversations.length > 0) {
      const { data: runs } = await db
        .from('pyre_agent_routine_runs')
        .select('session_id, routine_id, routine_title')
        .eq('owner_email', email)
        .in(
          'session_id',
          conversations.map((c) => c.sessionId)
        );
      const bySession = new Map(
        ((runs ?? []) as Pick<RoutineRunRow, 'session_id' | 'routine_id' | 'routine_title'>[]).map(
          (run) => [run.session_id, run]
        )
      );
      for (const conversation of conversations) {
        const run = bySession.get(conversation.sessionId);
        if (run) conversation.routine = { routineId: run.routine_id, title: run.routine_title };
      }
    }
    // The ones the caller shared say with whom; the ones shared with the
    // caller are listed among their own, by when they were last written in.
    const mine = await sharedByMe(db, email);
    for (const conversation of conversations) {
      const people = mine.get(conversation.sessionId);
      if (people) conversation.sharedWith = people;
    }
    const all = [...conversations, ...(await sharedWithMe(db, email, pinned))].sort(
      (a, b) => new Date(b.lastAt).getTime() - new Date(a.lastAt).getTime()
    );
    // A task's conversation says which task (lib/pyre-agent/task-conversations).
    // An email thread's says so (lib/pyre-agent/email-conversations).
    const ids = all.map((conversation) => conversation.sessionId);
    const [tasks, emails] = await Promise.all([taskLinksFor(db, ids), emailLinksFor(db, ids)]);
    for (const conversation of all) {
      const task = tasks.get(conversation.sessionId);
      if (task) conversation.task = task;
      const thread = emails.get(conversation.sessionId);
      if (thread) conversation.email = thread;
      if (pinned.has(conversation.sessionId)) conversation.pinned = true;
    }
    return json({ conversations: all });
  }

  // Any session of a conversation opens the whole conversation. One shared
  // with the caller is read as its owner's (lib/knowledge/sharing).
  const access = await conversationAccess(db, email, sessionId);
  if (access.role === 'none') return json({ error: 'Conversation not found' }, 404);
  const owner = access.ownerEmail;
  const conversationId = await conversationOf(db, owner, sessionId);
  const { data: state } = await db
    .from(STATES)
    .select('state')
    .eq('owner_email', owner)
    .eq('conversation_id', conversationId)
    .maybeSingle();
  if ((state as { state: string } | null)?.state === 'deleted') {
    return json({ error: 'Conversation not found' }, 404);
  }
  const sessions = await sessionsOf(db, owner, conversationId);
  const live = sessions[sessions.length - 1];
  const routine = await routineOrigin(db, owner, conversationId);

  const TURN_COLUMNS = 'id, session_id, question, answer, status, error, trail, steers, asked_at';
  const readTurns = (columns: string) =>
    db
      .from('knowledge_queries')
      .select(columns)
      .eq('asked_by', owner)
      .in('session_id', sessions)
      .order('asked_at', { ascending: true })
      .limit(MAX_TURNS);
  // A database that does not have the newer columns yet still opens the
  // conversation, without what it lacks: each read asks for one fewer.
  let { data, error } = await readTurns(`${TURN_COLUMNS}, quotes, attachments, sent_by`);
  if (error) ({ data, error } = await readTurns(`${TURN_COLUMNS}, quotes, attachments`));
  if (error) ({ data, error } = await readTurns(`${TURN_COLUMNS}, quotes`));
  if (error) ({ data, error } = await readTurns(TURN_COLUMNS));
  if (error) return dbError(error);

  const rows = (data ?? []) as unknown as TurnRow[];
  if (rows.length === 0 && !routine && sessions.length === 1) {
    return json({ error: 'Conversation not found' }, 404);
  }

  const turns: ConversationTurn[] = rows.map((row, index) => ({
    id: row.id,
    question: row.question,
    answer: row.answer,
    status: row.status,
    error: row.error,
    trail: trailFromJson(row.trail),
    steers: steersFromJson(row.steers),
    ...(quotesFromJson(row.quotes).length > 0 ? { quotes: quotesFromJson(row.quotes) } : {}),
    ...(filesFromJson(row.attachments).length > 0 ? { files: filesFromJson(row.attachments) } : {}),
    ...(row.sent_by ? { sentBy: row.sent_by } : {}),
    askedAt: row.asked_at,
    // The first question a new session took, after the one before it ended.
    ...(index > 0 && row.session_id !== rows[index - 1].session_id
      ? { continuesConversation: true }
      : {}),
  }));

  return json({
    sessionId: live,
    conversationId,
    token: createAskSessionToken(live, email),
    turns,
    routine,
    // The task it belongs to, when comments on one named the agent into it.
    task: (await taskLinksFor(db, [conversationId])).get(conversationId) ?? null,
    // The email thread it is, when it was opened by emailing the agent.
    email: (await emailLinksFor(db, [conversationId])).get(conversationId) ?? null,
    // Who is in it: nobody else, unless its owner shared it.
    sharing: {
      role: access.role,
      owner,
      with: await sharedWith(db, owner, conversationId),
      me: email,
    },
  });
};

/** The conversations the caller pinned. */
async function pinnedBy(
  db: NonNullable<ReturnType<typeof getDb>>,
  email: string
): Promise<Set<string>> {
  const { data, error } = await db.from(PINS).select('conversation_id').eq('user_email', email);
  // The list still loads on a database that does not have the table yet.
  if (error) console.warn('[knowledge-history] conversation pins:', error.message);
  return new Set(((data ?? []) as { conversation_id: string }[]).map((row) => row.conversation_id));
}

/**
 * The rows of `owner`'s pinned conversations that the scan of recent
 * questions did not reach, under their conversation's id: a pinned one
 * stays listed however old it is. A pin on somebody else's conversation
 * finds nothing here, as the rows are the owner's only.
 */
async function olderPinnedRows(
  db: NonNullable<ReturnType<typeof getDb>>,
  owner: string,
  pinned: Iterable<string>,
  recent: HistoryRow[]
): Promise<HistoryRow[]> {
  const reached = new Set(recent.map((row) => row.session_id));
  const missing = [...pinned].filter((id) => !reached.has(id));
  const found = await Promise.all(
    missing.map(async (conversationId) => {
      const { data } = await db
        .from('knowledge_queries')
        .select('session_id, question, asked_at')
        .eq('asked_by', owner)
        .in('session_id', await sessionsOf(db, owner, conversationId))
        .order('asked_at', { ascending: false })
        .limit(MAX_TURNS);
      return ((data ?? []) as HistoryRow[]).map((row) => ({ ...row, session_id: conversationId }));
    })
  );
  return found.flat();
}

/** The conversations the caller shared, and with whom. */
async function sharedByMe(
  db: NonNullable<ReturnType<typeof getDb>>,
  email: string
): Promise<Map<string, string[]>> {
  const { data } = await db
    .from(SHARES)
    .select('conversation_id, shared_with_email')
    .eq('owner_email', email);
  const byConversation = new Map<string, string[]>();
  for (const row of (data ?? []) as { conversation_id: string; shared_with_email: string }[]) {
    byConversation.set(row.conversation_id, [
      ...(byConversation.get(row.conversation_id) ?? []),
      row.shared_with_email,
    ]);
  }
  return byConversation;
}

/** The conversations other people shared with the caller, each marked with its owner. */
async function sharedWithMe(
  db: NonNullable<ReturnType<typeof getDb>>,
  email: string,
  pinned: ReadonlySet<string>
): Promise<ConversationSummary[]> {
  const { data: shareData } = await db
    .from(SHARES)
    .select('conversation_id, owner_email')
    .eq('shared_with_email', email)
    .limit(MAX_CONVERSATIONS);
  const shares = (shareData ?? []) as { conversation_id: string; owner_email: string }[];
  if (shares.length === 0) return [];
  const ownerOf = new Map(shares.map((s) => [s.conversation_id, s.owner_email]));
  const ids = [...ownerOf.keys()];

  // Every session of each, folded into its conversation.
  const { data: linkData } = await db
    .from('pyre_agent_session_links')
    .select('session_id, conversation_id')
    .in('conversation_id', ids);
  const conversationOfSession = new Map(ids.map((id) => [id, id]));
  for (const link of (linkData ?? []) as { session_id: string; conversation_id: string }[]) {
    conversationOfSession.set(link.session_id, link.conversation_id);
  }
  const { data: rowData } = await db
    .from('knowledge_queries')
    .select('session_id, question, asked_at, asked_by')
    .in('session_id', [...conversationOfSession.keys()])
    .order('asked_at', { ascending: false })
    .limit(MAX_ROWS);
  const recent = ((rowData ?? []) as (HistoryRow & { asked_by: string | null })[])
    .map((row) => ({
      ...row,
      session_id: conversationOfSession.get(row.session_id) ?? row.session_id,
    }))
    .filter((row) => row.asked_by === ownerOf.get(row.session_id));
  const older = await Promise.all(
    [...new Set(ownerOf.values())].map((owner) =>
      olderPinnedRows(
        db,
        owner,
        ids.filter((id) => pinned.has(id) && ownerOf.get(id) === owner),
        recent
      )
    )
  );
  const rows = [...recent, ...older.flat()];
  const grouped = groupConversations(rows, Math.max(1, rows.length));

  // Named as their owner named them; gone once their owner deleted them.
  const [{ data: titles }, { data: states }] = await Promise.all([
    db.from(TITLES).select('conversation_id, title, owner_email').in('conversation_id', ids),
    db
      .from(STATES)
      .select('conversation_id, owner_email')
      .eq('state', 'deleted')
      .in('conversation_id', ids),
  ]);
  type Owned = { conversation_id: string; owner_email: string };
  const theirs = <T extends Owned>(list: unknown): T[] =>
    ((list ?? []) as T[]).filter((row) => row.owner_email === ownerOf.get(row.conversation_id));
  const deleted = new Set(theirs<Owned>(states).map((row) => row.conversation_id));
  return applyConversationTitles(
    grouped.filter((conversation) => !deleted.has(conversation.sessionId)),
    theirs<Owned & { title: string }>(titles)
  ).map((conversation) => ({ ...conversation, sharedBy: ownerOf.get(conversation.sessionId) }));
}

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const { db, email, body } = ready;

  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
  if (!sessionId || sessionId.length > 200) return json({ error: 'sessionId is required' }, 400);
  // Someone a conversation was shared with takes themselves out of it.
  if (body.action === 'leave') {
    const access = await conversationAccess(db, email, sessionId);
    if (access.role !== 'collaborator') return json({ error: 'Conversation not found' }, 404);
    const { error } = await db
      .from(SHARES)
      .delete()
      .eq('conversation_id', access.conversationId)
      .eq('shared_with_email', email);
    if (error) return dbError(error);
    await unpin(db, access.conversationId, email);
    return json({ ok: true });
  }
  // Anyone in a conversation can pin it, in their own list.
  if (body.action === 'pin' || body.action === 'unpin') {
    const access = await conversationAccess(db, email, sessionId);
    if (access.role === 'none') return json({ error: 'Conversation not found' }, 404);
    const { conversationId, ownerEmail } = access;
    if (body.action === 'unpin') {
      const { error } = await unpin(db, conversationId, email);
      if (error) return dbError(error);
      return json({ ok: true });
    }
    if (!(await conversationExists(db, ownerEmail, conversationId))) {
      return json({ error: 'Conversation not found' }, 404);
    }
    const pinned = await pinnedBy(db, email);
    if (!pinned.has(conversationId) && pinned.size >= MAX_PINNED) {
      return json({ error: `You can pin ${MAX_PINNED} conversations at most` }, 409);
    }
    const { error } = await db
      .from(PINS)
      .upsert(
        { user_email: email, conversation_id: conversationId },
        { onConflict: 'user_email,conversation_id', ignoreDuplicates: true }
      );
    if (error) return dbError(error);
    return json({ ok: true });
  }
  const sharing = body.action === 'share' || body.action === 'unshare';
  const naming = body.action === 'title';
  const renaming = body.action === 'rename';
  const action = ACTIONS.find((a) => a === body.action);
  if (!action && !naming && !renaming && !sharing) {
    return json(
      {
        error:
          'action must be archive, unarchive, delete, pin, unpin, title, rename, share, unshare or leave',
      },
      400
    );
  }
  const renamed = renaming ? cleanTypedTitle(body.title) : null;
  if (renaming && !renamed) {
    return json({ error: `title is required (${TYPED_TITLE_MAX_LENGTH} characters at most)` }, 400);
  }

  // Theirs only: the log (or a routine run) has to show the caller opened it.
  const conversationId = await conversationOf(db, email, sessionId);
  const sessions = await sessionsOf(db, email, conversationId);
  const { data: owned, error: ownedError } = await db
    .from('knowledge_queries')
    .select('id')
    .eq('asked_by', email)
    .in('session_id', sessions)
    .limit(1);
  if (ownedError) return dbError(ownedError);
  if ((owned ?? []).length === 0 && !(await routineOrigin(db, email, conversationId))) {
    return json({ error: 'Conversation not found' }, 404);
  }

  // Its owner adds or removes someone: only people who hold the page, who
  // then read it and write into it with the owner's access.
  if (sharing) {
    const target = normalizeEmail(typeof body.email === 'string' ? body.email : '');
    if (!target || target === email) return json({ error: 'email is required' }, 400);
    if (body.action === 'unshare') {
      const { error } = await db
        .from(SHARES)
        .delete()
        .eq('conversation_id', conversationId)
        .eq('owner_email', email)
        .eq('shared_with_email', target);
      if (error) return dbError(error);
      await unpin(db, conversationId, target);
      return json({ with: await sharedWith(db, email, conversationId) });
    }
    const holders = pageMentionCandidates((await listStaff()) ?? [], PAGE);
    if (!holders.some((person) => person.email === target)) {
      return json({ error: 'Only people who can use Pyre Agent can be added' }, 400);
    }
    const have = await sharedWith(db, email, conversationId);
    if (!have.includes(target) && have.length >= MAX_SHARED_WITH) {
      return json(
        { error: `A conversation can be shared with ${MAX_SHARED_WITH} people at most` },
        409
      );
    }
    const { error } = await db
      .from(SHARES)
      .upsert(
        { conversation_id: conversationId, owner_email: email, shared_with_email: target },
        { onConflict: 'conversation_id,shared_with_email', ignoreDuplicates: true }
      );
    if (error) return dbError(error);
    return json({ with: await sharedWith(db, email, conversationId) });
  }

  if (renamed) {
    const { error } = await db
      .from(TITLES)
      .upsert(
        { owner_email: email, conversation_id: conversationId, title: renamed, model: 'manual' },
        { onConflict: 'owner_email,conversation_id' }
      );
    if (error) return dbError(error);
    return json({ title: renamed });
  }

  if (!action) {
    const { data: existing } = await db
      .from(TITLES)
      .select('title')
      .eq('owner_email', email)
      .eq('conversation_id', conversationId)
      .maybeSingle();
    const have = (existing as { title: string } | null)?.title;
    if (have) return json({ title: have });

    const { data: first, error: firstError } = await db
      .from('knowledge_queries')
      .select('question, answer')
      .eq('asked_by', email)
      .in('session_id', sessions)
      .order('asked_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (firstError) return dbError(firstError);
    const opening = first as { question: string | null; answer: string | null } | null;
    if (!opening?.question?.trim()) return json({ error: 'Nothing to name yet' }, 409);

    let title: string | null;
    try {
      title = await generateConversationTitle(opening.question, opening.answer);
    } catch (e) {
      console.warn('[knowledge-history] could not title a conversation:', e);
      title = null;
    }
    if (!title) return json({ error: 'No title could be written' }, 503);

    // Two tabs can both get here; the first row stands and both show a title.
    const { error: saveError } = await db
      .from(TITLES)
      .upsert(
        { owner_email: email, conversation_id: conversationId, title, model: TITLE_MODEL },
        { onConflict: 'owner_email,conversation_id', ignoreDuplicates: true }
      );
    if (saveError) return dbError(saveError);
    // What is stored, which is another tab's (or a rename) if that got in first.
    const { data: stored } = await db
      .from(TITLES)
      .select('title')
      .eq('owner_email', email)
      .eq('conversation_id', conversationId)
      .maybeSingle();
    return json({ title: (stored as { title: string } | null)?.title ?? title });
  }

  if (action === 'unarchive') {
    const { error } = await db
      .from(STATES)
      .delete()
      .eq('owner_email', email)
      .eq('conversation_id', conversationId)
      .eq('state', 'archived');
    if (error) return dbError(error);
    return json({ ok: true });
  }

  const { error } = await db.from(STATES).upsert(
    {
      owner_email: email,
      conversation_id: conversationId,
      state: action === 'archive' ? 'archived' : 'deleted',
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'owner_email,conversation_id' }
  );
  if (error) return dbError(error);
  // Put away is not kept at the top; a deleted one is gone for everyone in it.
  await unpin(db, conversationId, action === 'archive' ? email : null);
  if (action === 'delete') {
    // Nothing should still be waiting to send into a conversation that is gone.
    await db
      .from('pyre_agent_queued_messages')
      .delete()
      .eq('owner_email', email)
      .eq('conversation_id', conversationId);
  }
  return json({ ok: true });
};

/** Take a conversation out of one person's pinned ones, or (null) out of everyone's. */
function unpin(
  db: NonNullable<ReturnType<typeof getDb>>,
  conversationId: string,
  email: string | null
) {
  const pins = db.from(PINS).delete().eq('conversation_id', conversationId);
  return email ? pins.eq('user_email', email) : pins;
}

/**
 * Whether `owner` really has this conversation: the log or a routine run
 * says they opened it, and they have not deleted it.
 */
async function conversationExists(
  db: NonNullable<ReturnType<typeof getDb>>,
  owner: string,
  conversationId: string
): Promise<boolean> {
  const { data: state } = await db
    .from(STATES)
    .select('state')
    .eq('owner_email', owner)
    .eq('conversation_id', conversationId)
    .eq('state', 'deleted')
    .maybeSingle();
  if (state) return false;
  const { data } = await db
    .from('knowledge_queries')
    .select('id')
    .eq('asked_by', owner)
    .in('session_id', await sessionsOf(db, owner, conversationId))
    .limit(1);
  return (data ?? []).length > 0 || !!(await routineOrigin(db, owner, conversationId));
}

/** The routine run that opened this conversation, when it is one of the caller's. */
async function routineOrigin(
  db: NonNullable<ReturnType<typeof getDb>>,
  email: string,
  sessionId: string
): Promise<RoutineRunOrigin | null> {
  const { data } = await db
    .from('pyre_agent_routine_runs')
    .select('*')
    .eq('session_id', sessionId)
    .eq('owner_email', email)
    .limit(1)
    .maybeSingle();
  const run = data as RoutineRunRow | null;
  if (!run) return null;
  const { data: routineData } = run.routine_id
    ? await db.from('pyre_agent_routines').select('*').eq('id', run.routine_id).maybeSingle()
    : { data: null };
  const routine = routineData as RoutineRow | null;
  return {
    routineId: routine?.id ?? null,
    title: routine?.title ?? run.routine_title,
    trigger: run.trigger,
    ranAt: run.started_at,
    schedule: routine ? describeCadence(cadenceOf(routine)) : null,
    enabled: routine?.enabled ?? false,
    prompt: routine?.prompt ?? null,
  };
}
