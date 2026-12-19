// The Pyre Agent island: a chat with the team's assistant. Messages fill the
// page above a composer pinned to the bottom, and a sidebar (a drawer on
// phones) lists the staff member's earlier conversations so any of them can
// be reopened and, when the assistant still has it, continued.
//
// The conversation outlives the page. The agent runs server-side, so leaving
// mid-answer loses nothing; the island remembers which conversation is open
// (?c= in the URL, and localStorage for coming back through the nav) and, on
// the way back in, reopens it from the history and — when its last question
// is still being answered — reattaches to the live answer, replayed from the
// start of that turn (the ask route's resume mode).
//
// For people with boards the agent also reads the goals and boards and
// proposes changes to them. Each proposal is drawn under the answer that
// made it (AgentActions) with Apply and Dismiss; nothing changes on a board
// until the person applies it (/api/admin/agent-actions).
//
// Each question opens (or continues) a pyre-agents knowledge session through
// /api/admin/knowledge-ask, then streams the answer as it is written. The
// assistant's interim narration ("let me search…") and every tool call,
// with its input and result, collect into the turn's trail (AskTrail),
// which stays beside the answer so any step can be opened afterwards; the
// final block is the answer. Answers render through SopMarkdown so
// in-library links open the peek modal instead of navigating away
// mid-question; absolute dashboard links are made relative first so they
// qualify.
//
// While an answer is being written the person is not stuck waiting. Stop
// cancels the turn (the ask route's cancel); what was already written stays,
// labelled Stopped, and is saved to the log so it is still there after a
// reload. Anything the turn already did (an email sent, a draft started, a
// suggestion filed) is not undone. Messages typed meanwhile queue above the
// composer (lib/pyre-agent/queue, stored per conversation so they survive
// leaving the page) and go one at a time, each as its own turn, once the
// answer ends; the queue pauses after Stop or a failure. "Send now" on a
// queued message steers it into the answer being written instead (eve's
// turnPolicy "steer"), and it shows inside that turn.
//
// History comes from the assistant's own audit log, read back for the
// caller by /api/admin/knowledge-history. Reopening a conversation loads its
// questions, answers and trails and a token to continue it; the next
// question then either lands in the same session or, when the assistant has
// let it go, starts a fresh one and says so.

import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { readError } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import type {
  ConversationSummary,
  ConversationTurn,
  RoutineRunOrigin,
} from '@/lib/knowledge/history';
import { MAX_QUESTION_LENGTH } from '@/lib/knowledge/question';
import type { AskStreamEvent } from '@/lib/knowledge/stream';
import {
  type TrailStep,
  trailWithCalls,
  trailWithResult,
  trailWithThought,
} from '@/lib/knowledge/trail';
import {
  CONVERSATION_PARAM,
  readStored,
  type StoredConversation,
  writeStored,
} from '@/lib/pyre-agent/conversation';
import {
  announceSuggestionsChanged,
  type ChatSeed,
  onChatOpen,
  peekSeed,
  takeSeed,
} from '@/lib/pyre-agent/open-chat';
import {
  isLocalId,
  pausesQueue,
  type QueuedMessage,
  type TurnOutcome,
} from '@/lib/pyre-agent/queue';
import {
  type ActionView,
  isProposeTool,
  isSuggestTool,
  PYRE_AGENT_HREF,
  proposalIdOf,
  suggestionIdOf,
  suggestionIdsIn,
} from '@/lib/pyre-agent/types';
import type { SuggestionResultLink, SuggestionView } from '@/lib/suggestions/types';
import { AgentActions } from './AgentActions';
import { AgentSuggestions, type ConversationSuggestions, NO_SUGGESTIONS } from './AgentSuggestions';
import { AskHistory } from './AskHistory';
import { AskTrail, liveActivityLabel } from './AskTrail';
import { ScheduleDraftWatch } from './ScheduleDraftWatch';
import { SopMarkdown } from './SopMarkdown';
import { SopPeekModal } from './SopPeekModal';

interface Turn {
  id: string;
  question: string;
  answer: string;
  /** Streaming text for the block currently being written (may be narration). */
  live: string;
  /** Narration and tool calls so far, in order. */
  trail: TrailStep[];
  /** Whether the trail's steps are shown; live turns open, reopened ones closed. */
  trailOpen: boolean;
  /** 'empty' is a logged question the assistant never answered (cancelled, or lost). */
  status: 'pending' | 'streaming' | 'done' | 'error' | 'empty';
  error?: string;
  /** eve's id for the turn, once its stream names it; what Stop cancels. */
  turnId?: string;
  /** Stopped before it finished: whatever was written stays, labelled Stopped. */
  stopped?: boolean;
  /** Messages sent into this turn while it was being answered ("Send now"). */
  steers?: string[];
  /** Set when the session had ended and the conversation could not be carried over. */
  fresh?: boolean;
  /**
   * Set on the first question a new session took after the conversation's
   * earlier session ended: it was handed everything above and carried on.
   */
  continued?: boolean;
  /** The suggestion this question was sent about ("Chat about this"), as one line. */
  about?: string;
}

interface AskSession {
  id: string;
  token: string;
  /** Where the next stream read starts; null for a reopened conversation until the ask route says. */
  nextIndex: number | null;
}

interface HistoryPayload {
  conversations: ConversationSummary[];
}

interface ConversationPayload {
  /** The live session: the newest one the conversation runs in. */
  sessionId: string;
  /** The conversation (its first session) — what the sidebar and ?c= name. */
  conversationId?: string;
  token: string | null;
  turns: ConversationTurn[];
  /** Set when a saved routine opened this conversation. */
  routine: RoutineRunOrigin | null;
}

/** "Mon, Oct 20, 8:00 AM" on the studio's clock. */
function formatRanAt(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * The top of a conversation a routine opened: which routine, when it ran and
 * whether on its schedule or by hand, and a way to the routine itself — so
 * an answer nobody typed a question for says where it came from.
 */
export function RoutineBanner({ routine }: { routine: RoutineRunOrigin }) {
  const how =
    routine.trigger === 'scheduled'
      ? `Ran on its schedule ${formatRanAt(routine.ranAt)}`
      : `Run by hand ${formatRanAt(routine.ranAt)}`;
  return (
    <div className="mx-auto mb-5 max-w-3xl rounded-lg border border-dashed border-[var(--pyre-gold)]/40 bg-[var(--pyre-gold)]/5 px-4 py-3">
      <p className="font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]">
        Routine
      </p>
      <p className="mt-0.5 text-sm text-[var(--pyre-creme)]">{routine.title}</p>
      <p className="mt-1 text-xs text-white/55">
        {how}
        {routine.schedule
          ? ` · ${routine.schedule}${routine.enabled ? '' : ' (paused)'}`
          : ' · this routine has since been deleted'}
        . Nobody typed this request; Pyre Agent ran it for you. Follow-ups here are yours.
      </p>
      {routine.routineId && (
        <a
          href="/admin/ask/routines"
          className="mt-2 inline-block font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)] hover:underline"
        >
          Manage routine →
        </a>
      )}
    </div>
  );
}

const HISTORY_URL = '/api/admin/knowledge-history';
const ACTIONS_URL = '/api/admin/agent-actions';
const ASK_URL = '/api/admin/knowledge-ask';
const QUEUE_URL = '/api/admin/knowledge-queue';

/** Stop's tooltip: it ends the reply, not what the reply already set going. */
export const STOP_TOOLTIP =
  'Stops the reply. Anything already done (emails sent, drafts started, suggestions filed) stays.';

/** Why the queue is waiting instead of sending. */
type QueuePause = 'stopped' | 'failed' | null;

/** Put the open conversation in the URL (or take it out) without a navigation. */
function writeConversationParam(sessionId: string | null): void {
  const url = new URL(window.location.href);
  if (sessionId) url.searchParams.set(CONVERSATION_PARAM, sessionId);
  else url.searchParams.delete(CONVERSATION_PARAM);
  if (url.href !== window.location.href) {
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }
}

/** Whether the log's copy of a question is the one this browser sent (the log tidies it). */
function sameQuestion(logged: string, sent: string): boolean {
  const tidy = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 500);
  return tidy(logged) === tidy(sent);
}

