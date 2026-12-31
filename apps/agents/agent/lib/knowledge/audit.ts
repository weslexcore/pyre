// The knowledge assistant's audit log (public.knowledge_queries): one row per
// question, keyed by (session, turn), carrying who asked, the access they
// had, the tools the assistant called, its trail (narration and each tool
// call with input and result, in order — what the Ask page shows beside
// the answer, and what a reopened conversation gets back), and the answer.
// Admins review it on /admin/ask/log.
//
// Rows are assembled from stream events by two writers that run in no
// guaranteed order — the Eve channel handlers in agent/channels/eve.ts (which
// know the session's auth, so they stamp asker and scope) and the hook in
// agent/hooks/knowledge_audit.ts (which sees the inbound message, so it
// records the question) — hence every write here is an upsert on
// (session_id, turn_id) touching only its own columns. Nothing in this file
// throws: a failed audit write is logged and the turn goes on, because a
// thrown handler would fail the staff member's question.

import { getDb } from '../db';
import type { KnowledgeScope } from '../role';

const TABLE = 'knowledge_queries';
const CONFLICT = 'session_id,turn_id';

/**
 * The tool a call was for. A skill's tool is run by use_tool
 * (lib/knowledge/areas); the log and the trail record the tool itself, with
 * its own input. The chat does the same to the live stream
 * (apps/integrations/src/lib/knowledge/stream.ts): change them together.
 */
export function calledTool(
  tool: string,
  input: Record<string, unknown>
): { tool: string; input: Record<string, unknown> } {
  if (tool !== 'use_tool' || typeof input?.tool !== 'string') return { tool, input };
  const inner = input.input;
  return {
    tool: input.tool,
    input:
      typeof inner === 'object' && inner !== null && !Array.isArray(inner)
        ? (inner as Record<string, unknown>)
        : {},
  };
}

/** The tool calls recorded per turn, in order. */
export interface AuditToolCall {
  tool: string;
  input: Record<string, unknown>;
}

/**
 * One step of the turn's trail. Mirrors TrailStep in the integrations app
 * (src/lib/knowledge/trail.ts), which reads the column back.
 */
export type TrailStep =
  | { kind: 'thought'; text: string }
  | {
      kind: 'tool';
      callId: string;
      tool: string;
      input: Record<string, unknown>;
      status: 'running' | 'completed' | 'failed';
      output?: string;
      error?: string;
    };

/** Trail steps kept per turn; a knowledge turn is a handful of lookups, not fifty. */
const TRAIL_MAX_STEPS = 60;
/** Tool outputs longer than this are cut in the trail (the model still saw everything). */
export const TRAIL_OUTPUT_MAX_LENGTH = 6000;
/** Narration longer than this is cut. */
const TRAIL_THOUGHT_MAX_LENGTH = 4000;

/** A tool's output as one capped string for the trail. */
export function serializeToolOutput(output: unknown): string {
  let text: string;
  if (typeof output === 'string') text = output;
  else if (output === undefined) text = '';
  else {
    try {
      text = JSON.stringify(output, null, 2) ?? '';
    } catch {
      text = String(output);
    }
  }
  return text.length > TRAIL_OUTPUT_MAX_LENGTH
    ? `${text.slice(0, TRAIL_OUTPUT_MAX_LENGTH)}\n… (cut, ${text.length - TRAIL_OUTPUT_MAX_LENGTH} more characters)`
    : text;
}

const QUESTION_RE = /<staff-question>\s*([\s\S]*?)\s*<\/staff-question>/i;

/** The question a staff member typed, out of the message the dashboard wrapped it in. */
export function extractQuestion(message: string): string {
  const match = QUESTION_RE.exec(message);
  return (match ? match[1] : message).trim().slice(0, 20000);
}

const QUOTE_RE = /<quoted-passage>\s*([\s\S]*?)\s*<\/quoted-passage>/gi;
/** Mirrors MAX_QUOTES and MAX_QUOTE_LENGTH in the integrations app (lib/knowledge/question.ts). */
const QUOTES_MAX = 3;
const QUOTE_MAX_LENGTH = 1000;

/**
 * The passages the staff member highlighted and attached to their question:
 * the <quoted-passage> blocks the dashboard puts ahead of <staff-question>.
 * Only what comes before the question is read, so a question that happens
 * to contain the tag quotes nothing.
 */
export function extractQuotes(message: string): string[] {
  const end = message.toLowerCase().lastIndexOf('<staff-question>');
  const lead = end === -1 ? '' : message.slice(0, end);
  return [...lead.matchAll(QUOTE_RE)]
    .map((match) => match[1].trim().slice(0, QUOTE_MAX_LENGTH))
    .filter(Boolean)
    .slice(0, QUOTES_MAX);
}

