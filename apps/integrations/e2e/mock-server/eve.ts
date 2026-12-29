// A stand-in for pyre-agents (the Eve app) under /agents, so the app's agent
// features run for real against the e2e stack: the app opens sessions, sends
// follow-ups and reads session streams exactly as it does in production
// (lib/schedule/eve-session.ts), and the "agent" calls the app back through
// its real /api/agent/* routes.
//
// No model runs here. What a Pyre Agent (knowledge) session does is scripted
// by the spec (e2e/eve.ts): each turn is a list of tool calls and an answer.
// The mock carries out each call the way pyre-agents' tools do (the same
// /api/agent/pyre ops and the same wrapping of results), writes the turn to
// the audit log the chat reads back (knowledge_queries), reports a routine
// run's end (/api/agent/routines) and a task-comment mention's
// (/api/agent/card-mentions), and records the events the chat streams.
// So which tool the model would choose is not tested here; what the app does
// with each call is.
//
// Scheduler sessions (the board's Draft button, a Pyre Agent draft) and
// suggester sessions only park: the spec plays the scheduler by saving a
// proposal through /api/agent/proposals with the session id, and the
// suggester by saving through /api/agent/suggestions with the session's run
// (recorded from its headers, with the record it is about).
//
//   POST /agents/eve/v1/session               open a session ({ message })
//   POST /agents/eve/v1/session/:id           a follow-up ({ message,
//                                             turnPolicy? }) — 'steer' joins
//                                             a held turn (see below)
//   POST /agents/eve/v1/session/:id/cancel    stop the running turn ({ turnId? })
//   GET  /agents/eve/v1/session/:id/stream    the event log as NDJSON
//                                             (?startIndex=-1: the newest event)
//
// A scripted turn with `hold` plays like a model still writing: it streams
// `hold.partial` and then waits, with the session running and the stream
// held open (live NDJSON), until one of three things ends it. A cancel ends
// it as eve does (`turn.cancelled`, `session.waiting`, the log row marked
// cancelled, no answer). A steer follow-up joins it: the message is
// recorded on the row's `steers` the way the agent's audit hook does, and
// the turn finishes with its scripted answer. The spec's release
// (control API) finishes it with its answer.
//
// Control API for specs (e2e/pyre-agent-helpers.ts):
//   POST /agents/__scripts                    { match, turns } — a knowledge
//                                             session whose opening message
//                                             contains `match` plays `turns`
//   GET  /agents/__sessions                   every session and its messages
//   POST /agents/__sessions/:id               { state } — park it ('waiting'),
//                                             make it busy ('running') or end
//                                             it ('gone')
//   POST /agents/__sessions/:id/report-routine report completion after the
//                                             app has stored the session id
//   POST /agents/__sessions/:id/report-mention the same, for a session a task
//                                             comment naming the agent opened
//   POST /agents/__sessions/:id/report-email   the same, for one an email opened
//   POST /agents/__sessions/:id/release       finish a held turn with its answer

import type { MockRequest, MockResponse, MockRoute } from '@pyre/e2e-utils/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { AGENT_API_SECRET, AGENTS_PATH, EVE_CHANNEL_SECRET } from '../agent-secrets';
import { APP_URL } from '../ports';

export type EveRole = 'scheduler' | 'knowledge' | 'suggester';
export type EveState = 'waiting' | 'running' | 'gone';

export interface ScriptCall {
  tool: string;
  input: Record<string, unknown>;
}

export interface ScriptTurn {
  calls?: ScriptCall[];
  answer: string;
  /** Hold the turn open after streaming `partial`, until it is cancelled, steered or released. */
  hold?: { partial?: string };
}

