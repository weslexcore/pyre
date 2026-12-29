// Sharing a Pyre Agent conversation (public.pyre_agent_conversation_shares).
// A conversation stays its owner's: its log rows are the owner's. The people
// it is shared with read it and write into it, each with their own access:
// a follow-up carries the sender's knowledge scope, and the agent answers
// that turn within it (apps/agents agent/lib/role.ts). Each question records
// who sent it (knowledge_queries.sent_by).
//
// Every route that takes a session or conversation id asks conversationAccess
// first, and scopes its reads by the owner it returns.

import type { SupabaseClient } from '@supabase/supabase-js';

export const SHARES = 'pyre_agent_conversation_shares';

/** The most people one conversation can be shared with. */
export const MAX_SHARED_WITH = 10;

/** The Realtime topic a shared conversation's changes are broadcast on. */
export function chatTopic(conversationId: string): string {
  return `pyre-chat:${conversationId}`;
}

export interface ConversationAccess {
  /** The conversation: its first session's id. */
  conversationId: string;
  /** Whose conversation it is; reads of its log are scoped by this. */
  ownerEmail: string;
  /**
   * 'owner' also covers a session nothing is known about yet (a question
   * just sent): every read stays scoped to the caller, so that is safe.
   * 'none' is somebody else's conversation that is not shared with them.
   */
  role: 'owner' | 'collaborator' | 'none';
}

/** What `email` may do with the conversation `sessionId` belongs to. */
export async function conversationAccess(
  db: SupabaseClient,
  email: string,
  sessionId: string
): Promise<ConversationAccess> {
  const { data: linkData } = await db
    .from('pyre_agent_session_links')
    .select('conversation_id, owner_email')
    .eq('session_id', sessionId)
    .maybeSingle();
  const link = linkData as { conversation_id: string; owner_email: string } | null;
  const conversationId = link?.conversation_id ?? sessionId;
  if (link?.owner_email === email) return { conversationId, ownerEmail: email, role: 'owner' };

  // A database without the table yet has no shares: the read fails quietly.
  const { data: shareData } = await db
    .from(SHARES)
    .select('owner_email')
    .eq('conversation_id', conversationId)
    .eq('shared_with_email', email)
    .maybeSingle();
  const share = shareData as { owner_email: string } | null;
  if (share) return { conversationId, ownerEmail: share.owner_email, role: 'collaborator' };

  // Not shared with them: theirs, unless the log says somebody else opened it.
  let other = link ? link.owner_email : null;
  if (!link) {
    const { data: rowData } = await db
      .from('knowledge_queries')
      .select('asked_by')
      .eq('session_id', sessionId)
      .limit(1)
      .maybeSingle();
    other = (rowData as { asked_by: string | null } | null)?.asked_by ?? null;
  }
  return {
    conversationId,
    ownerEmail: email,
    role: other && other !== email ? 'none' : 'owner',
  };
}

/** The people a conversation is shared with, in the order they were added. */
export async function sharedWith(
  db: SupabaseClient,
  ownerEmail: string,
  conversationId: string
): Promise<string[]> {
  const { data } = await db
    .from(SHARES)
    .select('shared_with_email, created_at')
    .eq('conversation_id', conversationId)
    .eq('owner_email', ownerEmail)
    .order('created_at', { ascending: true });
  return ((data ?? []) as { shared_with_email: string }[]).map((row) => row.shared_with_email);
}

/**
 * Share a conversation with these people, as far as there is room for them.
 * The caller has checked that they hold the Pyre Agent page. Best-effort.
 */
export async function shareWith(
  db: SupabaseClient,
  conversation: { conversationId: string; ownerEmail: string },
  emails: readonly string[]
): Promise<void> {
  const { conversationId, ownerEmail } = conversation;
  const wanted = [...new Set(emails)].filter((email) => email !== ownerEmail);
  if (wanted.length === 0) return;
  const have = await sharedWith(db, ownerEmail, conversationId);
  const added = wanted
    .filter((email) => !have.includes(email))
    .slice(0, Math.max(0, MAX_SHARED_WITH - have.length));
  if (added.length === 0) return;
  const { error } = await db.from(SHARES).upsert(
    added.map((email) => ({
      conversation_id: conversationId,
      owner_email: ownerEmail,
      shared_with_email: email,
    })),
    { onConflict: 'conversation_id,shared_with_email', ignoreDuplicates: true }
  );
  if (error) console.warn('[pyre-agent] could not share the conversation:', error.message);
}

/**
 * The lines that tell the assistant a question in a shared conversation came
 * from someone other than its owner. Outside <staff-question>, like the
 * quotes; the <sent-by> line is what the audit hook records.
 */
export function buildEmailOnlySenderBlock(email: string): string {
  return (
    'This message is from a colleague you emailed from this conversation, not from the person who ' +
    'started it. They were not given the conversation: they have seen only the emails.\n' +
    `<sent-by>${email.replace(/[<>\s]/g, '')}</sent-by>`
  );
}

/** The same for someone the conversation is shared with. */
export function buildSenderBlock(email: string): string {
  return (
    "This message is from a colleague the conversation's owner shared it with, not from the " +
    'person who started it. Answer them as part of the same conversation.\n' +
    `<sent-by>${email.replace(/[<>\s]/g, '')}</sent-by>`
  );
}