const FILES_RE = /<attached-files>\s*([\s\S]*?)\s*<\/attached-files>/i;
/** Mirrors MAX_FILES in the integrations app (lib/knowledge/files.ts). */
const FILES_MAX = 4;
const FILE_NAME_MAX = 120;
/** Mirrors FILE_PATH_RE in the integrations app: a stored object's path. */
const FILE_REF_RE = /\s*\(ref:\s*(chat\/[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,140})\)\s*$/;

/** A file as the log keeps it: a name, or a name and where the object is stored. */
export type AuditAttachment = string | { name: string; path: string };

/**
 * The names of the files the staff member attached to their question: the
 * list in the <attached-files> block the dashboard puts ahead of
 * <staff-question>. Like the quotes, only what comes before the question is
 * read. The files themselves go to the model with the turn and are not kept.
 */
export function extractAttachments(message: string): AuditAttachment[] {
  const end = message.toLowerCase().lastIndexOf('<staff-question>');
  const match = FILES_RE.exec(end === -1 ? '' : message.slice(0, end));
  if (!match) return [];
  const files: AuditAttachment[] = [];
  for (const line of match[1].split('\n')) {
    const entry = line.replace(/^\s*-\s*/, '').trim();
    if (!entry) continue;
    // "(ref: <path>)" is where the dashboard stored an image or PDF.
    const ref = FILE_REF_RE.exec(entry);
    const name = (ref ? entry.slice(0, ref.index) : entry).trim().slice(0, FILE_NAME_MAX);
    if (!name) continue;
    files.push(ref ? { name, path: ref[1] } : name);
  }
  return files.slice(0, FILES_MAX);
}

const SENDER_RE = /<sent-by>\s*([^<\s]{3,320})\s*<\/sent-by>/i;

/**
 * Who sent a question into a shared conversation, when it was not its owner:
 * the <sent-by> line the dashboard puts ahead of <staff-question>. Null for
 * the owner's own questions, and for a tag typed into the question.
 */
export function extractSender(message: string): string | null {
  const end = message.toLowerCase().lastIndexOf('<staff-question>');
  const match = SENDER_RE.exec(end === -1 ? '' : message.slice(0, end));
  return match ? match[1].toLowerCase() : null;
}

function warn(step: string, error: unknown): void {
  console.warn(`[knowledge-audit] ${step} failed:`, error instanceof Error ? error.message : error);
}

/**
 * Whose conversation a turn is logged in, and who sent it when that is
 * somebody else. `owner` opened the session; in a conversation they shared,
 * `asker` can be another person, asking with their own access.
 */
export function turnPeople(
  asker: string,
  owner: string | undefined
): { askedBy: string; sentBy: string | null } {
  const askedBy = owner || asker;
  return { askedBy, sentBy: asker && asker !== askedBy ? asker : null };
}

/**
 * A turn began: record whose conversation it is, who is asking and what
 * they may see. `scope` is the asker's own; `owner` is the person who opened
 * the session (the same person, unless they shared the conversation).
 */
export async function auditTurnStarted(
  sessionId: string,
  turnId: string,
  scope: KnowledgeScope,
  owner?: string
): Promise<void> {
  const { askedBy, sentBy } = turnPeople(scope.email, owner);
  try {
    const db = getDb();
    const { error } = await db
      .from(TABLE)
      .upsert(
        {
          session_id: sessionId,
          turn_id: turnId,
          asked_by: askedBy,
          viewer_scope: scope,
          status: 'pending',
        },
        { onConflict: CONFLICT }
      );
    if (error) throw new Error(error.message);
    // In a write of its own: a database without the column still logs the turn.
    if (sentBy) {
      const { error: senderError } = await db
        .from(TABLE)
        .update({ sent_by: sentBy })
        .eq('session_id', sessionId)
        .eq('turn_id', turnId);
      if (senderError) warn('sent_by', senderError.message);
    }
  } catch (error) {
    warn('turn start', error);
  }
}

/** The model a turn is answered with. In a write of its own, like sent_by. */
export async function auditModel(sessionId: string, turnId: string, model: string): Promise<void> {
  try {
    const { error } = await getDb()
      .from(TABLE)
      .update({ model })
      .eq('session_id', sessionId)
      .eq('turn_id', turnId);
    if (error) throw new Error(error.message);
  } catch (error) {
    warn('model', error);
  }
}

