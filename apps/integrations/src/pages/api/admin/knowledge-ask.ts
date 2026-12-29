// The staff "Ask" box (/admin/ask): a natural-language question goes to
// the knowledge assistant in pyre-agents, which searches the SOP library,
// shift notes, water log, and incident reports on the asker's behalf and
// answers with links back here.
//
//   POST { question, session? }  → opens a knowledge session (or sends a
//                                  follow-up into the caller's own session)
//                                  and returns { sessionId, conversationId,
//                                  token, fresh, carried?, nextIndex? } —
//                                  nextIndex only for a
//                                  conversation reopened from the history
//                                  sidebar (session.resume), which the island
//                                  otherwise has no stream position for.
//                                  A plain send while a turn is running is
//                                  refused (409): the chat queues it and sends
//                                  it once the turn ends (knowledge-queue.ts)
//   POST { question, session, turnPolicy: 'steer' }
//                                → "Send now": the message joins the running
//                                  turn (same turnId) and the reply says
//                                  { steered: true }; with no turn running,
//                                  409 { code: 'not_running' }, and the chat
//                                  sends it as the next turn instead
//   POST { action: 'cancel', session, turnId? }
//                                → Stop: cancels the running turn (the turn
//                                  the caller saw, when it names one). No
//                                  turn running is success too. Work the
//                                  turn started (a schedule draft, an email
//                                  sent) is not undone
//   POST { action: 'stopped', session, turnId, partial }
//                                → saves the answer text streamed before
//                                  Stop onto the cancelled turn's log row
//                                  (eve keeps no unfinished output), so the
//                                  history shows it, labelled Stopped
//   GET  ?sessionId&token&startIndex → proxies the session's event stream
//                                  as a reduced NDJSON feed the island renders
//   GET  ?sessionId&token&resume=1 → the same feed for a conversation the
//                                  island is coming back to: the newest turn
//                                  replayed from its start (finished or not),
//                                  then live — so a question sent before the
//                                  person left the page picks up where it is
//
// A question may carry passages the asker highlighted in the conversation —
// { quotes: string[] } — which ride in a block of their own ahead of it
// (buildQuoteBlock), for context.
//
// A question may come with files — { files: [{ name, mediaType, data | text }] },
// images and PDFs as base64 data URLs, text files as their text. They are
// checked (lib/knowledge/files), named to the assistant ahead of the question,
// and handed over with it for that turn. Images and PDFs are also kept in a
// private bucket (lib/knowledge/file-store) so the conversation can show
// them again; the agent's audit hook records each file's name and path.
//
// A question asked in voice chat with spoken replies on says so — { voice: true }
// — and the assistant is told to answer briefly, as speech (buildVoiceBlock).
//
// A question says which model should answer it — { intelligence: 'low' |
// 'medium' | 'high' }, the composer's Intelligence choice: Haiku, Sonnet or
// Opus (lib/knowledge/intelligence); Sonnet when it says nothing.
//
// A question may say which suggestions it is about — { about: { suggestionIds } },
// from "Chat about this" on a suggestion card. The pending ones the asker
// decides are named to the assistant ahead of the question (scope.ts
// buildAboutBlock); the rest are dropped. Or which artifact — { about:
// { artifactId } }, from Chat on an artifact — named the same way when the
// asker may open it (buildArtifactAboutBlock). Or which newsletter or journey
// — { about: { newsletterId } } or { journeyId } — for somebody who holds its
// page (buildEmailAboutBlock).
//
// A question says what its chat may do — { capabilities: { approval:
// 'settings' | 'ask' | 'auto', toolsOff: ('web' | 'boards' | 'inventory' |
// 'schedule')[] } }, the composer's options menu (lib/pyre-agent/chat-capabilities).
// Both ride in the knowledge scope: the approval mode comes back on each
// propose call, and a group switched off is taken out of the scope, so the
// agent neither offers nor calls its tools. Nothing it sends can widen it.
//
// The session runs as the asker: their SOP role, email, and page grants ride
// in as the knowledge scope (lib/knowledge/scope.ts) and the agent's tools
// filter by them. A signed token binds each session to the session email so
// only its opener can continue or read it. Gated on the Ask page grant — the
// checkbox on /admin/users — so the assistant is opt-in per person.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { APIRoute } from 'astro';
import type { PageAccess } from '@/components/admin/adminTools';
import { agentsEveConfig } from '@/lib/agent/eve-config';
import { assertSameOrigin, requirePage } from '@/lib/auth/admin';
import { type AgentSuggestionRow, getDb } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { JOURNEY_ID_RE } from '@/lib/email/journeys/schema';
import { getJourneyRow } from '@/lib/email/journeys/store';
import { getIssue } from '@/lib/email/newsletter/admin';
import { json } from '@/lib/http/route';
import { createAskSessionToken, verifyAskSessionToken } from '@/lib/knowledge/ask-token';
import { buildCarryOver } from '@/lib/knowledge/carry';
import { conversationOf, conversationTurns, linkSession } from '@/lib/knowledge/conversation';
import { storeChatFiles } from '@/lib/knowledge/file-store';
import { buildFilesBlock, validateFiles, withFileParts } from '@/lib/knowledge/files';
import { INTELLIGENCE_HEADER, parseIntelligence } from '@/lib/knowledge/intelligence';
import {
  type AboutSuggestion,
  buildAboutBlock,
  buildArtifactAboutBlock,
  buildAskMessage,
  buildEmailAboutBlock,
  buildQuoteBlock,
  buildSteerMessage,
  buildVoiceBlock,
  knowledgeHeaders,
  knowledgeScopeFor,
  MAX_QUESTION_LENGTH,
  sanitizeQuestion,
  sanitizeQuotes,
} from '@/lib/knowledge/scope';
import { buildSenderBlock, conversationAccess } from '@/lib/knowledge/sharing';
import {
  type AskStreamEvent,
  catchUpEvent,
  createCatchUpState,
  createStreamReducerState,
  reduceStreamEvent,
  type UpstreamEvent,
} from '@/lib/knowledge/stream';
import { loadArtifact } from '@/lib/pyre-agent/artifacts';
import { narrowScope, parseChatCapabilities } from '@/lib/pyre-agent/chat-capabilities';
import { canReadJourneys } from '@/lib/pyre-agent/reads/journeys';
import { canReadNewsletters } from '@/lib/pyre-agent/reads/newsletters';
import { canDecideSuggestion } from '@/lib/pyre-agent/suggestions';
import type { EveConfig } from '@/lib/schedule/eve-session';
import {
  cancelEveTurn,
  countEveSessionEvents,
  openEveSessionStream,
  readEveSessionTail,
  sendEveFollowUp,
  startEveSession,
} from '@/lib/schedule/eve-session';
import { currentPayload, isUuid, kindLabel, MAX_INVENTORY_PER_RUN } from '@/lib/suggestions/types';

