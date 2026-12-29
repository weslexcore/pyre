// Which Pyre Agent conversations are email threads: the ones someone opened by
// writing to the agent's own address (lib/pyre-agent/inbound-email). A chat the
// agent sent an email from has a thread too, but is still a chat. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { EmailLink } from '@/lib/knowledge/history';

/** The email thread each of these conversations is, for the ones that are one. */
export async function emailLinksFor(
  db: SupabaseClient,
  conversationIds: readonly string[]
): Promise<Map<string, EmailLink>> {
  const ids = [...new Set(conversationIds)].filter(Boolean);
  if (ids.length === 0) return new Map();
  const { data, error } = await db
    .from('pyre_agent_email_threads')
    .select('conversation_id, subject')
    .eq('started_by', 'email')
    .in('conversation_id', ids);
  // The history still loads on a database that does not have the table yet.
  if (error) console.warn('[email-conversations] email threads:', error.message);
  return new Map(
    ((data ?? []) as { conversation_id: string; subject: string }[]).map((row) => [
      row.conversation_id,
      { subject: row.subject },
    ])
  );
}
