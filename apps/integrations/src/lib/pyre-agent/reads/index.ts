// Every Pyre Agent read in this folder, by the op name pyre-agents calls on
// /api/agent/pyre. One entry per slice of the dashboard, each with its own
// grant check and its own filters (see ./types). runAgentRead is the whole
// dispatch: refuse when the person lacks the page's grant, otherwise read
// with their input. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { checklistRunsRead } from './checklists';
import { findATimeRead } from './find-a-time';
import { LOST_FOUND_READ } from './lost-found';
import { myNotificationsRead } from './notifications';
import { scheduleLintRead } from './schedule-lint';
import { SUGGESTIONS_READ } from './suggestions';
import { type AgentRead, type AgentReader, isReadError } from './types';

export const AGENT_READS: Record<string, AgentRead> = {
  checklist_runs: checklistRunsRead,
  my_notifications: myNotificationsRead,
  lost_found: LOST_FOUND_READ,
  suggestions: SUGGESTIONS_READ,
  schedule_lint: scheduleLintRead,
  find_a_time: findATimeRead,
};

export function isAgentReadOp(op: unknown): op is string {
  return typeof op === 'string' && Object.prototype.hasOwnProperty.call(AGENT_READS, op);
}

/** The read's result and the HTTP status to answer with. */
export async function runAgentRead(
  db: SupabaseClient,
  reader: AgentReader,
  op: string,
  input: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const read = AGENT_READS[op];
  if (!read) return { status: 400, body: { error: `Unknown read ${op}` } };
  if (!read.canRead(reader.access)) return { status: 403, body: { error: read.noAccess } };
  const result = await read.read(db, reader, input);
  if (isReadError(result)) {
    return { status: result.status ?? 400, body: { error: result.error } };
  }
  return { status: 200, body: result };
}