export const prerender = false;

/** The most suggestions one question can be about: a whole inventory batch. */
const MAX_ABOUT = MAX_INVENTORY_PER_RUN;

/**
 * The suggestions a question says it is about ("Chat about this" on a card),
 * kept to the pending ones this person decides; anything else is dropped
 * without a word, so an id that isn't theirs tells the assistant nothing.
 */
async function aboutBlock(
  db: SupabaseClient,
  access: PageAccess,
  email: string,
  raw: unknown
): Promise<string | undefined> {
  const artifact = await aboutArtifact(db, email, raw);
  const newsletter = await aboutNewsletter(db, access, raw);
  const journey = await aboutJourney(access, raw);
  const suggestions = await aboutSuggestions(db, access, raw);
  return [artifact, newsletter, journey, suggestions].filter(Boolean).join('\n') || undefined;
}

/** The newsletter a question says it is about, for somebody who holds the Newsletters page. */
async function aboutNewsletter(
  db: SupabaseClient,
  access: PageAccess,
  raw: unknown
): Promise<string | undefined> {
  const id = (raw as { newsletterId?: unknown } | null | undefined)?.newsletterId;
  if (!isUuid(id) || !canReadNewsletters(access)) return undefined;
  const issue = await getIssue(db, id).catch(() => null);
  if (!issue) return undefined;
  return buildEmailAboutBlock({
    kind: 'newsletter',
    id: issue.id,
    name: issue.content.subject || issue.campaign,
    canChange: issue.status === 'draft',
  });
}