/** The proposal ids a turn's trail made, in order. Exported for tests. */
export function proposalIdsOf(trail: TrailStep[]): string[] {
  const ids: string[] = [];
  for (const step of trail) {
    if (step.kind !== 'tool' || !isProposeTool(step.tool) || step.status !== 'completed') continue;
    const id = proposalIdOf(step.output);
    if (id) ids.push(id);
  }
  return ids;
}

/** The suggestion ids a turn's trail filed, in order. Exported for tests. */
export function suggestionIdsOf(trail: TrailStep[]): string[] {
  const ids: string[] = [];
  for (const step of trail) {
    if (step.kind !== 'tool' || !isSuggestTool(step.tool) || step.status !== 'completed') continue;
    ids.push(...suggestionIdsIn(step.output));
  }
  return ids;
}

/** The tools that start a schedule draft run; the chat watches the week for it. */
const DRAFT_TOOLS = new Set(['draft_schedule', 'revise_schedule_draft']);

/** The weeks a turn's trail started a draft or revision for, in order. Exported for tests. */
export function draftWeeksOf(trail: TrailStep[]): string[] {
  const weeks: string[] = [];
  for (const step of trail) {
    if (step.kind !== 'tool' || !DRAFT_TOOLS.has(step.tool) || step.status !== 'completed')
      continue;
    const week = step.input.weekStart;
    if (typeof week !== 'string' || !step.output?.includes('"started"')) continue;
    if (!weeks.includes(week)) weeks.push(week);
  }
  return weeks;
}

/**
 * Each week's draft card goes under the latest turn that started or revised
 * it, so the conversation shows one live card per week. Exported for tests.
 */
export function draftWeeksByTurn(turns: Pick<Turn, 'id' | 'trail'>[]): Map<string, string[]> {
  const latest = new Map<string, string>();
  for (const turn of turns) {
    for (const week of draftWeeksOf(turn.trail)) latest.set(week, turn.id);
  }
  const byTurn = new Map<string, string[]>();
  for (const [week, turnId] of latest) byTurn.set(turnId, [...(byTurn.get(turnId) ?? []), week]);
  return byTurn;
}

/**
 * Each item under the turn whose trail made it; any the trails do not
 * account for (a trail cut short) go under the last finished answer.
 * Exported for tests.
 */
export function placeByTurn<T extends { id: string }>(
  turns: Pick<Turn, 'id' | 'trail' | 'status'>[],
  items: T[],
  idsOf: (trail: TrailStep[]) => string[]
): Map<string, T[]> {
  const byTurn = new Map<string, T[]>();
  const placed = new Set<string>();
  for (const turn of turns) {
    const ids = idsOf(turn.trail);
    const mine = items.filter((item) => ids.includes(item.id));
    for (const item of mine) placed.add(item.id);
    byTurn.set(turn.id, mine);
  }
  const last = turns[turns.length - 1];
  if (last && last.status !== 'pending' && last.status !== 'streaming') {
    const unplaced = items.filter((item) => !placed.has(item.id));
    if (unplaced.length > 0) byTurn.set(last.id, [...(byTurn.get(last.id) ?? []), ...unplaced]);
  }
  return byTurn;
}

const EXAMPLES = [
  'What are the benefits of cold plunging?',
  'How do I break down the fire and water side at close?',
  'When was the left tub last shocked?',
  'When is my next shift, and who am I on with?',
];

/** Offered to people who can see goals and boards. */
const BOARD_EXAMPLES = [
  'Give me a status update on our goals',
  'What is overdue, and what is on my plate this week?',
  'Help me break our next goal into tasks',
  'Propose a board for tracking wholesale leads',
];

/** Past this many lines the composer scrolls instead of growing. */
const COMPOSER_MAX_HEIGHT_PX = 160;

/** Within this many pixels of the bottom counts as "reading the latest". */
const STICK_THRESHOLD_PX = 80;

const queueButtonClass =
  'rounded border border-white/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide text-white/55 transition-colors hover:border-white/30 hover:text-white disabled:opacity-40';

const smallButtonClass =
  'rounded border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-mono uppercase tracking-wide text-white/70 hover:border-white/30 hover:text-white transition-colors disabled:opacity-40';

