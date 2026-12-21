// What Pyre Agent remembers about the person asking (public.pyre_agent_memories):
// read here, straight from the database, at the start of each knowledge turn
// and folded into the prompt (agent/instructions/role.ts), so a memory the
// person added on /admin/ask/settings, or one of the agent's proposals they
// applied, is there from their next message on.
//
// The agent never writes them: propose_memory, propose_memory_update and
// propose_forget_memory store a proposal (memory.create, memory.update,
// memory.delete) through the integrations app, applied when the person
// presses Apply or at once when their auto-approve covers that kind.
//
// Never fatal: an unreachable database or a table not there yet reads as no
// memories, and the turn goes on without them.

import { getDb } from '../db';

/** The integrations app's own limit (lib/pyre-agent/memories); a bound on the prompt too. */
export const MAX_MEMORIES = 100;
const MAX_LENGTH = 500;

export interface Memory {
  id: string;
  content: string;
  updatedAt: string;
}

/** The person's memories, oldest first; [] when there are none or they could not be read. */
export async function loadMemories(email: string): Promise<Memory[]> {
  if (!email) return [];
  try {
    const { data, error } = await getDb()
      .from('pyre_agent_memories')
      .select('id, content, updated_at')
      .eq('owner_email', email)
      .order('created_at', { ascending: true })
      .limit(MAX_MEMORIES);
    if (error) throw new Error(error.message);
    return ((data ?? []) as { id: string; content: string; updated_at: string }[]).map((row) => ({
      id: row.id,
      content: row.content,
      updatedAt: row.updated_at,
    }));
  } catch (error) {
    console.warn('[memories] load failed:', error);
    return [];
  }
}

/**
 * The memories as the prompt lists them: one line each, with the id the
 * update and forget tools take. Their text is the person's (or an applied
 * proposal's), so it is flattened to one line and clipped, and anything that
 * looks like a tag is defused: it cannot close the block it sits in.
 */
export function memoriesBlock(memories: Memory[]): string {
  if (memories.length === 0) {
    return 'You do not remember anything about this person yet.';
  }
  const lines = memories.slice(0, MAX_MEMORIES).map((memory) => {
    const text = memory.content
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_LENGTH)
      .replace(/</g, '‹')
      .replace(/>/g, '›');
    return `- [${memory.id}] (${memory.updatedAt.slice(0, 10)}) ${text}`;
  });
  return `<memories>\n${lines.join('\n')}\n</memories>`;
}
