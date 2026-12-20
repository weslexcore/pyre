// The live data an artifact's page may ask for (pyre.read in
// ./artifact-frame): the same reads Pyre Agent makes in a conversation, by
// the same names, each behind its own page grant. A read is always answered
// as the person looking at the artifact, never as whoever owns it, so a
// shared dashboard shows each viewer what the dashboard itself would show
// them, and tells the rest that they lack the page.
//
// Two callers: /api/admin/agent-artifacts (a page being looked at, with the
// viewer's own session) and /api/agent/pyre op 'artifact_data' (the agent
// trying a read while it writes the page, as the person in the conversation).
// Nothing here changes anything. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { isPyreReadOp, PYRE_READ_OPS, runPyreRead } from './read-ops';
import { AGENT_READS, isAgentReadOp, runAgentRead } from './reads';
import type { AgentReader } from './reads/types';

/**
 * Reads an artifact cannot use: photos come back as addresses the frame is
 * not allowed to load, and finished markdown it has no use for.
 */
const NOT_FOR_ARTIFACTS = new Set(['photos']);

/** Every source a page may read, by name. */
export function artifactSources(): string[] {
  return [
    ...Object.keys(AGENT_READS).filter((op) => !NOT_FOR_ARTIFACTS.has(op)),
    ...PYRE_READ_OPS,
  ].sort();
}

export function isArtifactSource(source: unknown): source is string {
  return (
    typeof source === 'string' &&
    !NOT_FOR_ARTIFACTS.has(source) &&
    (isAgentReadOp(source) || isPyreReadOp(source))
  );
}

/** One read for an artifact, as `reader`. */
export async function runArtifactRead(
  db: SupabaseClient,
  reader: AgentReader,
  source: unknown,
  input: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!isArtifactSource(source)) {
    return {
      status: 400,
      body: { error: `source must be one of: ${artifactSources().join(', ')}` },
    };
  }
  try {
    return isAgentReadOp(source)
      ? await runAgentRead(db, reader, source, input)
      : await runPyreRead(db, reader, source, input);
  } catch (error) {
    console.error(`[pyre-agent] artifact read ${source} failed:`, error);
    return { status: 500, body: { error: 'The read failed' } };
  }
}
