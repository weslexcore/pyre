// A task's Pyre Agent conversation. Every comment that names the agent on a
// card lands in one conversation (lib/pyre-agent/card-mentions), so the agent
// has everything asked and done on that task in front of it, whoever asked.
// Which conversation that is comes from the mentions themselves
// (public.pyre_agent_card_mentions): the one the card's latest mention ran
// in. Its owner is whoever's mention opened it; the others who name the
// agent on the card are added to it as a shared conversation's people are,
// and each is answered with their own access. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { sessionsOf } from '@/lib/knowledge/conversation';
import type { TaskLink } from '@/lib/knowledge/history';
import { cardHref } from '@/lib/suggestions/types';

const MENTIONS = 'pyre_agent_card_mentions';

export interface TaskConversation {
  /** The conversation: its first session's id. */
  conversationId: string;
  /** Whose conversation it is: the audit log files every turn under them. */
  ownerEmail: string;
  /** Its latest session, the one a new message goes to. */
  sessionId: string;
}

/** The conversation a session is in and whose it is; null when the log holds nothing of it yet. */
async function conversationOfSession(
  db: SupabaseClient,
  sessionId: string
): Promise<{ conversationId: string; ownerEmail: string } | null> {
  const { data: linkData } = await db
    .from('pyre_agent_session_links')
    .select('conversation_id, owner_email')
    .eq('session_id', sessionId)
    .maybeSingle();
  const link = linkData as { conversation_id: string; owner_email: string } | null;
  if (link) return { conversationId: link.conversation_id, ownerEmail: link.owner_email };
  const { data: rowData } = await db
    .from('knowledge_queries')
    .select('asked_by')
    .eq('session_id', sessionId)
    .order('asked_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  const owner = (rowData as { asked_by: string | null } | null)?.asked_by;
  return owner ? { conversationId: sessionId, ownerEmail: owner } : null;
}

/**
 * The conversation a card's mentions go to: the one its latest mention ran
 * in, unless its owner has deleted it (then the next mention starts afresh).
 * `exceptRunId` is the mention being started, which has no session yet.
 */
export async function taskConversationOf(
  db: SupabaseClient,
  cardId: string,
  exceptRunId?: string
): Promise<TaskConversation | null> {
  let query = db
    .from(MENTIONS)
    .select('id, session_id, asker_email')
    .eq('card_id', cardId)
    .not('session_id', 'is', null)
    .order('started_at', { ascending: false })
    .limit(1);
  if (exceptRunId) query = query.neq('id', exceptRunId);
  const { data } = await query.maybeSingle();
  const last = data as { session_id: string; asker_email: string } | null;
  if (!last) return null;

  const found = (await conversationOfSession(db, last.session_id)) ?? {
    conversationId: last.session_id,
    ownerEmail: last.asker_email,
  };
  const { data: state } = await db
    .from('pyre_agent_conversation_states')
    .select('state')
    .eq('owner_email', found.ownerEmail)
    .eq('conversation_id', found.conversationId)
    .maybeSingle();
  if ((state as { state: string } | null)?.state === 'deleted') return null;

  const sessions = await sessionsOf(db, found.ownerEmail, found.conversationId);
  return { ...found, sessionId: sessions[sessions.length - 1] ?? found.conversationId };
}

/** Add someone who named the agent on the task to its conversation. Best-effort. */
export async function addToTaskConversation(
  db: SupabaseClient,
  conversation: Pick<TaskConversation, 'conversationId' | 'ownerEmail'>,
  email: string
): Promise<void> {
  if (email === conversation.ownerEmail) return;
  const { error } = await db.from('pyre_agent_conversation_shares').upsert(
    {
      conversation_id: conversation.conversationId,
      owner_email: conversation.ownerEmail,
      shared_with_email: email,
    },
    { onConflict: 'conversation_id,shared_with_email', ignoreDuplicates: true }
  );
  if (error) console.warn('[task-conversations] could not add them to it:', error.message);
}

/**
 * The task each of these conversations belongs to, for the ones that have
 * one: conversation id → its card. A conversation is a task's when a mention
 * on the card ran in any of its sessions.
 */
export async function taskLinksFor(
  db: SupabaseClient,
  conversationIds: readonly string[]
): Promise<Map<string, TaskLink>> {
  const links = new Map<string, TaskLink>();
  const ids = [...new Set(conversationIds)].filter(Boolean);
  if (ids.length === 0) return links;

  const { data: linkRows } = await db
    .from('pyre_agent_session_links')
    .select('session_id, conversation_id')
    .in('conversation_id', ids);
  const conversationOf = new Map<string, string>(ids.map((id) => [id, id]));
  for (const row of (linkRows ?? []) as { session_id: string; conversation_id: string }[]) {
    conversationOf.set(row.session_id, row.conversation_id);
  }

  // A database without the table yet has no task conversations.
  const { data: mentionRows, error } = await db
    .from(MENTIONS)
    .select('session_id, card_id, started_at')
    .in('session_id', [...conversationOf.keys()])
    .order('started_at', { ascending: false });
  if (error) return links;
  const cardOf = new Map<string, string>();
  for (const row of (mentionRows ?? []) as { session_id: string; card_id: string }[]) {
    const conversationId = conversationOf.get(row.session_id);
    if (conversationId && !cardOf.has(conversationId)) cardOf.set(conversationId, row.card_id);
  }
  if (cardOf.size === 0) return links;

  const { data: cardRows } = await db
    .from('board_cards')
    .select('id, title, board_id')
    .in('id', [...new Set(cardOf.values())]);
  const cards = (cardRows ?? []) as { id: string; title: string; board_id: string }[];
  const { data: boardRows } =
    cards.length > 0
      ? await db
          .from('boards')
          .select('id, slug, card_noun')
          .in('id', [...new Set(cards.map((card) => card.board_id))])
      : { data: [] };
  const boards = new Map(
    ((boardRows ?? []) as { id: string; slug: string; card_noun: string }[]).map((board) => [
      board.id,
      board,
    ])
  );
  for (const [conversationId, cardId] of cardOf) {
    const card = cards.find((entry) => entry.id === cardId);
    const board = card ? boards.get(card.board_id) : undefined;
    if (!card || !board) continue;
    links.set(conversationId, {
      cardId,
      title: card.title,
      noun: board.card_noun || 'task',
      href: cardHref(board.slug, card.id),
    });
  }
  return links;
}