export interface EveSessionView {
  id: string;
  role: EveRole;
  state: EveState;
  scope: Record<string, unknown> | null;
  /** The knowledge scope the latest message carried, as pyre-agents answers it. */
  lastScope: Record<string, unknown> | null;
  routineRunId: string | null;
  /** The task-comment mention the session was opened for (x-pyre-card-mention). */
  cardMentionId: string | null;
  /** The email to the agent's address it is answering (x-pyre-email-run). */
  emailRunId: string | null;
  /** Which level the latest message asked for (x-pyre-intelligence). */
  intelligence: string | null;
  /** Suggester sessions: the run to save into, and the record (`shift_note:<id>`). */
  suggestRunId: string | null;
  suggestSource: string | null;
  /** When it was opened (ms since the epoch), so a spec sees only its own. */
  createdAt: number;
  messages: string[];
  /** Each scripted call's output, in order, for knowledge sessions. */
  outputs: Array<{ tool: string; output: unknown }>;
  /** Cancel requests received, by the turnId each named ('' for none). */
  cancels: string[];
  /** Whether a held turn is waiting right now. */
  holding: boolean;
}

interface EveEvent {
  type: string;
  data?: Record<string, unknown>;
}

type HoldEnd = 'cancel' | 'steer' | 'release';

interface Session extends Omit<EveSessionView, 'holding'> {
  events: EveEvent[];
  turns: ScriptTurn[];
  turnCount: number;
  /**
   * A knowledge turn is being played, held or not. Its stream stays open
   * until the session is waiting again, as eve's does while a turn runs.
   */
  writing: boolean;
  /** The held turn, and how to end it. */
  held: { turnId: string; end: (how: HoldEnd) => void } | null;
  /** Streams waiting for the next event. */
  waiters: Array<() => void>;
}

/** Record an event and wake every live stream of the session. */
function emit(session: Session, event: EveEvent): void {
  session.events.push(event);
  const waiters = session.waiters;
  session.waiters = [];
  for (const wake of waiters) wake();
}

/** Until the session's next event, the timeout, or the client going away. */
function nextEvent(session: Session, signal: AbortSignal, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    signal.addEventListener('abort', done);
    session.waiters.push(done);
  });
}

const SESSION_BASE = `${AGENTS_PATH}/eve/v1/session`;
const sessions = new Map<string, Session>();
const scripts: Array<{ match: string; turns: ScriptTurn[] }> = [];
let sequence = 0;