/** What one model call, or one helper, used. */
export interface ModelCall {
  /** Unique within the turn, so a call that runs again replaces its own row. */
  key: string;
  model: string;
  /** What a helper was asked to do; absent for the agent's own calls. */
  helper?: string;
  usage: {
    costUsd?: number;
    inputTokens?: number;
    outputTokens?: number;
    /** The parts of inputTokens read from and written to the prompt cache. */
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
}

/** Record what a model call used (public.knowledge_model_calls), for the log's costs. */
export async function auditModelCall(
  sessionId: string,
  turnId: string,
  call: ModelCall
): Promise<void> {
  const { cacheReadTokens, cacheWriteTokens } = call.usage;
  try {
    const db = getDb();
    const { error } = await db
      .from('knowledge_model_calls')
      .upsert(
        {
          session_id: sessionId,
          turn_id: turnId,
          call_key: call.key,
          model: call.model,
          helper: call.helper?.slice(0, 120) ?? null,
          cost_usd: call.usage.costUsd ?? null,
          input_tokens: call.usage.inputTokens ?? null,
          output_tokens: call.usage.outputTokens ?? null,
        },
        { onConflict: 'session_id,turn_id,call_key' }
      );
    if (error) throw new Error(error.message);
    // In a write of its own: a database without the columns still logs the call.
    if (cacheReadTokens !== undefined || cacheWriteTokens !== undefined) {
      const { error: cacheError } = await db
        .from('knowledge_model_calls')
        .update({
          cache_read_tokens: cacheReadTokens ?? null,
          cache_write_tokens: cacheWriteTokens ?? null,
        })
        .eq('session_id', sessionId)
        .eq('turn_id', turnId)
        .eq('call_key', call.key);
      if (cacheError) warn('cache tokens', cacheError.message);
    }
  } catch (error) {
    warn('model call', error);
  }
}

/** A message the person sent into a turn already running ("Send now" in the chat). */
export interface AuditSteer {
  text: string;
  at: string;
}

/** Steer messages kept per turn. */
const STEERS_MAX = 20;

/**
 * What to write for an inbound message, given the turn's row as it stands:
 * the first message is the turn's question; any later one in the same turn
 * was steered into it (eve keeps the turnId for a `turnPolicy: "steer"`
 * send), so it is added to `steers` and the question stays the original.
 * A message already recorded either way (a replayed hook) changes nothing.
 * Exported for tests.
 */
export function questionUpdate(
  row: { question: string | null; steers: unknown },
  question: string,
  at: string
): { question: string } | { steers: AuditSteer[] } | null {
  const current = (row.question ?? '').trim();
  if (!current) return question ? { question } : null;
  if (current === question) return null;
  const steers = Array.isArray(row.steers) ? (row.steers as AuditSteer[]) : [];
  if (steers.some((s) => s?.text === question)) return null;
  return { steers: [...steers, { text: question, at }].slice(0, STEERS_MAX) };
}

/**
 * The inbound message for a turn. Update-only: the hook that calls this
 * cannot see the session's role, and a scheduler session has no row to
 * update, so the update simply matches nothing there. One short retry covers
 * the handlers landing in the other order. The first message is the
 * question; a later one in the same turn is a steer (questionUpdate). The
 * passages quoted with a question are recorded beside it (extractQuotes),
 * and so are the names of the files sent with it (extractAttachments).
 */
export async function auditQuestion(
  sessionId: string,
  turnId: string,
  message: string
): Promise<void> {
  const question = extractQuestion(message);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const db = getDb();
      const { data, error } = await db
        .from(TABLE)
        .select('id, question, steers')
        .eq('session_id', sessionId)
        .eq('turn_id', turnId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (data) {
        const change = questionUpdate(
          data as { question: string | null; steers: unknown },
          question,
          new Date().toISOString()
        );
        if (!change) return;
        const { error: updateError } = await db.from(TABLE).update(change).eq('id', data.id);
        if (updateError) throw new Error(updateError.message);
        // What they quoted goes with the question, in a write of its own: a
        // database that does not have the column yet still gets the question.
        const quotes = 'question' in change ? extractQuotes(message) : [];
        if (quotes.length > 0) {
          const { error: quotesError } = await db.from(TABLE).update({ quotes }).eq('id', data.id);
          if (quotesError) warn('quotes', quotesError.message);
        }
        // The same for the names of the files they attached.
        const attachments = 'question' in change ? extractAttachments(message) : [];
        if (attachments.length > 0) {
          const { error: filesError } = await db
            .from(TABLE)
            .update({ attachments })
            .eq('id', data.id);
          if (filesError) warn('attachments', filesError.message);
        }
        // And for who sent it, in a conversation its owner shared.
        const sentBy = 'question' in change ? extractSender(message) : null;
        if (sentBy) {
          const { error: senderError } = await db
            .from(TABLE)
            .update({ sent_by: sentBy })
            .eq('id', data.id);
          if (senderError) warn('sent_by', senderError.message);
        }
        return;
      }
    } catch (error) {
      warn('question', error);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
}

/** Tool calls the assistant requested; appended to the turn's list. */
export async function auditToolCalls(
  sessionId: string,
  turnId: string,
  calls: AuditToolCall[]
): Promise<void> {
  if (calls.length === 0) return;
  try {
    const db = getDb();
    const { data, error } = await db
      .from(TABLE)
      .select('id, tool_calls')
      .eq('session_id', sessionId)
      .eq('turn_id', turnId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return;
    const existing = Array.isArray(data.tool_calls) ? (data.tool_calls as AuditToolCall[]) : [];
    const { error: updateError } = await db
      .from(TABLE)
      .update({ tool_calls: [...existing, ...calls].slice(0, 50) })
      .eq('id', data.id);
    if (updateError) throw new Error(updateError.message);
  } catch (error) {
    warn('tool calls', error);
  }
}

/**
 * Read-modify-write the turn's trail. The two channel handlers that touch it
 * (actions.requested, action.result) run for different events in stream
 * order, so the window for a lost update is small; a lost step shows up as
 * a gap in the trail, never as a failed turn.
 */
async function updateTrail(
  sessionId: string,
  turnId: string,
  step: string,
  change: (trail: TrailStep[]) => TrailStep[] | null
): Promise<void> {
  try {
    const db = getDb();
    const { data, error } = await db
      .from(TABLE)
      .select('id, trail')
      .eq('session_id', sessionId)
      .eq('turn_id', turnId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return;
    const existing = Array.isArray(data.trail) ? (data.trail as TrailStep[]) : [];
    const next = change(existing);
    if (!next) return;
    const { error: updateError } = await db
      .from(TABLE)
      .update({ trail: next.slice(0, TRAIL_MAX_STEPS) })
      .eq('id', data.id);
    if (updateError) throw new Error(updateError.message);
  } catch (error) {
    warn(step, error);
  }
}

/** Narration the assistant wrote before calling a tool, or a reasoning block. */
export async function auditThought(sessionId: string, turnId: string, text: string): Promise<void> {
  const trimmed = text.trim().slice(0, TRAIL_THOUGHT_MAX_LENGTH);
  if (!trimmed) return;
  await updateTrail(sessionId, turnId, 'trail thought', (trail) => [
    ...trail,
    { kind: 'thought', text: trimmed },
  ]);
}

/** Tool calls the assistant requested, appended to the trail as running. */
export async function auditTrailCalls(
  sessionId: string,
  turnId: string,
  calls: Array<{ callId: string; tool: string; input: Record<string, unknown> }>
): Promise<void> {
  if (calls.length === 0) return;
  await updateTrail(sessionId, turnId, 'trail calls', (trail) => {
    const known = new Set(trail.map((s) => (s.kind === 'tool' ? s.callId : '')));
    const added = calls
      .filter((c) => !known.has(c.callId))
      .map<TrailStep>((c) => ({ kind: 'tool', ...c, status: 'running' }));
    return added.length > 0 ? [...trail, ...added] : null;
  });
}

/**
 * A tool call's result, recorded on its trail step. The step is normally
 * there already (its request event came first); one short retry covers the
 * handlers landing in the other order.
 */
export async function auditTrailResult(
  sessionId: string,
  turnId: string,
  result: { callId: string; status: 'completed' | 'failed'; output: unknown; error?: string }
): Promise<void> {
  const output = serializeToolOutput(result.output);
  for (let attempt = 0; attempt < 2; attempt++) {
    let found = false;
    await updateTrail(sessionId, turnId, 'trail result', (trail) => {
      found = trail.some((s) => s.kind === 'tool' && s.callId === result.callId);
      if (!found) return null;
      return trail.map((s) =>
        s.kind === 'tool' && s.callId === result.callId
          ? {
              ...s,
              status: result.status,
              output,
              ...(result.error ? { error: result.error } : {}),
            }
          : s
      );
    });
    if (found) return;
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
}

/** A finished assistant block that is an answer (not narration before a tool call). */
export async function auditAnswer(sessionId: string, turnId: string, answer: string): Promise<void> {
  try {
    const { error } = await getDb()
      .from(TABLE)
      .update({ answer })
      .eq('session_id', sessionId)
      .eq('turn_id', turnId);
    if (error) throw new Error(error.message);
  } catch (error) {
    warn('answer', error);
  }
}

/** The turn's outcome. */
export async function auditOutcome(
  sessionId: string,
  turnId: string,
  status: 'answered' | 'failed' | 'cancelled',
  errorMessage?: string
): Promise<void> {
  try {
    const { error } = await getDb()
      .from(TABLE)
      .update({
        status,
        error: errorMessage ?? null,
        answered_at: new Date().toISOString(),
      })
      .eq('session_id', sessionId)
      .eq('turn_id', turnId);
    if (error) throw new Error(error.message);
  } catch (error) {
    warn('outcome', error);
  }
}