/** Dashboard links come back absolute; the peek modal only recognises /admin/sops/… paths. */
export function relativizeDashboardLinks(markdown: string): string {
  return markdown.replace(/https?:\/\/[^\s/()]+\/admin\//g, '/admin/');
}

/** A logged question and answer as a chat turn. Exported for tests. */
export function turnFromHistory(turn: ConversationTurn): Turn {
  const answer = turn.answer ?? '';
  return {
    id: turn.id,
    question: turn.question || '(question not recorded)',
    answer,
    live: '',
    trail: turn.trail,
    trailOpen: false,
    status: answer ? 'done' : turn.status === 'failed' ? 'error' : 'empty',
    ...(turn.status === 'cancelled' ? { stopped: true } : {}),
    ...(turn.steers && turn.steers.length > 0 ? { steers: turn.steers } : {}),
    ...(turn.continuesConversation ? { continued: true } : {}),
    error:
      !answer && turn.status === 'failed'
        ? (turn.error ?? 'The assistant hit an error')
        : undefined,
  };
}

interface Props {
  /** Admins get the link to the review log of everyone's questions. */
  isAdmin?: boolean;
  /** Whether this person can see goals and boards (their examples and copy). */
  hasBoards?: boolean;
  /**
   * 'page' is the /admin/ask page: a history sidebar from md up, and the open
   * conversation in the URL (?c=, and ?q= to ask). 'dock' is the chat window
   * every admin page carries (PyreAgentDock): no sidebar (history is a drawer
   * inside the window at every width), a tighter layout, and the URL left
   * alone — the page under it is someone else's. Both share the open
   * conversation through localStorage.
   */
  variant?: 'page' | 'dock';
  /** Told whenever an answer starts or stops being written. */
  onBusyChange?: (busy: boolean) => void;
}

export function SopAsk({
  isAdmin = false,
  hasBoards = false,
  variant = 'page',
  onBusyChange,
}: Props) {
  const docked = variant === 'dock';
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  /** The conversation on screen (its first session's id), as the sidebar and ?c= name it. */
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  // The same, for callbacks that must not wait for a render. The live session
  // (session.current) differs from it once a conversation outlived its
  // first session and carried on in a new one.
  const conversationRef = useRef<string | null>(null);
  const [openingSessionId, setOpeningSessionId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [peekSlug, setPeekSlug] = useState<string | null>(null);
  const [actions, setActions] = useState<ActionView[]>([]);
  const [suggestions, setSuggestions] = useState<ConversationSuggestions>(NO_SUGGESTIONS);
  const [workingActionId, setWorkingActionId] = useState<string | null>(null);
  /** The routine that opened the conversation on screen, if one did. */
  const [routine, setRoutine] = useState<RoutineRunOrigin | null>(null);
  const [routineRequestOpen, setRoutineRequestOpen] = useState(false);
  /** The suggestion the next message is about ("Chat about this" on its card). */
  const [about, setAbout] = useState<ChatSeed | null>(null);
  const aboutRef = useRef<ChatSeed | null>(null);
  aboutRef.current = about;
  /** This conversation was sent a suggestion, so a turn in it may have revised one. */
  const mayRevise = useRef(false);
  const session = useRef<AskSession | null>(null);
  /** The turn being streamed: its chat id, its session, and eve's turnId once known. */
  const running = useRef<{ localId: string; session: AskSession; turnId: string | null } | null>(
    null
  );
  /** Whether there is a streaming turn Stop can reach (it needs the session). */
  const [stoppable, setStoppable] = useState(false);
  const [stopping, setStopping] = useState(false);
  /** Messages waiting to be sent, oldest first (lib/pyre-agent/queue). */
  const [queue, setQueue] = useState<QueuedMessage[]>([]);
  const queueRef = useRef<QueuedMessage[]>([]);
  queueRef.current = queue;
  const [queuePaused, setQueuePaused] = useState<QueuePause>(null);
  /** The queued message being edited, and its draft. */
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const nextId = useRef(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // Follow the newest text only while the reader is already at the bottom.
  const stickToBottom = useRef(true);

  const history = useCachedJson<HistoryPayload>(HISTORY_URL);
  const conversations = history.data?.conversations ?? [];

  const patchTurn = useCallback(
    (id: string, patch: Partial<Turn> | ((t: Turn) => Partial<Turn>)) => {
      setTurns((prev) =>
        prev.map((t) =>
          t.id === id ? { ...t, ...(typeof patch === 'function' ? patch(t) : patch) } : t
        )
      );
    },
    []
  );

  // The open conversation's proposals; a stale reply for a conversation the
  // person has since left is dropped.
  const actionsFor = useRef<string | null>(null);
  const refreshActions = useCallback(async (sessionId: string) => {
    actionsFor.current = sessionId;
    try {
      const res = await fetch(`${ACTIONS_URL}?sessionId=${encodeURIComponent(sessionId)}`);
      if (!res.ok) return;
      const body = (await res.json()) as {
        actions: ActionView[];
        suggestions?: ConversationSuggestions;
      };
      if (actionsFor.current === sessionId) {
        setActions(body.actions);
        setSuggestions(body.suggestions ?? NO_SUGGESTIONS);
      }
    } catch {
      // The cards catch up on the next refresh.
    }
  }, []);

  const decideAction = useCallback(async (id: string, action: 'apply' | 'dismiss') => {
    setWorkingActionId(id);
    try {
      const res = await fetch(ACTIONS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      });
      const body = (await res.json().catch(() => ({}))) as { action?: ActionView; error?: string };
      const updated = body.action;
      if (updated) {
        setActions((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      } else {
        setActions((prev) =>
          prev.map((a) => (a.id === id ? { ...a, error: body.error ?? 'Something went wrong' } : a))
        );
      }
    } catch (error) {
      setActions((prev) =>
        prev.map((a) =>
          a.id === id
            ? { ...a, error: error instanceof Error ? error.message : 'Something went wrong' }
            : a
        )
      );
    } finally {
      setWorkingActionId(null);
    }
  }, []);

  // A suggestion card saved, decided, or refreshed after a conflict.
  const updateSuggestion = useCallback((next: SuggestionView, result?: SuggestionResultLink) => {
    setSuggestions((prev) => ({
      ...prev,
      items: prev.items.map((s) => (s.id === next.id ? next : s)),
      results: result ? { ...prev.results, [next.id]: result } : prev.results,
    }));
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll whenever the transcript changes
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [turns]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD_PX;
  };

  const resizeComposer = useCallback(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT_PX)}px`;
  }, []);

  // Hand focus back once an answer lands, so a follow-up is one keystroke
  // away — but not on first paint, which would pop the keyboard on a phone.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) composerRef.current?.focus({ preventScroll: true });
    wasBusy.current = busy;
  }, [busy]);

  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  useEffect(() => {
    onBusyChangeRef.current?.(busy);
  }, [busy]);

  // The dock sits over other pages, so it never touches their URL.
  const syncParam = useCallback(
    (sessionId: string | null) => {
      if (!docked) writeConversationParam(sessionId);
    },
    [docked]
  );

  /** Save a stopped turn's text to the log, so a reload still shows it (best-effort). */
  const recordStopped = useCallback(
    async (current: AskSession, turnId: string | undefined, partial: string) => {
      if (!turnId || !partial.trim()) return;
      try {
        await fetch(ASK_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'stopped',
            session: { id: current.id, token: current.token },
            turnId,
            partial,
          }),
        });
      } catch {
        // The chat still shows it; only a reload would lose the text.
      }
    },
    []
  );

  /**
   * Stream one turn's answer into `turnId`, and say how it ended: answered,
   * stopped (Stop), or failed — which decides whether the queue carries on.
   */
  const streamAnswer = useCallback(
    async (
      turnId: string,
      current: AskSession,
      options: { resume?: boolean } = {}
    ): Promise<TurnOutcome> => {
      running.current = { localId: turnId, session: current, turnId: null };
      setStoppable(true);
      // The answer as written so far, for saving it if the turn is stopped.
      let answerText = '';
      let liveText = '';
      try {
        // The function budget may cut a long answer short; resume from where
        // the proxy said it stopped, a few times at most. Reattaching to a
        // conversation (options.resume) has no position yet: the first read
        // replays its newest turn from the start, and says where it got to.
        for (let attempt = 0; attempt < 4; attempt++) {
          const reattach = options.resume === true && attempt === 0;
          const params = new URLSearchParams({
            sessionId: current.id,
            token: current.token,
            ...(reattach ? { resume: '1' } : { startIndex: String(current.nextIndex ?? 0) }),
          });
          const res = await fetch(`${ASK_URL}?${params}`, {
            headers: { Accept: 'application/x-ndjson' },
          });
          if (!res.ok || !res.body) throw new Error(await readError(res));

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let outcome: Extract<AskStreamEvent, { type: 'done' }> | null = null;

          while (!outcome) {
            const { value, done } = await reader.read();
            if (value) buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              if (!line.trim()) continue;
              let event: AskStreamEvent;
              try {
                event = JSON.parse(line) as AskStreamEvent;
              } catch {
                continue;
              }
              switch (event.type) {
                case 'turn':
                  if (running.current?.localId === turnId) running.current.turnId = event.turnId;
                  patchTurn(turnId, { turnId: event.turnId });
                  break;
                case 'delta':
                  liveText = event.text;
                  patchTurn(turnId, { live: event.text, status: 'streaming' });
                  break;
                case 'message':
                  liveText = '';
                  // Narration before a tool call joins the trail; the final block is the answer.
                  if (event.finishReason === 'stop' || event.finishReason === 'length') {
                    answerText = event.text;
                    patchTurn(turnId, { answer: event.text, live: '' });
                  } else {
                    patchTurn(turnId, (t) => ({
                      live: '',
                      trail: trailWithThought(t.trail, event.text),
                    }));
                  }
                  break;
                case 'thought':
                  patchTurn(turnId, (t) => ({ trail: trailWithThought(t.trail, event.text) }));
                  break;
                case 'activity':
                  liveText = '';
                  patchTurn(turnId, (t) => ({
                    live: '',
                    trail: trailWithCalls(t.trail, event.calls),
                  }));
                  break;
                case 'result':
                  patchTurn(turnId, (t) => ({ trail: trailWithResult(t.trail, event) }));
                  // A proposal or suggestion just landed: draw its card now, not after the answer.
                  if (proposalIdOf(event.output) || suggestionIdOf(event.output)) {
                    void refreshActions(conversationRef.current ?? current.id);
                  }
                  break;
                case 'done':
                  outcome = event;
                  break;
              }
              if (outcome) break;
            }
            if (done && !outcome)
              outcome = { type: 'done', status: 'timeout', nextIndex: current.nextIndex ?? 0 };
          }

          current.nextIndex = outcome.nextIndex;
          if (outcome.status === 'waiting') {
            patchTurn(turnId, (t) => ({
              status: 'done',
              answer: t.answer || t.live,
              live: '',
            }));
            return 'answered';
          }
          if (outcome.status === 'cancelled') {
            // Stopped: what was written stays, and goes into the log with the turn.
            const partial = answerText || liveText;
            patchTurn(turnId, (t) => ({
              status: t.answer || t.live ? 'done' : 'empty',
              answer: t.answer || t.live,
              live: '',
              stopped: true,
            }));
            void recordStopped(
              current,
              outcome.turnId ?? running.current?.turnId ?? undefined,
              partial
            );
            return 'stopped';
          }
          if (outcome.status === 'failed') {
            patchTurn(turnId, {
              status: 'error',
              error: outcome.error ?? 'The assistant hit an error',
            });
            return 'failed';
          }
          if (outcome.status === 'gone') {
            session.current = null;
            patchTurn(turnId, (t) => ({
              status: t.answer ? 'done' : 'error',
              error: t.answer ? undefined : 'The conversation ended before an answer arrived',
            }));
            return answerText ? 'answered' : 'failed';
          }
          // 'timeout': loop and resume.
        }
        patchTurn(turnId, {
          status: 'error',
          error: 'The answer took too long — try asking again',
        });
        return 'failed';
      } finally {
        if (running.current?.localId === turnId) running.current = null;
        setStoppable(false);
      }
    },
    [patchTurn, refreshActions, recordStopped]
  );

  // -- The queue ------------------------------------------------------------
  // Local state is what the chat shows; the server copy (per conversation) is
  // what survives leaving the page and what other tabs see. A message queued
  // before its conversation exists (the first answer's request still in
  // flight) is stored once it does.

  /** Local ids whose store request is in flight, so none is stored twice. */
  const storing = useRef(new Set<string>());

  /** Store a local message in the conversation's queue and adopt its server id. */
  const storeQueued = useCallback(
    async (message: QueuedMessage, conversationId: string, front = false) => {
      if (!isLocalId(message.id) || storing.current.has(message.id)) return;
      storing.current.add(message.id);
      try {
        const res = await fetch(QUEUE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversationId, text: message.text, ...(front ? { front } : {}) }),
        });
        if (!res.ok) throw new Error(await readError(res));
        const { item } = (await res.json()) as { item: QueuedMessage };
        // Taken off the queue (sent, removed, or edited) meanwhile: follow it.
        const local = queueRef.current.find((m) => m.id === message.id);
        if (!local) {
          void fetch(`${QUEUE_URL}?id=${encodeURIComponent(item.id)}`, { method: 'DELETE' });
          return;
        }
        if (local.text !== item.text) {
          void fetch(QUEUE_URL, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: item.id, text: local.text }),
          });
        }
        setQueue((prev) => prev.map((m) => (m.id === message.id ? { ...m, id: item.id } : m)));
      } catch (error) {
        setNotice(
          `A queued message was not saved (${error instanceof Error ? error.message : 'unknown error'}). It still sends from this tab.`
        );
      } finally {
        storing.current.delete(message.id);
        // The queue may have been waiting on this one before sending on.
        setQueue((prev) => [...prev]);
      }
    },
    []
  );

  /** The conversation's stored queue, replacing what is shown. */
  const loadQueue = useCallback(async (conversationId: string) => {
    try {
      const res = await fetch(`${QUEUE_URL}?conversationId=${encodeURIComponent(conversationId)}`);
      if (!res.ok) return;
      const { items } = (await res.json()) as { items: QueuedMessage[] };
      if (conversationRef.current !== conversationId) return;
      // Keep anything typed here that is not stored yet.
      setQueue((prev) => [...items, ...prev.filter((m) => isLocalId(m.id))]);
    } catch {
      // The queue shows what this tab has; the next load catches up.
    }
  }, []);

  /**
   * Take a message off the queue to send it. A stored one is deleted first,
   * and only the request that deletes it sends it, so two tabs never send the
   * same message; when another tab got there first, the queue is reloaded.
   */
  const claimQueued = useCallback(
    async (message: QueuedMessage): Promise<boolean> => {
      setQueue((prev) => prev.filter((m) => m.id !== message.id));
      if (isLocalId(message.id)) return true;
      try {
        const res = await fetch(`${QUEUE_URL}?id=${encodeURIComponent(message.id)}`, {
          method: 'DELETE',
        });
        if (!res.ok) throw new Error(await readError(res));
        const { deleted } = (await res.json()) as { deleted: boolean };
        if (!deleted && conversationRef.current) void loadQueue(conversationRef.current);
        return deleted;
      } catch (error) {
        // Could not claim it: put it back rather than risk sending it twice,
        // and pause, so the queue does not retry in a loop.
        setQueue((prev) => [message, ...prev]);
        setQueuePaused('failed');
        setNotice(
          `Could not send a queued message: ${error instanceof Error ? error.message : 'unknown error'}`
        );
        return false;
      }
    },
    [loadQueue]
  );

  const ask = useCallback(
    async (raw: string): Promise<TurnOutcome | null> => {
      const text = raw.trim();
      if (!text || busy || openingSessionId) return null;
      setBusy(true);
      setNotice(null);
      setQuestion('');
      requestAnimationFrame(resizeComposer);
      stickToBottom.current = true;

      // The suggestion goes with this message only; the conversation keeps it from there.
      const sentAbout = aboutRef.current;
      if (sentAbout) {
        setAbout(null);
        mayRevise.current = true;
      }

      const id = `local-${nextId.current++}`;
      setTurns((prev) => [
        ...prev,
        {
          id,
          question: text,
          ...(sentAbout ? { about: sentAbout.label } : {}),
          answer: '',
          live: '',
          trail: [],
          trailOpen: true,
          status: 'pending',
        },
      ]);

      try {
        const prior = session.current;
        const res = await fetch('/api/admin/knowledge-ask', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question: text,
            ...(sentAbout ? { about: { suggestionIds: sentAbout.suggestionIds } } : {}),
            ...(prior
              ? {
                  session: {
                    id: prior.id,
                    token: prior.token,
                    ...(prior.nextIndex === null ? { resume: true } : {}),
                  },
                }
              : {}),
          }),
        });
        if (!res.ok) throw new Error(await readError(res));
        const body = (await res.json()) as {
          sessionId: string;
          conversationId?: string;
          token: string;
          fresh: boolean;
          /** How many earlier questions a new session was handed, when it carried the conversation. */
          carried?: number;
          nextIndex?: number;
        };

        const current: AskSession =
          !body.fresh && prior && prior.id === body.sessionId
            ? { ...prior, nextIndex: prior.nextIndex ?? body.nextIndex ?? 0 }
            : { id: body.sessionId, token: body.token, nextIndex: 0 };
        session.current = current;
        // A new session that carried the conversation is still the same
        // conversation: same sidebar row, same proposals, same routine.
        const conversationId = body.conversationId ?? body.sessionId;
        const sameConversation = conversationRef.current === conversationId;
        conversationRef.current = conversationId;
        setActiveSessionId(conversationId);
        if (!sameConversation) {
          actionsFor.current = conversationId;
          setActions([]);
          setSuggestions(NO_SUGGESTIONS);
          setRoutine(null);
        }
        if (prior && body.fresh) {
          patchTurn(id, body.carried ? { continued: true } : { fresh: true });
        }
        // Remember it before the answer arrives: leaving now and coming back
        // reopens this conversation and picks the answer up where it is.
        writeStored({ sessionId: current.id, conversationId, token: current.token, pending: text });
        syncParam(conversationId);
        // Anything queued before the conversation existed is stored with it now.
        for (const message of queueRef.current) void storeQueued(message, conversationId);

        const outcome = await streamAnswer(id, current);
        writeStored({ sessionId: current.id, conversationId, token: current.token });
        void refreshActions(conversationId);
        // The cards on the page under the chat read their suggestions again.
        if (mayRevise.current) announceSuggestionsChanged();
        if (pausesQueue(outcome)) setQueuePaused(outcome === 'stopped' ? 'stopped' : 'failed');
        return outcome;
      } catch (error) {
        patchTurn(id, {
          status: 'error',
          error: error instanceof Error ? error.message : 'Something went wrong',
        });
        setQueuePaused('failed');
        return 'failed';
      } finally {
        setBusy(false);
        // The agent writes the log row as the turn runs; give it a beat, then
        // refresh the sidebar so this conversation shows up (or moves up).
        setTimeout(() => void history.reload(), 800);
      }
    },
    [
      busy,
      openingSessionId,
      patchTurn,
      streamAnswer,
      history.reload,
      resizeComposer,
      refreshActions,
      syncParam,
      storeQueued,
    ]
  );

  /** Queue a message typed while an answer is being written; it sends after. */
  const enqueue = useCallback(
    (raw: string) => {
      const text = raw.trim().slice(0, MAX_QUESTION_LENGTH);
      if (!text) return;
      const message: QueuedMessage = { id: `local-${nextId.current++}`, text };
      queueRef.current = [...queueRef.current, message];
      setQueue(queueRef.current);
      setQuestion('');
      requestAnimationFrame(resizeComposer);
      if (conversationRef.current) void storeQueued(message, conversationRef.current);
    },
    [resizeComposer, storeQueued]
  );

  const removeQueued = useCallback((message: QueuedMessage) => {
    setQueue((prev) => prev.filter((m) => m.id !== message.id));
    setEditing((e) => (e?.id === message.id ? null : e));
    if (!isLocalId(message.id)) {
      void fetch(`${QUEUE_URL}?id=${encodeURIComponent(message.id)}`, { method: 'DELETE' });
    }
  }, []);

  const saveQueuedEdit = useCallback(async () => {
    if (!editing) return;
    const text = editing.text.trim().slice(0, MAX_QUESTION_LENGTH);
    setEditing(null);
    if (!text) return;
    setQueue((prev) => prev.map((m) => (m.id === editing.id ? { ...m, text } : m)));
    if (isLocalId(editing.id)) return;
    try {
      const res = await fetch(QUEUE_URL, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: editing.id, text }),
      });
      // Sent or removed in another tab meanwhile: show the queue as it is.
      if (res.status === 404 && conversationRef.current) {
        setQueue((prev) => prev.filter((m) => m.id !== editing.id));
        void loadQueue(conversationRef.current);
      }
    } catch {
      // This tab still sends the edited text.
    }
  }, [editing, loadQueue]);

  /** Stop the answer being written. What it already wrote stays; the queue pauses. */
  const stop = useCallback(async () => {
    const turn = running.current;
    if (!turn || stopping) return;
    setStopping(true);
    try {
      const res = await fetch(ASK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'cancel',
          session: { id: turn.session.id, token: turn.session.token },
          ...(turn.turnId ? { turnId: turn.turnId } : {}),
        }),
      });
      if (!res.ok) throw new Error(await readError(res));
      // The stream confirms it: the turn ends as stopped within a few seconds.
    } catch (error) {
      setStopping(false);
      setNotice(
        `Could not stop the answer: ${error instanceof Error ? error.message : 'unknown error'}`
      );
    }
  }, [stopping]);

  // A new answer can be stopped again.
  useEffect(() => {
    if (!busy) setStopping(false);
  }, [busy]);

  /**
   * "Send now": steer a queued message into the answer being written, so the
   * agent takes it into account straight away. It shows inside that turn.
   * With no answer running (it just ended), it goes back to the front of
   * the queue and is sent next, as its own turn.
   */
  const sendNow = useCallback(
    async (message: QueuedMessage) => {
      setEditing(null);
      const turn = running.current;
      if (!busy || !turn) {
        // Nothing to steer into: send it now as the next turn.
        if (busy || openingSessionId) return;
        if (await claimQueued(message)) void ask(message.text);
        return;
      }
      if (!(await claimQueued(message))) return;
      const putBack = () => {
        const back: QueuedMessage = { id: `local-${nextId.current++}`, text: message.text };
        queueRef.current = [back, ...queueRef.current];
        setQueue(queueRef.current);
        if (conversationRef.current) void storeQueued(back, conversationRef.current, true);
      };
      try {
        const res = await fetch(ASK_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question: message.text,
            session: { id: turn.session.id, token: turn.session.token },
            turnPolicy: 'steer',
          }),
        });
        if (res.status === 409) {
          putBack();
          return;
        }
        if (!res.ok) throw new Error(await readError(res));
        patchTurn(turn.localId, (t) => ({ steers: [...(t.steers ?? []), message.text] }));
      } catch (error) {
        putBack();
        setNotice(
          `Could not send it into the answer: ${error instanceof Error ? error.message : 'unknown error'}`
        );
      }
    },
    [ask, busy, claimQueued, openingSessionId, patchTurn, storeQueued]
  );

  // Send the queue, one message per turn, oldest first, whenever no answer is
  // being written — unless it is paused after Stop or a failure.
  const draining = useRef(false);
  useEffect(() => {
    if (busy || openingSessionId || queuePaused || draining.current) return;
    const next = queue[0];
    if (!next || storing.current.has(next.id)) return;
    draining.current = true;
    void (async () => {
      try {
        if (await claimQueued(next)) void ask(next.text);
      } finally {
        draining.current = false;
      }
    })();
  }, [ask, busy, claimQueued, openingSessionId, queue, queuePaused]);

  /** Whether leaving this conversation would drop queued messages not stored yet. */
  const confirmLeavingQueue = useCallback((): boolean => {
    if (!queueRef.current.some((m) => isLocalId(m.id))) return true;
    return window.confirm(
      'Some queued messages are not saved yet and will be lost if you leave this conversation. Leave anyway?'
    );
  }, []);

  // Arriving from the global search's "Ask Pyre Agent" row: ?q= is the
  // question, asked once on mount as a new conversation. The param is dropped
  // from the URL first so a reload (or the back button) doesn't ask it again.
  const askedFromUrl = useRef(false);
  // The URL as the page opened, before the ?q= handling below rewrites it —
  // the restore further down must not reopen an old conversation over it.
  const initialSearch = useRef(typeof window === 'undefined' ? '' : window.location.search);
  useEffect(() => {
    if (docked || askedFromUrl.current) return;
    const params = new URLSearchParams(window.location.search);
    const q = params.get('q')?.trim();
    if (!q) return;
    askedFromUrl.current = true;
    params.delete('q');
    const rest = params.toString();
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`
    );
    void ask(q);
  }, [ask, docked]);

  const startNew = (): boolean => {
    if (busy || !confirmLeavingQueue()) return false;
    setAbout(null);
    mayRevise.current = false;
    // The queue stays stored with the conversation it was typed in.
    setQueue([]);
    setQueuePaused(null);
    setEditing(null);
    session.current = null;
    conversationRef.current = null;
    setTurns([]);
    setActiveSessionId(null);
    actionsFor.current = null;
    setActions([]);
    setSuggestions(NO_SUGGESTIONS);
    setRoutine(null);
    setNotice(null);
    setQuestion('');
    setHistoryOpen(false);
    writeStored(null);
    syncParam(null);
    requestAnimationFrame(() => {
      resizeComposer();
      composerRef.current?.focus();
    });
    return true;
  };

  // "Chat about this" on a suggestion card (lib/pyre-agent/open-chat). In the
  // dock it is its own new conversation, so the feedback doesn't land in the
  // middle of whatever was open; on the full page the card is one this very
  // conversation filed, so it is attached where the person already is.
  // Nothing is sent: the suggestion waits over the composer for their words.
  const startNewRef = useRef(startNew);
  startNewRef.current = startNew;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const acceptSeed = useCallback((): boolean => {
    // On the full page the dock's chat (kept only while it finishes an
    // answer) leaves the seed for the page's.
    if (docked && window.location.pathname === PYRE_AGENT_HREF) return false;
    const seed = takeSeed();
    if (!seed) return false;
    if (docked) {
      if (busyRef.current) {
        setNotice(
          'Pyre Agent is still writing an answer. Press “Chat about this” again once it has finished.'
        );
        return true;
      }
      if (!startNewRef.current()) return true;
    }
    setAbout(seed);
    requestAnimationFrame(() => composerRef.current?.focus());
    return true;
  }, [docked]);
  useEffect(() => onChatOpen(() => void acceptSeed()), [acceptSeed]);

  /**
   * Show a conversation from the history and, when its last question is
   * still being answered, reattach to the answer. `stored` is what this
   * browser remembered of it — a question sent just before leaving may not
   * be in the history yet, and the token lets the island stream it anyway.
   * Quiet (no notice) when restoring on load: a conversation that has gone
   * just leaves the page empty.
   */
  const loadConversation = useCallback(
    async (
      sessionId: string,
      opts: { stored?: StoredConversation | null; quiet?: boolean } = {}
    ) => {
      setOpeningSessionId(sessionId);
      setNotice(null);
      // The queue on screen is the conversation's own, loaded below.
      setQueue([]);
      setEditing(null);
      let reattach: { turnId: string; current: AskSession } | null = null;
      let token: string | null = null;
      // A queue left waiting after its last answer was stopped or failed stays paused.
      let pause: QueuePause = null;
      // The live session and the conversation it belongs to; they differ
      // once a conversation carried on after its first session ended.
      let live = sessionId;
      let conversationId = sessionId;
      try {
        const res = await fetch(`${HISTORY_URL}?sessionId=${encodeURIComponent(sessionId)}`);
        const stored =
          opts.stored &&
          (opts.stored.sessionId === sessionId || opts.stored.conversationId === sessionId)
            ? opts.stored
            : null;
        if (res.status === 404 && stored?.pending) {
          // Sent, but not logged yet: show the question and stream its answer.
          const turnId = `local-${nextId.current++}`;
          setTurns([
            {
              id: turnId,
              question: stored.pending,
              answer: '',
              live: '',
              trail: [],
              trailOpen: true,
              status: 'pending',
            },
          ]);
          token = stored.token;
          live = stored.sessionId;
          conversationId = stored.conversationId ?? stored.sessionId;
          reattach = { turnId, current: { id: live, token, nextIndex: null } };
          setRoutine(null);
        } else {
          if (!res.ok) throw new Error(await readError(res));
          const body = (await res.json()) as ConversationPayload;
          live = body.sessionId;
          conversationId = body.conversationId ?? body.sessionId;
          token = body.token ?? stored?.token ?? null;
          const loaded = body.turns.map(turnFromHistory);
          const last = body.turns[body.turns.length - 1];
          const lastTurn = loaded[loaded.length - 1];
          pause = lastTurn?.stopped ? 'stopped' : lastTurn?.status === 'error' ? 'failed' : null;
          setRoutine(body.routine ?? null);
          setRoutineRequestOpen(false);
          const opening = stored?.pending ?? body.routine?.prompt ?? body.routine?.title;
          if (token && loaded.length === 0 && opening) {
            // A routine run (or a question) that has started but is not
            // logged yet: show its request and stream the answer in.
            const turnId = `local-${nextId.current++}`;
            loaded.push({
              id: turnId,
              question: opening,
              answer: '',
              live: '',
              trail: [],
              trailOpen: true,
              status: 'pending',
            });
            reattach = { turnId, current: { id: body.sessionId, token, nextIndex: null } };
          } else if (token && last?.status === 'pending' && !last.answer) {
            // Still being answered (or never finished): replay it live.
            const turnId = loaded[loaded.length - 1].id;
            loaded[loaded.length - 1] = {
              ...loaded[loaded.length - 1],
              trail: [],
              trailOpen: true,
              status: 'pending',
            };
            reattach = {
              turnId,
              current: { id: body.sessionId, token, nextIndex: null },
            };
          } else if (
            token &&
            stored?.pending &&
            last &&
            !sameQuestion(last.question, stored.pending)
          ) {
            // A follow-up sent just before leaving, not in the log yet: show
            // it and stream its answer (by now its turn is the newest).
            const turnId = `local-${nextId.current++}`;
            loaded.push({
              id: turnId,
              question: stored.pending,
              answer: '',
              live: '',
              trail: [],
              trailOpen: true,
              status: 'pending',
            });
            reattach = { turnId, current: { id: body.sessionId, token, nextIndex: null } };
          }
          setTurns(loaded);
        }
        stickToBottom.current = true;
        session.current = token ? { id: live, token, nextIndex: null } : null;
        conversationRef.current = conversationId;
        setActiveSessionId(conversationId);
        actionsFor.current = conversationId;
        setActions([]);
        setSuggestions(NO_SUGGESTIONS);
        void refreshActions(conversationId);
        // Messages still waiting from last time: they send from here (once
        // any answer still being written has finished), unless paused.
        setQueuePaused(reattach ? null : pause);
        await loadQueue(conversationId);
        if (token) {
          const pending = reattach ? opts.stored?.pending : undefined;
          writeStored({
            sessionId: live,
            conversationId,
            token,
            ...(pending ? { pending } : {}),
          });
        }
        syncParam(conversationId);
      } catch (error) {
        if (opts.quiet) {
          writeStored(null);
          syncParam(null);
        } else {
          setNotice(
            `Could not open that conversation: ${error instanceof Error ? error.message : 'unknown error'}`
          );
        }
      } finally {
        setOpeningSessionId(null);
      }

      if (!reattach) return;
      setBusy(true);
      try {
        session.current = reattach.current;
        const outcome = await streamAnswer(reattach.turnId, reattach.current, { resume: true });
        writeStored({
          sessionId: reattach.current.id,
          conversationId,
          token: reattach.current.token,
        });
        void refreshActions(conversationId);
        if (pausesQueue(outcome)) setQueuePaused(outcome === 'stopped' ? 'stopped' : 'failed');
      } catch (error) {
        patchTurn(reattach.turnId, {
          status: 'error',
          error: error instanceof Error ? error.message : 'Could not reconnect to the answer',
        });
        setQueuePaused('failed');
      } finally {
        setBusy(false);
        setTimeout(() => void history.reload(), 800);
      }
    },
    [patchTurn, refreshActions, streamAnswer, history.reload, syncParam, loadQueue]
  );

  const openConversation = useCallback(
    async (sessionId: string) => {
      if (busy || openingSessionId) return;
      setHistoryOpen(false);
      if (sessionId === activeSessionId) return;
      if (!confirmLeavingQueue()) return;
      await loadConversation(sessionId);
    },
    [activeSessionId, busy, openingSessionId, loadConversation, confirmLeavingQueue]
  );

  // Coming back: reopen the conversation in the URL, else the one this
  // browser had open. A ?q= question (handled above) starts a new one instead.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    // Opened about a suggestion: that is the conversation, not the last one.
    if (peekSeed() && acceptSeed()) return;
    const params = new URLSearchParams(docked ? '' : initialSearch.current);
    if (params.get('q')?.trim()) return;
    const stored = readStored();
    const sessionId =
      params.get(CONVERSATION_PARAM)?.trim() || stored?.conversationId || stored?.sessionId;
    if (sessionId) void loadConversation(sessionId, { stored, quiet: true });
  }, [loadConversation, docked, acceptSeed]);

  const historyPanel = (
    <AskHistory
      conversations={conversations}
      activeSessionId={activeSessionId}
      openingSessionId={openingSessionId}
      loading={history.loading}
      error={history.error}
      busy={busy}
      onSelect={(id) => void openConversation(id)}
      onNew={startNew}
      isAdmin={isAdmin}
    />
  );

  const canSend = !busy && !openingSessionId && question.trim().length > 0;
  const canQueue = busy && question.trim().length > 0;
  const submit = () => {
    if (busy) enqueue(question);
    else void ask(question);
  };

  // Each proposal and suggestion sits under the answer whose trail made it.
  const actionsByTurn = placeByTurn(turns, actions, proposalIdsOf);
  const suggestionsByTurn = placeByTurn(turns, suggestions.items, suggestionIdsOf);
  const draftsByTurn = draftWeeksByTurn(turns);
  const appliedCount = actions.filter((a) => a.status === 'applied').length;
  const examples = hasBoards ? [...BOARD_EXAMPLES, ...EXAMPLES.slice(0, 2)] : EXAMPLES;

  return (
    <div className={`flex min-h-0 flex-1 ${docked ? 'relative' : 'gap-4'}`}>
      {!docked && (
        <aside className="hidden w-64 shrink-0 flex-col rounded border border-white/10 bg-white/[0.03] md:flex">
          {historyPanel}
        </aside>
      )}

      {historyOpen && (
        <div
          className={docked ? 'absolute inset-0 z-10' : 'fixed inset-0 z-50 md:hidden'}
          role="dialog"
          aria-label="Previous conversations"
        >
          <button
            type="button"
            className="absolute inset-0 bg-black/60"
            aria-label="Close history"
            onClick={() => setHistoryOpen(false)}
          />
          <div className="absolute inset-y-0 left-0 flex w-80 max-w-[85%] flex-col border-r border-white/10 bg-[var(--pyre-black)] shadow-lg">
            <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-3 py-2">
              <span className="font-mono text-xs uppercase tracking-wide text-white/60">
                Conversations
              </span>
              <button
                type="button"
                className={smallButtonClass}
                onClick={() => setHistoryOpen(false)}
              >
                Close
              </button>
            </div>
            <div className="min-h-0 flex-1">{historyPanel}</div>
          </div>
        </div>
      )}

      <section
        className={`flex min-h-0 min-w-0 flex-1 flex-col ${
          docked ? '' : 'rounded border border-white/10 bg-white/[0.03]'
        }`}
      >
        <div
          className={`flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-3 py-2 ${
            docked ? '' : 'md:hidden'
          }`}
        >
          <button
            type="button"
            className={smallButtonClass}
            onClick={() => setHistoryOpen(true)}
            disabled={busy}
          >
            History{conversations.length > 0 ? ` (${conversations.length})` : ''}
          </button>
          <button
            type="button"
            className={smallButtonClass}
            onClick={startNew}
            disabled={busy || (turns.length === 0 && activeSessionId === null)}
          >
            New chat
          </button>
        </div>

        <div
          ref={scrollRef}
          onScroll={onScroll}
          className={`min-h-0 flex-1 overflow-y-auto px-3 py-4 ${docked ? '' : 'sm:px-5'}`}
        >
          {notice && <ErrorBanner className="mb-4">{notice}</ErrorBanner>}

          {turns.length === 0 ? (
            <div className="flex h-full flex-col justify-center">
              <div className="mx-auto w-full max-w-2xl">
                <p className="mb-4 text-center text-sm text-white/60">
                  {hasBoards
                    ? 'Ask about how we run the sauna, your shifts, or where our goals stand. Pyre Agent answers from what you can see, with links to where it comes from, and proposes board changes for you to apply.'
                    : 'Ask anything about how we run the sauna, or about your shifts. Answers come only from the SOPs, shift notes, water log, incident reports, and schedule you can see, with links to where they come from.'}
                </p>
                <h2 className="mb-2 text-center font-mono text-xs uppercase tracking-wide text-[var(--pyre-gold)]">
                  Try asking
                </h2>
                <ul className={`grid gap-2 ${docked ? '' : 'sm:grid-cols-2'}`}>
                  {examples.map((example) => (
                    <li key={example}>
                      <button
                        type="button"
                        className="w-full rounded border border-white/10 bg-white/5 px-4 py-3 text-left text-sm text-[var(--pyre-creme)] transition-colors hover:border-white/30 disabled:opacity-40"
                        disabled={busy || openingSessionId !== null}
                        onClick={() => void ask(example)}
                      >
                        {example}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : (
            <>
              {routine && <RoutineBanner routine={routine} />}
              <ol className="mx-auto max-w-3xl space-y-5">
                {turns.map((turn, index) => (
                  <li key={turn.id} className="space-y-3">
                    {turn.continued && (
                      <p className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-wide text-white/35">
                        <span className="h-px flex-1 bg-white/10" />
                        Session ended — picked back up with everything above
                        <span className="h-px flex-1 bg-white/10" />
                      </p>
                    )}
                    <div className="flex flex-col items-end">
                      {routine && index === 0 ? (
                        // The routine's saved request, not something the person
                        // typed: drawn apart from their own messages, and folded
                        // to a few lines since it is often long.
                        <div className="max-w-[85%] rounded-2xl rounded-br-sm border border-dashed border-[var(--pyre-gold)]/40 bg-white/[0.03] px-4 py-2">
                          <p className="font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]/80">
                            Routine request · {routine.title}
                          </p>
                          <p
                            className={`mt-1 whitespace-pre-wrap text-sm text-white/70 ${routineRequestOpen ? '' : 'line-clamp-3'}`}
                          >
                            {turn.question}
                          </p>
                          <button
                            type="button"
                            className="mt-1 font-mono text-[10px] uppercase tracking-wide text-white/40 hover:text-white"
                            onClick={() => setRoutineRequestOpen((open) => !open)}
                          >
                            {routineRequestOpen ? 'Show less' : 'Show the whole request'}
                          </button>
                        </div>
                      ) : (
                        <>
                          {turn.about && (
                            <p className="mb-1 max-w-[85%] truncate font-mono text-[10px] text-white/50">
                              <span className="uppercase tracking-wide text-[var(--pyre-gold)]/80">
                                About
                              </span>{' '}
                              {turn.about}
                            </p>
                          )}
                          <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm border border-[var(--pyre-gold)]/40 bg-[var(--pyre-gold)]/10 px-4 py-2 text-sm text-[var(--pyre-creme)]">
                            {turn.question}
                          </p>
                        </>
                      )}
                      {(turn.steers ?? []).map((steer, i) => (
                        <div
                          // biome-ignore lint/suspicious/noArrayIndexKey: steers are positional
                          key={i}
                          className="mt-2 flex max-w-[85%] flex-col items-end"
                        >
                          <p className="whitespace-pre-wrap rounded-2xl rounded-br-sm border border-dashed border-[var(--pyre-gold)]/40 bg-[var(--pyre-gold)]/5 px-4 py-2 text-sm text-[var(--pyre-creme)]">
                            {steer}
                          </p>
                          <span className="mt-0.5 font-mono text-[10px] uppercase tracking-wide text-white/35">
                            Sent while answering
                          </span>
                        </div>
                      ))}
                      {turn.status === 'done' && !turn.stopped && !(routine && index === 0) && (
                        <a
                          href={`/admin/ask/routines?prompt=${encodeURIComponent(turn.question)}`}
                          className="mt-1 font-mono text-[10px] uppercase tracking-wide text-white/30 hover:text-[var(--pyre-gold)]"
                        >
                          Save as routine
                        </a>
                      )}
                    </div>
                    <div className="flex justify-start">
                      <div className="max-w-[95%] rounded-2xl rounded-bl-sm border border-white/10 bg-white/5 px-4 py-3">
                        {turn.fresh && (
                          <p className="mb-2 text-xs text-white/40">
                            The earlier session had ended and the conversation could not be carried
                            over, so this answer starts fresh.
                          </p>
                        )}
                        <AskTrail
                          steps={turn.trail}
                          live={turn.status === 'pending' || turn.status === 'streaming'}
                          open={turn.trailOpen}
                          onToggle={() => patchTurn(turn.id, (t) => ({ trailOpen: !t.trailOpen }))}
                        />
                        {turn.status === 'error' ? (
                          <p className="text-sm text-[var(--pyre-red)]">{turn.error}</p>
                        ) : turn.status === 'empty' ? (
                          <p className="text-sm text-white/40">
                            {turn.stopped
                              ? 'Stopped before an answer was written.'
                              : 'No answer was recorded.'}
                          </p>
                        ) : turn.answer ? (
                          <div className="text-sm">
                            <SopMarkdown
                              content={relativizeDashboardLinks(turn.answer)}
                              onSopLink={setPeekSlug}
                              remoteImages={false}
                            />
                          </div>
                        ) : turn.live ? (
                          <div className="text-sm">
                            <SopMarkdown
                              content={relativizeDashboardLinks(turn.live)}
                              onSopLink={setPeekSlug}
                              remoteImages={false}
                            />
                          </div>
                        ) : (
                          <p className="font-mono text-xs uppercase tracking-wide text-white/50">
                            {liveActivityLabel(turn.trail)}…
                          </p>
                        )}
                        {turn.status === 'streaming' && turn.answer === '' && turn.live !== '' && (
                          <p className="mt-2 font-mono text-[10px] uppercase tracking-wide text-white/40">
                            Writing…
                          </p>
                        )}
                        {turn.stopped && turn.status === 'done' && (
                          <p className="mt-2 font-mono text-[10px] uppercase tracking-wide text-white/45">
                            Stopped
                          </p>
                        )}
                        {(draftsByTurn.get(turn.id) ?? []).map((week) => (
                          <ScheduleDraftWatch
                            key={week}
                            weekStart={week}
                            refreshKey={appliedCount}
                          />
                        ))}
                        <AgentActions
                          actions={actionsByTurn.get(turn.id) ?? []}
                          workingId={workingActionId}
                          onApply={(id) => void decideAction(id, 'apply')}
                          onDismiss={(id) => void decideAction(id, 'dismiss')}
                        />
                        <AgentSuggestions
                          suggestions={suggestionsByTurn.get(turn.id) ?? []}
                          context={suggestions}
                          onChange={updateSuggestion}
                        />
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>

        <form
          className={`shrink-0 border-t border-white/10 px-3 py-3 ${docked ? '' : 'sm:px-5'}`}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="mx-auto max-w-3xl">
            {queue.length > 0 && (
              <section aria-label="Queued messages" className="mb-2">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <p className="font-mono text-[10px] uppercase tracking-wide text-white/45">
                    {queuePaused === 'stopped'
                      ? 'Queue paused after Stop'
                      : queuePaused === 'failed'
                        ? 'Queue paused after an error'
                        : busy
                          ? 'Queued — each sends when the answer before it finishes'
                          : 'Sending queued messages'}
                  </p>
                  {queuePaused && !busy && (
                    <button
                      type="button"
                      className={smallButtonClass}
                      onClick={() => setQueuePaused(null)}
                    >
                      Send queued messages
                    </button>
                  )}
                </div>
                <ol className="space-y-1.5">
                  {queue.map((message, index) => (
                    <li
                      key={message.id}
                      aria-label={`Queued message ${index + 1}`}
                      className="flex items-start gap-2 rounded-lg border border-dashed border-white/15 bg-white/[0.03] px-3 py-1.5"
                    >
                      {editing?.id === message.id ? (
                        <textarea
                          aria-label="Edit queued message"
                          className="min-h-[1.5rem] flex-1 resize-none bg-transparent text-sm leading-6 text-[var(--pyre-creme)] focus:outline-none"
                          rows={2}
                          maxLength={MAX_QUESTION_LENGTH}
                          value={editing.text}
                          // biome-ignore lint/a11y/noAutofocus: the person just pressed Edit
                          autoFocus
                          onChange={(e) => setEditing({ id: message.id, text: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey) {
                              e.preventDefault();
                              void saveQueuedEdit();
                            } else if (e.key === 'Escape') {
                              setEditing(null);
                            }
                          }}
                        />
                      ) : (
                        <p className="flex-1 whitespace-pre-wrap text-sm leading-6 text-white/75">
                          {message.text}
                        </p>
                      )}
                      <div className="flex shrink-0 gap-1">
                        {editing?.id === message.id ? (
                          <button
                            type="button"
                            className={queueButtonClass}
                            onClick={() => void saveQueuedEdit()}
                          >
                            Save
                          </button>
                        ) : (
                          <button
                            type="button"
                            className={queueButtonClass}
                            onClick={() => setEditing({ id: message.id, text: message.text })}
                          >
                            Edit
                          </button>
                        )}
                        <button
                          type="button"
                          className={queueButtonClass}
                          onClick={() => removeQueued(message)}
                        >
                          Remove
                        </button>
                        <button
                          type="button"
                          className={queueButtonClass}
                          title={
                            busy
                              ? 'Sends this into the answer being written, so it is taken into account now'
                              : 'Sends this now'
                          }
                          disabled={busy ? !stoppable : openingSessionId !== null}
                          onClick={() => void sendNow(message)}
                        >
                          Send now
                        </button>
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            )}
            {about && (
              <div className="mb-2 flex items-center gap-2 rounded border border-[var(--pyre-gold)]/30 bg-[var(--pyre-gold)]/10 px-2.5 py-1.5">
                <span className="shrink-0 font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]">
                  About
                </span>
                <span className="min-w-0 flex-1 truncate text-xs text-white/80">{about.label}</span>
                <button
                  type="button"
                  className="shrink-0 font-mono text-[10px] uppercase tracking-wide text-white/40 hover:text-white"
                  aria-label="Remove the suggestion from this message"
                  onClick={() => setAbout(null)}
                >
                  Remove
                </button>
              </div>
            )}
            <label htmlFor={docked ? 'ask-question-dock' : 'ask-question'} className="sr-only">
              Your question
            </label>
            <div className="flex items-end gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 transition-colors focus-within:border-white/30">
              <textarea
                id={docked ? 'ask-question-dock' : 'ask-question'}
                ref={composerRef}
                className="max-h-40 min-h-[1.5rem] flex-1 resize-none bg-transparent text-sm leading-6 text-[var(--pyre-creme)] placeholder-white/30 focus:outline-none"
                rows={1}
                placeholder={
                  about
                    ? 'What should change, or what do you want to know?'
                    : busy
                      ? 'Queue a follow-up…'
                      : turns.length > 0
                        ? 'Ask a follow-up…'
                        : hasBoards
                          ? 'Ask about the sauna, your shifts, or our goals…'
                          : 'Ask anything about how we run the sauna…'
                }
                value={question}
                maxLength={MAX_QUESTION_LENGTH}
                disabled={openingSessionId !== null}
                onChange={(e) => {
                  setQuestion(e.target.value);
                  resizeComposer();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    submit();
                  }
                }}
              />
              {busy ? (
                <>
                  {canQueue && (
                    <button
                      type="submit"
                      className="shrink-0 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-mono uppercase tracking-wide text-white/75 transition-colors hover:border-white/40 hover:text-white"
                    >
                      Queue
                    </button>
                  )}
                  <button
                    type="button"
                    className="shrink-0 rounded-lg border border-[var(--pyre-red)]/50 bg-[var(--pyre-red)]/10 px-3 py-1.5 text-xs font-mono uppercase tracking-wide text-[var(--pyre-red)] transition-colors hover:border-[var(--pyre-red)] disabled:opacity-40"
                    title={STOP_TOOLTIP}
                    disabled={!stoppable || stopping}
                    onClick={() => void stop()}
                  >
                    {stopping ? 'Stopping…' : 'Stop'}
                  </button>
                </>
              ) : (
                <button
                  type="submit"
                  className="shrink-0 rounded-lg border border-[var(--pyre-gold)]/50 bg-[var(--pyre-gold)]/10 px-3 py-1.5 text-xs font-mono uppercase tracking-wide text-[var(--pyre-gold)] transition-colors hover:border-[var(--pyre-gold)] disabled:opacity-40"
                  disabled={!canSend}
                >
                  Send
                </button>
              )}
            </div>
            {docked ? (
              <p className="mt-1.5 text-[11px] text-white/35">
                {busy
                  ? 'Enter queues it for when this answer finishes. Stop ends the answer.'
                  : 'Enter sends. Close this or change pages — the answer keeps coming.'}
              </p>
            ) : (
              <p className="mt-1.5 text-[11px] text-white/35">
                {busy ? (
                  'Enter queues your message; each queued message sends as its own question when the answer before it finishes. Stop ends this answer. You can leave and come back — the queue is kept.'
                ) : (
                  <>
                    Enter sends, Shift+Enter for a new line. Answers link to their sources
                    {hasBoards ? ', and board changes wait for you to apply them' : ''}. You can
                    leave and come back — the conversation stays open.
                  </>
                )}
              </p>
            )}
          </div>
        </form>
      </section>

      {peekSlug && <SopPeekModal slug={peekSlug} onClose={() => setPeekSlug(null)} />}
    </div>
  );
}