let supabase: SupabaseClient | null = null;
function db(): SupabaseClient {
  if (supabase) return supabase;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('mock Eve needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
  supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return supabase;
}

function header(request: MockRequest, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function authorized(request: MockRequest): boolean {
  return header(request, 'authorization') === `Bearer ${EVE_CHANNEL_SECRET}`;
}

const unauthorized: MockResponse = { status: 401, json: { code: 'unauthorized' } };

/** A message as text: a plain string, or its text parts, with each file part named as `[file count.png image/png]`. */
function messageText(message: unknown): string {
  if (!Array.isArray(message)) return String(message ?? '');
  return (message as { type: string; text?: string; filename?: string; mediaType?: string }[])
    .map((part) =>
      part.type === 'file' ? `[file ${part.filename} ${part.mediaType}]` : (part.text ?? '')
    )
    .join('\n');
}

/** The question inside a knowledge message's <staff-question> block, as the audit hook records it. */
function questionOf(message: string): string {
  const match = /<staff-question>\n?([\s\S]*?)\n?<\/staff-question>/.exec(message);
  return (match?.[1] ?? message).trim();
}

/** One call to the app's /api/agent/* as pyre-agents makes it. */
async function callApp(path: string, body: Record<string, unknown>) {
  const response = await fetch(`${APP_URL}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${AGENT_API_SECRET}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let parsed: Record<string, unknown>;
  try {
    parsed = (await response.json()) as Record<string, unknown>;
  } catch {
    parsed = { error: `Non-JSON response (HTTP ${response.status})` };
  }
  return { status: response.status, body: parsed };
}

/**
 * A schedule-draft tool, carried out as pyre-agents' lib/knowledge/schedule-drafts.ts
 * does: refused before the network without the scope's grant, otherwise one
 * /api/agent/pyre op as the person, its result wrapped the same way.
 */
async function runTool(session: Session, call: ScriptCall): Promise<unknown> {
  const scope = session.scope ?? {};
  const email = typeof scope.email === 'string' ? scope.email : '';
  if (call.tool.includes('schedule') && scope.scheduleManage !== true) {
    return {
      error:
        'This person cannot manage the schedule, so they cannot draft or confirm one. A schedule manager or an admin can.',
    };
  }
  const pyre = async (op: string, input: Record<string, unknown>) => {
    const { status, body } = await callApp('/api/agent/pyre', {
      email,
      sessionId: session.id,
      op,
      input,
      ...(op === 'propose'
        ? { approval: session.lastScope?.approval, routineRunId: session.lastScope?.routineRunId }
        : {}),
    });
    return status >= 400
      ? { error: typeof body.error === 'string' ? body.error : `Request failed (HTTP ${status})` }
      : body;
  };
  switch (call.tool) {
    case 'get_schedule_draft':
      return pyre('schedule_draft', call.input);
    case 'draft_schedule':
    case 'revise_schedule_draft': {
      const result = await pyre(
        call.tool === 'draft_schedule' ? 'schedule_start' : 'schedule_revise',
        call.input
      );
      if ('error' in result) return result;
      return {
        ...result,
        scheduleDraft: { weekStart: call.input.weekStart },
        note: 'Started, not finished.',
      };
    }
    case 'propose_schedule_review': {
      const result = await pyre('propose', { ...call.input, kind: 'schedule.review' });
      if ('error' in result) return result;
      return { ...result, note: 'Proposed, not applied.' };
    }
    case 'propose_opening_hours': {
      const result = await pyre('propose', { ...call.input, kind: 'opening_hours.change' });
      if ('error' in result) return result;
      return { ...result, note: 'Proposed, not applied.' };
    }
    case 'propose_shifts': {
      const result = await pyre('propose', { ...call.input, kind: 'schedule_shift.create' });
      if ('error' in result) return result;
      return { ...result, note: 'Proposed, not applied.' };
    }
    case 'propose_card_update': {
      const result = await pyre('propose', { ...call.input, kind: 'board_card.update' });
      if ('error' in result) return result;
      return { ...result, note: 'Proposed, not applied.' };
    }
    case 'propose_memory': {
      const result = await pyre('propose', { ...call.input, kind: 'memory.create' });
      if ('error' in result) return result;
      return { ...result, note: 'Proposed.' };
    }
    case 'propose_new_template': {
      const result = await pyre('propose', { ...call.input, kind: 'email_template.create' });
      if ('error' in result) return result;
      return { ...result, note: 'Proposed, not applied.' };
    }
    case 'propose_new_segment': {
      const result = await pyre('propose', { ...call.input, kind: 'segment.create' });
      if ('error' in result) return result;
      return { ...result, note: 'Proposed, not applied.' };
    }
    case 'propose_shift_crew':
    case 'propose_request_decisions':
    case 'propose_availability': {
      const kind = {
        propose_shift_crew: 'schedule_crew.change',
        propose_request_decisions: 'schedule_request.decide',
        propose_availability: 'schedule_availability.change',
      }[call.tool];
      const result = await pyre('propose', { ...call.input, kind });
      if ('error' in result) return result;
      return { ...result, note: 'Proposed, not applied.' };
    }
    case 'list_pages':
      return pyre('pages', {});
    case 'open_page': {
      const result = await pyre('open_page', call.input);
      if ('error' in result) return result;
      return { ...result, note: 'Opening on their screen now.' };
    }
    case 'create_artifact': {
      const result = await pyre('artifact_create', call.input);
      if ('error' in result) return result;
      return { ...result, note: 'Drawn in the chat.' };
    }
    case 'update_artifact': {
      // '$last' stands for the artifact this session made last: a script is
      // written before the id exists.
      const made = [...session.outputs]
        .reverse()
        .map((entry) => (entry.output as { artifact?: { id?: unknown } } | null)?.artifact?.id)
        .find((id): id is string => typeof id === 'string');
      const id = call.input.id === '$last' ? made : call.input.id;
      const result = await pyre('artifact_update', { ...call.input, id });
      if ('error' in result) return result;
      return { ...result, note: 'Changed.' };
    }
    case 'read_artifact_data':
      return pyre('artifact_data', call.input);
    case 'suggest_journey_edit':
    case 'suggest_newsletter_edit': {
      const kind = call.tool === 'suggest_journey_edit' ? 'journey.edit' : 'newsletter.edit';
      const { rationale, ...payload } = call.input;
      const result = await pyre('suggest', { kind, payload, rationale });
      if ('error' in result) return result;
      return { ...result, note: 'Suggested, not applied.' };
    }
    case 'revise_suggestion': {
      const result = await pyre('revise_suggestion', call.input);
      if ('error' in result) return result;
      return { ...result, note: 'Revised, not applied.' };
    }
    default:
      throw new Error(`mock Eve has no tool ${call.tool}`);
  }
}

/** Upsert the turn's audit row the way pyre-agents' lib/knowledge/audit.ts does. */
async function audit(session: Session, turnId: string, fields: Record<string, unknown>) {
  const { error } = await db()
    .from('knowledge_queries')
    .upsert(
      {
        session_id: session.id,
        turn_id: turnId,
        asked_by: String(session.scope?.email ?? ''),
        viewer_scope: session.scope ?? {},
        ...fields,
      },
      { onConflict: 'session_id,turn_id' }
    );
  if (error) throw new Error(`[mock eve] audit failed: ${error.message}`);
}

/** Record a steer on the turn's row, as the agent's audit hook does (questionUpdate). */
async function auditSteer(session: Session, turnId: string, text: string) {
  const { data, error } = await db()
    .from('knowledge_queries')
    .select('steers')
    .eq('session_id', session.id)
    .eq('turn_id', turnId)
    .single();
  if (error) throw new Error(`[mock eve] steer read failed: ${error.message}`);
  const steers = Array.isArray(data.steers) ? data.steers : [];
  await audit(session, turnId, { steers: [...steers, { text, at: new Date().toISOString() }] });
}

/**
 * Play the session's next scripted turn to the end, as one agent turn.
 * `onHeld` is called when a held turn starts waiting, so the request that
 * started it can answer while the turn runs on.
 */
async function runKnowledgeTurn(
  session: Session,
  message: string,
  onHeld: () => void = () => {}
): Promise<void> {
  const turn = session.turns[session.turnCount];
  if (!turn) throw new Error(`No scripted turn ${session.turnCount + 1} for ${session.id}`);
  session.turnCount += 1;
  const turnId = `turn-${session.turnCount}`;
  const question = questionOf(message);
  session.state = 'running';
  emit(session, { type: 'turn.started', data: { turnId } });
  await audit(session, turnId, { question, status: 'pending' });

  const trail: Record<string, unknown>[] = [];
  const toolCalls: Record<string, unknown>[] = [];
  for (const [index, call] of (turn.calls ?? []).entries()) {
    const callId = `${turnId}-call-${index + 1}`;
    emit(session, {
      type: 'actions.requested',
      data: { actions: [{ kind: 'tool-call', toolName: call.tool, callId, input: call.input }] },
    });
    const output = await runTool(session, call);
    session.outputs.push({ tool: call.tool, output });
    emit(session, {
      type: 'action.result',
      data: { status: 'completed', result: { kind: 'tool-result', callId, output } },
    });
    toolCalls.push({ tool: call.tool, input: call.input });
    trail.push({
      kind: 'tool',
      callId,
      tool: call.tool,
      input: call.input,
      status: 'completed',
      output: JSON.stringify(output, null, 2),
    });
  }

  if (turn.hold) {
    if (turn.hold.partial) {
      emit(session, {
        type: 'message.appended',
        data: { turnId, messageDelta: turn.hold.partial },
      });
    }
    const how = await new Promise<HoldEnd>((end) => {
      session.held = { turnId, end };
      onHeld();
    });
    session.held = null;
    if (how === 'cancel') {
      // eve: the turn ends without an answer; the agent marks the row cancelled.
      emit(session, { type: 'turn.cancelled', data: { turnId } });
      await audit(session, turnId, {
        status: 'cancelled',
        trail,
        tool_calls: toolCalls,
        answered_at: new Date().toISOString(),
      });
      session.state = 'waiting';
      emit(session, { type: 'session.waiting' });
      return;
    }
  }

  emit(session, {
    type: 'message.completed',
    data: { turnId, message: turn.answer, finishReason: 'stop' },
  });
  await audit(session, turnId, {
    answer: turn.answer,
    trail,
    tool_calls: toolCalls,
    status: 'answered',
    answered_at: new Date().toISOString(),
  });
  session.state = 'waiting';
  emit(session, { type: 'session.waiting' });

  // The spec releases a routine's completion through the control API once
  // the app has persisted its session id. Never guess that ordering with a
  // sleep: under load it can finish the run before its conversation exists.
}

function parseScope(raw: string | undefined | null): Record<string, unknown> | null {
  try {
    return JSON.parse(raw ?? 'null') as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

function sessionIdOf(path: string): string {
  return decodeURIComponent(path.slice(SESSION_BASE.length + 1).split('/')[0] ?? '');
}

async function openSession(request: MockRequest): Promise<MockResponse> {
  if (!authorized(request)) return unauthorized;
  const message = messageText((request.body as { message?: unknown })?.message);
  const role = (header(request, 'x-pyre-agent') ?? 'scheduler') as EveRole;
  const scope = parseScope(header(request, 'x-pyre-knowledge-scope'));
  const id = `e2e-eve-${role}-${Date.now().toString(36)}-${++sequence}`;
  const script = role === 'knowledge' ? scripts.find((s) => message.includes(s.match)) : undefined;
  const session: Session = {
    id,
    role,
    state: 'waiting',
    scope,
    lastScope: scope,
    routineRunId: header(request, 'x-pyre-routine-run') ?? null,
    cardMentionId: header(request, 'x-pyre-card-mention') ?? null,
    emailRunId: header(request, 'x-pyre-email-run') ?? null,
    intelligence: header(request, 'x-pyre-intelligence') ?? null,
    suggestRunId: header(request, 'x-pyre-suggest-run') ?? null,
    suggestSource: header(request, 'x-pyre-suggest-source') ?? null,
    createdAt: Date.now(),
    messages: [message],
    outputs: [],
    cancels: [],
    events: [],
    turns: script?.turns ?? [],
    turnCount: 0,
    writing: false,
    held: null,
    waiters: [],
  };
  sessions.set(id, session);
  if (role === 'knowledge') {
    await startKnowledgeTurn(session, message);
  } else {
    // A scheduler (or suggester) turn: the spec plays it through the app's
    // agent API; the session parks waiting for a follow-up.
    session.events.push({ type: 'turn.started', data: { turnId: 'turn-1' } });
    session.events.push({ type: 'session.waiting' });
  }
  return { json: { sessionId: id }, headers: { 'x-eve-session-id': id } };
}

/**
 * Run a knowledge turn; answer once it has finished, or, for a held turn,
 * once it is holding (it runs on in the background, as an agent turn does).
 */
async function startKnowledgeTurn(session: Session, message: string): Promise<void> {
  let held: () => void = () => {};
  const holding = new Promise<void>((resolve) => {
    held = resolve;
  });
  session.writing = true;
  const run = runKnowledgeTurn(session, message, held).finally(() => {
    session.writing = false;
  });
  run.catch((error) => console.error('[mock eve] turn failed', error));
  await Promise.race([run, holding]);
}

async function followUp(request: MockRequest): Promise<MockResponse> {
  if (!authorized(request)) return unauthorized;
  const session = sessions.get(sessionIdOf(request.path));
  if (!session || session.state === 'gone') {
    return { status: 409, json: { code: 'session_not_active' } };
  }
  const body = (request.body ?? {}) as { message?: unknown; turnPolicy?: unknown };
  const message = messageText(body.message);
  // Steer: the message joins the held turn (same turnId) and it finishes.
  if (body.turnPolicy === 'steer' && session.held) {
    const { turnId, end } = session.held;
    session.messages.push(message);
    await auditSteer(session, turnId, questionOf(message));
    end('steer');
    return { status: 202, json: { ok: true, sessionId: session.id, status: 'accepted' } };
  }
  if (session.state === 'running') return { status: 409, json: { code: 'session_busy' } };
  session.messages.push(message);
  // As pyre-agents reads it: the mention is the message's, not the session's.
  session.cardMentionId = header(request, 'x-pyre-card-mention') ?? null;
  session.emailRunId = header(request, 'x-pyre-email-run') ?? null;
  session.intelligence = header(request, 'x-pyre-intelligence') ?? null;
  session.lastScope = parseScope(header(request, 'x-pyre-knowledge-scope')) ?? session.lastScope;
  if (session.role === 'knowledge') {
    await startKnowledgeTurn(session, message);
  } else {
    session.events.push({
      type: 'turn.started',
      data: { turnId: `turn-${session.messages.length}` },
    });
    session.events.push({ type: 'session.waiting' });
  }
  return { json: { ok: true } };
}

/** What the stream ends on now, for a session a spec moved to `state`. */
function stateEvent(state: EveState): EveEvent {
  return state === 'running'
    ? { type: 'turn.started', data: { turnId: 'busy' } }
    : state === 'gone'
      ? { type: 'session.completed' }
      : { type: 'session.waiting' };
}

function cancel(request: MockRequest): MockResponse {
  if (!authorized(request)) return unauthorized;
  const session = sessions.get(decodeURIComponent(request.path.split('/').at(-2) ?? ''));
  const turnId = (request.body as { turnId?: unknown } | undefined)?.turnId;
  session?.cancels.push(typeof turnId === 'string' ? turnId : '');
  // As eve: a cancel naming an older turn never stops the current one.
  if (!session?.held || (typeof turnId === 'string' && turnId !== session.held.turnId)) {
    return { json: { ok: true, status: 'no_active_turn' } };
  }
  session.held.end('cancel');
  return { status: 202, json: { ok: true, sessionId: session.id, status: 'accepted' } };
}

/**
 * A held turn's stream stays open and sends each event as it happens, until
 * the session is waiting again: what the chat sees while an answer is
 * written, and what Stop and Send now act on.
 */
function liveStream(session: Session, start: number) {
  return async function* (signal: AbortSignal): AsyncGenerator<string> {
    yield '\n';
    let index = Math.max(0, start);
    while (!signal.aborted) {
      while (index < session.events.length) {
        yield `${JSON.stringify(session.events[index])}\n`;
        index += 1;
      }
      if (session.state !== 'running') return;
      await nextEvent(session, signal, 30_000);
    }
  };
}

function stream(request: MockRequest): MockResponse {
  if (!authorized(request)) return unauthorized;
  const session = sessions.get(sessionIdOf(request.path));
  if (!session) return { status: 404, json: { code: 'session_not_found' } };
  const start = Number.parseInt(request.query.get('startIndex') ?? '0', 10);
  // Mid-turn, held or between its answer and session.waiting (the turn's
  // audit write): a closed stream there would end on a made-up event, and the
  // app would read the session as gone and start a new one.
  if (session.held || session.writing) {
    // Mid-answer: the newest event already reads as running.
    const tailIndex = String(session.events.length - 1);
    if (start < 0) {
      return {
        text: `\n${JSON.stringify(session.events[session.events.length - 1])}\n`,
        headers: { 'Content-Type': 'application/x-ndjson', 'x-eve-stream-tail-index': tailIndex },
      };
    }
    return {
      stream: liveStream(session, start),
      headers: { 'Content-Type': 'application/x-ndjson', 'x-eve-stream-tail-index': tailIndex },
    };
  }
  const events = [...session.events];
  const last = events[events.length - 1];
  if (!last || last.type !== stateEvent(session.state).type) events.push(stateEvent(session.state));
  const lines = start < 0 ? events.slice(-1) : events.slice(Math.max(0, start));
  return {
    // Eve opens the stream with a keep-alive line before the first event.
    text: `\n${lines.map((e) => JSON.stringify(e)).join('\n')}\n`,
    headers: {
      'Content-Type': 'application/x-ndjson',
      'x-eve-stream-tail-index': String(events.length - 1),
    },
  };
}

function view(session: Session): EveSessionView {
  const {
    id,
    role,
    state,
    scope,
    lastScope,
    routineRunId,
    cardMentionId,
    emailRunId,
    intelligence,
    suggestRunId,
    suggestSource,
    createdAt,
    messages,
    outputs,
    cancels,
  } = session;
  return {
    id,
    role,
    state,
    scope,
    lastScope,
    routineRunId,
    cardMentionId,
    emailRunId,
    intelligence,
    suggestRunId,
    suggestSource,
    createdAt,
    messages,
    outputs,
    cancels,
    holding: session.held !== null,
  };
}

export function eveRoutes(): MockRoute[] {
  const sessionPath = new RegExp(`^${SESSION_BASE}/[^/]+$`);
  const streamPath = new RegExp(`^${SESSION_BASE}/[^/]+/stream$`);
  const controlPath = new RegExp(`^${AGENTS_PATH}/__sessions/[^/]+$`);
  const reportPath = new RegExp(`^${AGENTS_PATH}/__sessions/[^/]+/report-routine$`);
  const mentionPath = new RegExp(`^${AGENTS_PATH}/__sessions/[^/]+/report-mention$`);
  const emailPath = new RegExp(`^${AGENTS_PATH}/__sessions/[^/]+/report-email$`);
  const cancelPath = new RegExp(`^${SESSION_BASE}/[^/]+/cancel$`);
  const releasePath = new RegExp(`^${AGENTS_PATH}/__sessions/[^/]+/release$`);
  return [
    { method: 'POST', path: SESSION_BASE, handler: openSession },
    { method: 'POST', path: sessionPath, handler: followUp },
    { method: 'POST', path: cancelPath, handler: cancel },
    { path: streamPath, handler: stream },
    // -- Control API ---------------------------------------------------------
    {
      method: 'POST',
      path: releasePath,
      handler: ({ path }) => {
        const session = sessions.get(decodeURIComponent(path.split('/').at(-2) ?? ''));
        if (!session?.held) return { status: 409, json: { error: 'No held turn to release' } };
        session.held.end('release');
        return { json: view(session) };
      },
    },
    {
      method: 'POST',
      path: reportPath,
      handler: async ({ path }) => {
        const session = sessions.get(decodeURIComponent(path.split('/').at(-2) ?? ''));
        if (!session?.routineRunId || session.state !== 'waiting') {
          return { status: 409, json: { error: 'No completed routine turn to report' } };
        }
        const result = await callApp('/api/agent/routines', {
          runId: session.routineRunId,
          sessionId: session.id,
        });
        return { status: result.status, json: result.body };
      },
    },
    {
      method: 'POST',
      path: mentionPath,
      handler: async ({ path }) => {
        const session = sessions.get(decodeURIComponent(path.split('/').at(-2) ?? ''));
        if (!session?.cardMentionId || session.state !== 'waiting') {
          return { status: 409, json: { error: 'No completed mention turn to report' } };
        }
        const result = await callApp('/api/agent/card-mentions', {
          runId: session.cardMentionId,
          sessionId: session.id,
          turnId: `turn-${session.turnCount}`,
        });
        return { status: result.status, json: result.body };
      },
    },
    {
      method: 'POST',
      path: emailPath,
      handler: async ({ path }) => {
        const session = sessions.get(decodeURIComponent(path.split('/').at(-2) ?? ''));
        if (!session?.emailRunId || session.state !== 'waiting') {
          return { status: 409, json: { error: 'No completed email turn to report' } };
        }
        const result = await callApp('/api/agent/email-runs', {
          runId: session.emailRunId,
          sessionId: session.id,
          turnId: `turn-${session.turnCount}`,
        });
        return { status: result.status, json: result.body };
      },
    },
    {
      method: 'POST',
      path: `${AGENTS_PATH}/__scripts`,
      handler: ({ body }) => {
        const { match, turns } = (body ?? {}) as { match?: unknown; turns?: unknown };
        if (typeof match !== 'string' || !match || !Array.isArray(turns)) {
          return { status: 400, json: { error: 'match and turns are required' } };
        }
        scripts.unshift({ match, turns: turns as ScriptTurn[] });
        return { json: { ok: true } };
      },
    },
    {
      path: `${AGENTS_PATH}/__sessions`,
      handler: () => ({ json: [...sessions.values()].map(view) }),
    },
    {
      method: 'POST',
      path: controlPath,
      handler: ({ path, body }) => {
        const session = sessions.get(decodeURIComponent(path.split('/').pop() ?? ''));
        const state = (body as { state?: unknown })?.state;
        if (!session) return { status: 404, json: { error: 'no such session' } };
        if (state !== 'waiting' && state !== 'running' && state !== 'gone') {
          return { status: 400, json: { error: 'state must be waiting, running or gone' } };
        }
        session.state = state;
        return { json: view(session) };
      },
    },
  ];
}