/** The journey a question says it is about, for somebody who holds the Journeys page. */
async function aboutJourney(access: PageAccess, raw: unknown): Promise<string | undefined> {
  const id = (raw as { journeyId?: unknown } | null | undefined)?.journeyId;
  if (typeof id !== 'string' || !JOURNEY_ID_RE.test(id) || !canReadJourneys(access)) {
    return undefined;
  }
  const journey = await getJourneyRow(id).catch(() => null);
  if (!journey) return undefined;
  return buildEmailAboutBlock({
    kind: 'journey',
    id: journey.id,
    name: journey.name,
    canChange: !journey.archived,
  });
}

/** The artifact a question says it is about, when this person may open it. */
async function aboutArtifact(
  db: SupabaseClient,
  email: string,
  raw: unknown
): Promise<string | undefined> {
  const id = (raw as { artifactId?: unknown } | null | undefined)?.artifactId;
  if (!isUuid(id)) return undefined;
  const found = await loadArtifact(db, email, id);
  if (!found) return undefined;
  return buildArtifactAboutBlock({
    id: found.row.id,
    title: found.row.title,
    canChange: found.role === 'owner',
  });
}

async function aboutSuggestions(
  db: SupabaseClient,
  access: PageAccess,
  raw: unknown
): Promise<string | undefined> {
  const ids = (raw as { suggestionIds?: unknown } | null | undefined)?.suggestionIds;
  if (!Array.isArray(ids)) return undefined;
  const wanted = [...new Set(ids.filter(isUuid))].slice(0, MAX_ABOUT);
  if (wanted.length === 0) return undefined;
  const { data } = await db
    .from('agent_suggestions')
    .select('id, kind, status, payload, edited_payload')
    .in('id', wanted)
    .eq('status', 'pending');
  const rows = (data ?? []) as Pick<
    AgentSuggestionRow,
    'id' | 'kind' | 'status' | 'payload' | 'edited_payload'
  >[];
  const about: AboutSuggestion[] = wanted.flatMap((id) => {
    const row = rows.find((r) => r.id === id);
    if (!row || !canDecideSuggestion(access, row.kind, currentPayload(row))) return [];
    return [{ id, kind: kindLabel(row.kind, currentPayload(row)) }];
  });
  return about.length > 0 ? buildAboutBlock(about) : undefined;
}

const PAGE = '/admin/ask';

const AGENT_BUSY_ERROR = 'The assistant is still answering your last question — give it a moment';
const NOT_RUNNING_ERROR = 'The answer had already finished, so this was not sent into it';

/** The most answer text kept for a stopped turn; answers are far shorter. */
const MAX_PARTIAL_LENGTH = 40_000;

/** The caller's own session from a request body, when its token checks out. */
function verifiedSession(raw: unknown, email: string): { id: string; token: string } | null {
  const session = raw as { id?: unknown; token?: unknown } | undefined;
  if (
    session &&
    typeof session.id === 'string' &&
    typeof session.token === 'string' &&
    verifyAskSessionToken(session.token, session.id, email)
  ) {
    return { id: session.id, token: session.token };
  }
  return null;
}

/**
 * Whether the turn a session is answering was sent by `email`: the newest
 * row of its log, whose sender is sent_by, or the conversation's owner when
 * that is empty. True when the log cannot say (no row yet, or a database
 * without the column and the caller is the owner).
 */
async function runningTurnIsFrom(
  db: SupabaseClient,
  sessionId: string,
  ownerEmail: string,
  email: string
): Promise<boolean> {
  const { data, error } = await db
    .from('knowledge_queries')
    .select('sent_by')
    .eq('session_id', sessionId)
    .eq('asked_by', ownerEmail)
    .order('asked_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return email === ownerEmail;
  const sender = (data as { sent_by: string | null } | null)?.sent_by ?? ownerEmail;
  return sender === email;
}

function turnIdOf(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() && raw.length <= 200 ? raw.trim() : null;
}

export const POST: APIRoute = async ({ cookies, request }) => {
  const gate = await requirePage(cookies, PAGE);
  if (gate instanceof Response) return gate;

  const crossOrigin = assertSameOrigin(request);
  if (crossOrigin) return crossOrigin;

  const config = agentsEveConfig();
  if (!config) {
    return json({ error: 'Assistant not configured (AGENTS_BASE_URL / EVE_CHANNEL_SECRET)' }, 503);
  }

  let body: Record<string, unknown> = {};
  try {
    if (request.headers.get('content-type')?.includes('application/json')) {
      body = (await request.json()) as Record<string, unknown>;
    }
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const email = normalizeEmail(gate.user.email);

  if (body.action === 'cancel') {
    const own = verifiedSession(body.session, email);
    if (!own) return json({ error: 'Not your conversation' }, 403);
    // A conversation shared with them, until it no longer is.
    const shared = getDb();
    if (shared && (await conversationAccess(shared, email, own.id)).role === 'none') {
      return json({ error: 'Not your conversation' }, 403);
    }
    const cancelled = await cancelEveTurn(config, own.id, turnIdOf(body.turnId));
    if (!cancelled.ok)
      return json({ error: `Could not stop the answer: ${cancelled.detail}` }, 502);
    return json({ ok: true, status: cancelled.status });
  }

  if (body.action === 'stopped') {
    const own = verifiedSession(body.session, email);
    if (!own) return json({ error: 'Not your conversation' }, 403);
    const turnId = turnIdOf(body.turnId);
    if (!turnId) return json({ error: 'turnId is required' }, 400);
    const partial = typeof body.partial === 'string' ? body.partial.trim() : '';
    if (!partial) return json({ ok: true, recorded: false });
    const db = getDb();
    if (!db) return json({ error: 'Storage unavailable' }, 503);
    // In a shared conversation the row is its owner's, whoever pressed Stop.
    const stoppedIn = await conversationAccess(db, email, own.id);
    if (stoppedIn.role === 'none') return json({ error: 'Not your conversation' }, 403);
    // Only a turn that never finished: a full answer is never overwritten.
    const { data, error } = await db
      .from('knowledge_queries')
      .update({ answer: partial.slice(0, MAX_PARTIAL_LENGTH), status: 'cancelled' })
      .eq('session_id', own.id)
      .eq('turn_id', turnId)
      .eq('asked_by', stoppedIn.ownerEmail)
      .in('status', ['pending', 'cancelled'])
      .select('id');
    if (error) return json({ error: `Could not save the stopped answer: ${error.message}` }, 502);
    return json({ ok: true, recorded: (data ?? []).length > 0 });
  }

  if (typeof body.question !== 'string') return json({ error: 'question is required' }, 400);
  if (body.question.length > MAX_QUESTION_LENGTH * 2) {
    return json({ error: `question must be ${MAX_QUESTION_LENGTH} characters or fewer` }, 400);
  }
  const question = sanitizeQuestion(body.question);
  if (!question) return json({ error: 'question is required' }, 400);
  const steer = body.turnPolicy === 'steer';

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);
  // The chat's own choices (lib/pyre-agent/chat-capabilities): how its
  // proposals are approved, and the tools switched off, which only narrow.
  const caps = parseChatCapabilities(body.capabilities);
  const scope = {
    ...narrowScope(await knowledgeScopeFor(gate), caps.toolsOff),
    approval: caps.approval,
  };
  // Not on a steer: that joins an answer already about something.
  // Nor are the passages they highlighted ({ quotes }, lib/knowledge/scope).
  const quotes = steer ? [] : sanitizeQuotes(body.quotes);
  // Nor are files: a steer is a line of text into an answer under way.
  const checked = steer ? { files: [] } : validateFiles(body.files);
  if ('error' in checked) return json({ error: checked.error }, 400);
  // Images and PDFs are kept, so the conversation can show them again.
  const files = await storeChatFiles(db, checked.files);
  const about =
    [
      steer ? undefined : await aboutBlock(db, gate.access, email, body.about),
      quotes.length > 0 ? buildQuoteBlock(quotes) : undefined,
      files.length > 0 ? buildFilesBlock(files) : undefined,
      // Asked by voice, to be answered aloud: short and spoken (not for a steer,
      // which joins an answer already being written).
      !steer && body.voice === true ? buildVoiceBlock() : undefined,
    ]
      .filter(Boolean)
      .join('\n') || undefined;
  const sessionConfig: EveConfig = {
    ...config,
    headers: {
      ...knowledgeHeaders(scope),
      [INTELLIGENCE_HEADER]: parseIntelligence(body.intelligence),
    },
  };

  // A follow-up into the caller's own conversation, when it is still there.
  // `resume` marks a conversation reopened from the history sidebar: the
  // island holds no stream position for it, so the reply carries the index
  // to stream from (the session's event count before this follow-up).
  const session = body.session as { id?: unknown; token?: unknown; resume?: unknown } | undefined;
  const own = verifiedSession(session, email);
  // A conversation somebody shared with the caller is its owner's: its log is
  // read as the owner's, and the question says who sent it. A token outlives
  // a share, so the share is checked on every send.
  const access = own ? await conversationAccess(db, email, own.id) : null;
  if (access?.role === 'none') return json({ error: 'Not your conversation' }, 403);
  const guest = access?.role === 'collaborator';
  const ownerEmail = access?.ownerEmail ?? email;
  const lead = guest ? [buildSenderBlock(email), about].filter(Boolean).join('\n') : about;

  // "Send now": into the running turn, or not at all — the chat then sends it
  // as the next turn, so nothing is lost and nothing jumps the queue twice.
  if (steer) {
    const tail = own ? await readEveSessionTail(sessionConfig, own.id) : null;
    if (!own || tail?.state !== 'running') {
      return json({ error: NOT_RUNNING_ERROR, code: 'not_running' }, 409);
    }
    // In a shared conversation a turn is answered with its sender's access,
    // so only that person's messages join it; anyone else's waits its turn.
    if (!(await runningTurnIsFrom(db, own.id, ownerEmail, email))) {
      return json({ error: NOT_RUNNING_ERROR, code: 'not_running' }, 409);
    }
    const sent = await sendEveFollowUp(sessionConfig, own.id, buildSteerMessage(question), {
      turnPolicy: 'steer',
    });
    if (sent.ok) {
      return json(
        {
          ok: true,
          sessionId: own.id,
          conversationId: await conversationOf(db, ownerEmail, own.id),
          token: own.token,
          fresh: false,
          steered: true,
        },
        202
      );
    }
    if (sent.reason === 'error') {
      return json({ error: `Assistant follow-up failed: ${sent.detail}` }, 502);
    }
    return json({ error: NOT_RUNNING_ERROR, code: 'not_running' }, 409);
  }

  if (own && session) {
    const tail = await readEveSessionTail(sessionConfig, own.id);
    if (tail.state === 'running') return json({ error: AGENT_BUSY_ERROR, code: 'busy' }, 409);
    if (tail.state === 'waiting') {
      const nextIndex =
        session.resume === true ? await countEveSessionEvents(sessionConfig, own.id) : undefined;
      // A resume whose log could not be measured is treated as gone: a
      // fresh session beats streaming the new answer from a guessed index.
      if (nextIndex !== null) {
        const sent = await sendEveFollowUp(
          sessionConfig,
          own.id,
          withFileParts(buildAskMessage(question, true, undefined, lead), files)
        );
        if (sent.ok) {
          return json(
            {
              ok: true,
              sessionId: own.id,
              conversationId: await conversationOf(db, ownerEmail, own.id),
              token: own.token,
              fresh: false,
              ...(nextIndex !== undefined ? { nextIndex } : {}),
            },
            202
          );
        }
        if (sent.reason === 'running') return json({ error: AGENT_BUSY_ERROR, code: 'busy' }, 409);
        if (sent.reason === 'error') {
          return json({ error: `Assistant follow-up failed: ${sent.detail}` }, 502);
        }
        // 'gone': the session ended between the tail read and the send.
      }
    }
    // 'gone' — fall through to a fresh session that carries the conversation.
  }

  // Only its owner can carry a conversation into a new session: the log
  // files a session under whoever opens it, and this one is not the caller's.
  if (guest) {
    return json(
      {
        error:
          "This shared conversation's session has ended. Its owner can carry it on by sending the next message.",
        code: 'ended',
      },
      409
    );
  }

  // The session behind this conversation has ended: a new one is handed the
  // conversation so far and linked to it, so the person carries on in the
  // same conversation. Every read is scoped to the caller's own questions,
  // so a session id that is not theirs carries nothing.
  const priorId = session && typeof session.id === 'string' ? session.id.trim() : '';
  let carry: { conversationId: string; block: string; count: number } | null = null;
  if (priorId) {
    try {
      const conversationId = await conversationOf(db, email, priorId);
      const built = buildCarryOver(await conversationTurns(db, email, conversationId));
      if (built) carry = { conversationId, block: built.block, count: built.count };
    } catch (error) {
      console.warn('[knowledge-ask] could not read the conversation to carry:', error);
    }
  }

  let sessionId: string | null;
  try {
    sessionId = await startEveSession(
      sessionConfig,
      withFileParts(buildAskMessage(question, false, carry?.block, about), files)
    );
  } catch (error) {
    return json(
      {
        error: `Assistant session failed: ${error instanceof Error ? error.message : String(error)}`,
      },
      502
    );
  }
  if (!sessionId) return json({ error: 'Assistant session failed: no session id returned' }, 502);

  const token = createAskSessionToken(sessionId, email);
  if (!token) return json({ error: 'Assistant not configured (EVE_CHANNEL_SECRET)' }, 503);

  if (carry) {
    await linkSession(db, {
      sessionId,
      conversationId: carry.conversationId,
      email,
      carriedTurns: carry.count,
    });
  }

  return json(
    {
      ok: true,
      sessionId,
      conversationId: carry?.conversationId ?? sessionId,
      token,
      fresh: true,
      ...(carry ? { carried: carry.count } : {}),
    },
    202
  );
};

/** Leave the function budget (60s) headroom; the island resumes from nextIndex. */
const STREAM_BUDGET_MS = 50_000;

export const GET: APIRoute = async ({ cookies, request }) => {
  const gate = await requirePage(cookies, PAGE);
  if (gate instanceof Response) return gate;

  const config = agentsEveConfig();
  if (!config) {
    return json({ error: 'Assistant not configured (AGENTS_BASE_URL / EVE_CHANNEL_SECRET)' }, 503);
  }

  const url = new URL(request.url);
  const sessionId = url.searchParams.get('sessionId') ?? '';
  const token = url.searchParams.get('token') ?? '';
  const resume = url.searchParams.get('resume') === '1';
  const startIndex = resume ? 0 : Number.parseInt(url.searchParams.get('startIndex') ?? '0', 10);
  if (!sessionId || !token || !Number.isFinite(startIndex) || startIndex < 0) {
    return json({ error: 'sessionId, token, and startIndex are required' }, 400);
  }
  const viewer = normalizeEmail(gate.user.email);
  if (!verifyAskSessionToken(token, sessionId, viewer)) {
    return json({ error: 'Not your conversation' }, 403);
  }
  // A token outlives a share, so a shared conversation is checked each time.
  const shares = getDb();
  if (shares && (await conversationAccess(shares, viewer, sessionId)).role === 'none') {
    return json({ error: 'Not your conversation' }, 403);
  }

  // Resuming replays from the first event and holds everything back until the
  // replay reaches the log's length when the read began (stream.ts).
  let catchUpTo = 0;
  if (resume) {
    const count = await countEveSessionEvents(config, sessionId);
    if (count === null) {
      return json(
        { error: 'That conversation is no longer available — ask again to start a new one' },
        404
      );
    }
    catchUpTo = count;
  }

  const abort = new AbortController();
  const upstream = await openEveSessionStream(config, sessionId, startIndex, abort.signal);
  if (!upstream?.body) {
    return json(
      { error: 'That conversation is no longer available — ask again to start a new one' },
      404
    );
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const reader = upstream.body.getReader();
  const deadline = Date.now() + STREAM_BUDGET_MS;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let index = startIndex;
      let buffer = '';
      const reducerState = createStreamReducerState();
      const catchUp = createCatchUpState(catchUpTo);
      let closed = false;
      const emit = (event: AskStreamEvent) => {
        if (!closed) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };
      const finish = () => {
        if (closed) return;
        closed = true;
        abort.abort();
        controller.close();
      };

      const timer = setTimeout(() => abort.abort(), Math.max(0, deadline - Date.now()));
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (value) buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            let event: UpstreamEvent;
            try {
              event = JSON.parse(trimmed) as UpstreamEvent;
            } catch {
              continue;
            }
            index += 1;
            const reduced = reduceStreamEvent(event, index, reducerState);
            for (const out of catchUpEvent(catchUp, event, index, reduced)) {
              emit(out);
              if (out.type === 'done') {
                clearTimeout(timer);
                finish();
                return;
              }
            }
          }
          if (done) break;
        }
        // Upstream closed without a turn boundary: the island resumes from here.
        emit({ type: 'done', status: 'gone', nextIndex: index });
      } catch {
        emit({ type: 'done', status: 'timeout', nextIndex: index });
      } finally {
        clearTimeout(timer);
        finish();
      }
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
};
