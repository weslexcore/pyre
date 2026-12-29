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
// The agent can also take the person to a page of the dashboard (its
// open_page tool, "show me next week's schedule"). The result names the page
// and the chat asks the layout to go there (lib/pyre-agent/open-page): the
// dock rides along beside the new page; from the full page, the dock opens
// there on this conversation and picks the answer up.
//
// History comes from the assistant's own audit log, read back for the
// caller by /api/admin/knowledge-history. Reopening a conversation loads its
// questions, answers and trails and a token to continue it; the next
// question then either lands in the same session or, when the assistant has
// let it go, starts a fresh one and says so.

import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { readError, sendJson } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import { marksOf } from '@/lib/client/markText';
import { useChannel, useRealtimeSession } from '@/lib/client/realtime';
import { useFileDrop } from '@/lib/client/useFileDrop';
import { splitSources } from '@/lib/knowledge/answer-sources';
import type {
  ConversationAction,
  ConversationSharing,
  ConversationSummary,
  ConversationTurn,
  EmailLink,
  RoutineRunOrigin,
  TaskLink,
} from '@/lib/knowledge/history';
import { cleanTypedTitle } from '@/lib/knowledge/history';
import { MAX_QUESTION_LENGTH, MAX_QUOTES } from '@/lib/knowledge/question';
import { chatTopic } from '@/lib/knowledge/sharing';
import type { AskStreamEvent } from '@/lib/knowledge/stream';
import {
  type TrailStep,
  trailWithCalls,
  trailWithResult,
  trailWithThought,
} from '@/lib/knowledge/trail';
import { artifactsByTurn } from '@/lib/pyre-agent/artifact-types';
import {
  CONVERSATION_PARAM,
  readStored,
  type StoredConversation,
  writeStored,
} from '@/lib/pyre-agent/conversation';
import {
  announceSuggestionsChanged,
  type ChatSeed,
  carryVoice,
  onChatOpen,
  peekSeed,
  takeCarriedVoice,
  takeNewChatRequest,
  takeSeed,
} from '@/lib/pyre-agent/open-chat';
import { OPEN_PAGE_TOOL, openedPageOf, requestPage } from '@/lib/pyre-agent/open-page';
import {
  isLocalId,
  pausesQueue,
  type QueuedMessage,
  type TurnOutcome,
} from '@/lib/pyre-agent/queue';
import { matchPrompts, type SavedPrompt, slashQuery } from '@/lib/pyre-agent/saved-prompts';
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
import { isStopPhrase } from '@/lib/voice/commands';
import { type SpeechFeed, speechFeed } from '@/lib/voice/speakable';
import { AgentActions } from './AgentActions';
import { AgentSuggestions, type ConversationSuggestions, NO_SUGGESTIONS } from './AgentSuggestions';
import { AnswerSources } from './AnswerSources';
import { AskHistory } from './AskHistory';
import { AskTrail, liveActivityLabel } from './AskTrail';
import { ArtifactBeside } from './artifacts/ArtifactBeside';
import { AgentArtifacts } from './artifacts/ArtifactCard';
import { claimArtifactSplit } from './artifacts/artifactEvents';
import { useArtifactChanges } from './artifacts/useArtifact';
import { ChatOptionsMenu, useChatCapabilities } from './ChatCapabilities';
import { DropFilesHere, PendingFiles, SentFiles, type ShownFile, useChatFiles } from './ChatFiles';
import {
  CheckIcon,
  CloseIcon,
  EditIcon,
  PlusIcon,
  QueueIcon,
  QuoteIcon,
  SearchIcon,
  SendIcon,
  SidebarIcon,
  StopIcon,
  TaskIcon,
  TrashIcon,
} from './ChatIcons';
import { ConversationMarks } from './ConversationMarks';
import { ConversationTitle } from './ConversationTitle';
import {
  TYPING_IDLE_MS,
  TYPING_REFRESH_MS,
  type TypingPresence,
  typingLabel,
  useOthersTyping,
} from './chatTyping';
import { IntelligencePicker, useIntelligence } from './IntelligencePicker';
import { PromptActions } from './PromptActions';
import { QuoteButton } from './QuoteSelection';
import { SlashMenu, useSavedPrompts } from './SavedPrompts';
import { ScheduleDraftWatch } from './ScheduleDraftWatch';
import { personLabel, ShareConversation, useChatPeople } from './ShareConversation';
import { SopMarkdown } from './SopMarkdown';
import { SopPeekModal } from './SopPeekModal';
import { useSpeechVoice } from './speechVoice';
import { useDrawerSwipe } from './useDrawerSwipe';
import { type SpeechStream, useVoiceChat } from './useVoiceChat';
import {
  type HeardAudio,
  HeardClipPlayer,
  ReplyActions,
  readSpeechSpeed,
  readSpokenReplies,
  useLinger,
  VoiceButton,
  VoicePanel,
  writeSpeechSpeed,
  writeSpokenReplies,
} from './VoiceChat';

interface Turn {
  id: string;
  question: string;
  answer: string;
  /** Streaming text for the block currently being written (may be narration). */
  live: string;
  /** Narration and tool calls so far, in order. */
  trail: TrailStep[];
  /** Whether the trail's steps are shown; closed until the person opens them. */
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
  /** Passages highlighted in the conversation and sent with this question. */
  quotes?: string[];
  /** The files sent with this question. */
  files?: ShownFile[];
  /** Who sent it into a shared conversation, when it was not its owner. */
  sentBy?: string;
  /** Its ids: their cards are drawn under this turn until a later one revises them. */
  aboutIds?: string[];
  /** The recording it was written down from, when it was spoken (voice chat); this visit only. */
  heard?: HeardAudio;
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
  /** Set when it is a task's conversation (lib/pyre-agent/task-conversations). */
  task?: TaskLink | null;
  /** Set when it is an email thread (lib/pyre-agent/email-conversations). */
  email?: EmailLink | null;
  /** Who is in it (lib/knowledge/sharing). */
  sharing?: ConversationSharing;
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
 * The top of a task's conversation: which task, and the way back to it — so
 * a conversation that comments opened says where its questions come from.
 */
export function TaskBanner({ task }: { task: TaskLink }) {
  return (
    <div
      data-testid="task-banner"
      className="mx-auto mb-5 flex max-w-3xl flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-emerald-300/25 bg-emerald-300/5 px-4 py-3"
    >
      <TaskIcon className="h-4 w-4 shrink-0 text-emerald-300/90" />
      <p className="min-w-0 flex-1 text-sm text-[var(--pyre-creme)]">
        <span className="font-mono text-[10px] uppercase tracking-wide text-white/45">
          {task.noun} conversation
        </span>
        <span className="block truncate">{task.title}</span>
        <span className="block text-xs text-white/50">
          Every comment that names Pyre Agent on this {task.noun} lands here, with its replies.
        </span>
      </p>
      <a
        href={task.href}
        className="shrink-0 font-mono text-xs uppercase tracking-wide text-emerald-300 hover:underline"
      >
        Open the {task.noun} →
      </a>
    </div>
  );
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

/** What the next message is about, in a word, for its Remove button. */
function aboutNoun(about: ChatSeed): string {
  if (about.artifactId) return 'artifact';
  if (about.newsletterId) return 'newsletter';
  if (about.journeyId) return 'journey';
  return 'suggestion';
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

/**
 * Each suggestion's card goes under the latest turn that had to do with it —
 * the one that filed it, the one it was brought into ("Chat about this"), or
 * the one that last revised it — so the conversation shows one live card per
 * suggestion, next to the newest word on it. `waiting` are attached to a
 * message not sent yet and are drawn over the composer instead. Any the turns
 * do not account for (a trail cut short) go under the last finished answer.
 * Exported for tests.
 */
export function suggestionsByTurnOf<T extends { id: string }>(
  turns: Pick<Turn, 'id' | 'trail' | 'status' | 'aboutIds'>[],
  items: T[],
  waiting: readonly string[] = []
): Map<string, T[]> {
  const latest = new Map<string, string>();
  for (const turn of turns) {
    for (const id of [...(turn.aboutIds ?? []), ...suggestionIdsOf(turn.trail)]) {
      latest.set(id, turn.id);
    }
  }
  const last = turns[turns.length - 1];
  const fallback =
    last && last.status !== 'pending' && last.status !== 'streaming' ? last.id : null;
  const byTurn = new Map<string, T[]>();
  for (const item of items) {
    if (waiting.includes(item.id)) continue;
    const turnId = latest.get(item.id) ?? fallback;
    if (turnId) byTurn.set(turnId, [...(byTurn.get(turnId) ?? []), item]);
  }
  return byTurn;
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

/** Saved prompts offered ahead of the examples in a new conversation. */
const MAX_OFFERED_PROMPTS = 6;

/** Past this many lines the composer scrolls instead of growing. */
const COMPOSER_MAX_HEIGHT_PX = 160;

/** Within this many pixels of the bottom counts as "reading the latest". */
const STICK_THRESHOLD_PX = 80;

// Icon-only: each carries its name as aria-label and a title for the hover.
const queueButtonClass =
  'rounded border border-white/10 p-1 text-white/55 transition-colors hover:border-white/30 hover:text-white disabled:opacity-40';

/** Where the full page remembers that its history sidebar was shut. */
const SIDEBAR_SHUT_KEY = 'pyre-agent:sidebar-shut';

/**
 * The shape of a conversation while the chat finds out what it opens on: a
 * question on the right, an answer's lines on the left, twice. Decorative;
 * a screen reader hears only that it is opening.
 */
function ConversationSkeleton() {
  const bar = 'h-3 rounded bg-white/10';
  return (
    <div
      role="status"
      data-testid="conversation-skeleton"
      className="mx-auto max-w-3xl space-y-6 motion-safe:animate-pulse"
    >
      <span className="sr-only">Opening the conversation</span>
      {[0, 1].map((n) => (
        <div key={n} aria-hidden="true" className="space-y-3">
          <div className="flex justify-end">
            <div className="h-9 w-2/5 rounded-2xl rounded-br-sm bg-white/10" />
          </div>
          <div className="space-y-2">
            <div className={`${bar} w-11/12`} />
            <div className={`${bar} w-4/5`} />
            <div className={`${bar} w-3/5`} />
          </div>
        </div>
      ))}
    </div>
  );
}

const railButtonClass =
  'rounded border border-white/10 bg-white/5 p-2 text-white/70 transition-colors hover:border-white/30 hover:text-white disabled:opacity-40';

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
    ...(turn.quotes && turn.quotes.length > 0 ? { quotes: turn.quotes } : {}),
    ...(turn.files && turn.files.length > 0 ? { files: turn.files } : {}),
    ...(turn.sentBy ? { sentBy: turn.sentBy } : {}),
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
  /** Told when voice chat is turned on or off, or muted. */
  onVoiceChange?: (voice: { on: boolean; muted: boolean }) => void;
  /**
   * Controls for the right end of the top bar, beside History: the dock's
   * Full page and Close. The bar is marked data-chat-toolbar, which is where
   * the dock lets a phone pull the window down from.
   */
  toolbarEnd?: ReactNode;
  /**
   * Whether this chat is the one the person has. The dock keeps its chat
   * mounted while its window is closed, and voice chat goes on behind it;
   * it goes false on the full page, whose own chat takes over, and voice
   * chat here ends then.
   */
  active?: boolean;
  /**
   * Filled with voice chat's mute and hang-up, for the dock's buttons over
   * its launcher while the window is closed.
   */
  voiceControls?: RefObject<VoiceControls | null>;
}

/** Voice chat's controls, as the dock is handed them. */
export interface VoiceControls {
  setMuted: (muted: boolean) => void;
  stop: () => void;
}

export function SopAsk({
  isAdmin = false,
  hasBoards = false,
  variant = 'page',
  onBusyChange,
  onVoiceChange,
  toolbarEnd,
  active = true,
  voiceControls,
}: Props) {
  const docked = variant === 'dock';
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  busyRef.current = busy;
  /** Voice chat as it is now, for the answer's stream to carry to the next page. */
  const voiceNow = useRef({ on: false, muted: false });
  /**
   * Voice chat saying an answer while it is written: given each block's text
   * as it grows, and again whole when the block is finished (`final` for the
   * answer itself). Set further down, beside the microphone.
   */
  const liveSpeech = useRef<
    ((turnId: string, text: string, block: 'writing' | 'written' | 'final') => void) | null
  >(null);
  /** The conversation on screen (its first session's id), as the sidebar and ?c= name it. */
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  // The same, for callbacks that must not wait for a render. The live session
  // (session.current) differs from it once a conversation outlived its
  // first session and carried on in a new one.
  const conversationRef = useRef<string | null>(null);
  const [openingSessionId, setOpeningSessionId] = useState<string | null>(null);
  // Until the chat knows what it opens on (the conversation this browser had
  // open, or a new one) there is nothing true to draw, so the title and the
  // conversation show placeholders. True from the server render until the
  // restore effect has decided and, if there was one, loaded it.
  const [settling, setSettling] = useState(true);
  /** The question whose icons a right click is holding open. */
  const [promptMenuFor, setPromptMenuFor] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Changing conversations: what is on screen fades out while the next one
  // loads (the scroller's opacity, below), and the new one fades up into
  // place. As with the drawer, data-anim is only there while it plays —
  // the docked chat is re-inserted on every navigation.
  const [swapping, setSwapping] = useState(false);
  const playSwap = useCallback(() => {
    if (window.matchMedia('(prefers-reduced-motion: no-preference)').matches) setSwapping(true);
  }, []);
  useEffect(() => {
    if (!swapping) return;
    const timer = window.setTimeout(() => setSwapping(false), 500);
    return () => window.clearTimeout(timer);
  }, [swapping]);
  // The message just sent rises into the conversation from the composer
  // (admin.css). Marked only while it plays, like the other animations here.
  const [sentTurnId, setSentTurnId] = useState<string | null>(null);
  useEffect(() => {
    if (!sentTurnId) return;
    const timer = window.setTimeout(() => setSentTurnId(null), 700);
    return () => window.clearTimeout(timer);
  }, [sentTurnId]);
  // Passages highlighted in the conversation (QuoteButton) and waiting to go
  // with the next message, as context for it.
  const [quotes, setQuotes] = useState<string[]>([]);
  const quotesRef = useRef<string[]>([]);
  quotesRef.current = quotes;
  // Files picked for the next message (ChatFiles): like the quotes, they go
  // with the next message sent and with that one only.
  const {
    files: pendingFiles,
    error: filesError,
    reading: readingFiles,
    add: addFiles,
    remove: removeFile,
    take: takeFiles,
    clear: clearFiles,
  } = useChatFiles();
  // Who is in the conversation on screen, once the history has said. A
  // shared one is followed live: the other people's questions and the
  // answers to them appear as they are written (syncShared, below).
  const [sharing, setSharing] = useState<ConversationSharing | null>(null);
  const isShared = sharing !== null && (sharing.role === 'collaborator' || sharing.with.length > 0);
  const sharingRef = useRef<ConversationSharing | null>(null);
  sharingRef.current = isShared ? sharing : null;
  const people = useChatPeople(activeSessionId !== null);
  // Whether this person is typing, announced to the others in a shared
  // conversation (the channel, below): a draft that changed in the last few
  // seconds. Sending or clearing it ends it.
  // The stamp moves when typing starts, every few seconds while it goes
  // on, and when it stops: readers drop an announcement that stops moving.
  const [typing, setTyping] = useState<{ on: boolean; at: number }>({ on: false, at: 0 });
  const typingTimer = useRef<number | null>(null);
  const noteTyping = useCallback((text: string) => {
    if (typingTimer.current !== null) window.clearTimeout(typingTimer.current);
    typingTimer.current = null;
    const stop = () => setTyping((was) => (was.on ? { on: false, at: Date.now() } : was));
    if (!sharingRef.current || !text.trim()) {
      stop();
      return;
    }
    setTyping((was) =>
      was.on && Date.now() - was.at < TYPING_REFRESH_MS ? was : { on: true, at: Date.now() }
    );
    typingTimer.current = window.setTimeout(stop, TYPING_IDLE_MS);
  }, []);
  useEffect(
    () => () => {
      if (typingTimer.current !== null) window.clearTimeout(typingTimer.current);
    },
    []
  );
  const addQuote = useCallback((text: string) => {
    setQuotes((prev) => (prev.includes(text) ? prev : [...prev, text].slice(-MAX_QUOTES)));
    composerRef.current?.focus();
  }, []);
  const saved = useSavedPrompts();
  /** The highlighted row of the composer's slash menu. */
  const [slashIndex, setSlashIndex] = useState(0);
  const [historyOpen, setHistoryOpenState] = useState(false);
  // Which way the history drawer is moving, while it is (styles in
  // admin.css). It stays rendered through 'out' so it can slide away, and the
  // attribute comes off when the animation ends: the docked chat is
  // re-inserted on every navigation, and a standing animation would replay.
  const [historyAnim, setHistoryAnim] = useState<'in' | 'out' | null>(null);
  const historyOpenRef = useRef(false);
  historyOpenRef.current = historyOpen;
  const setHistoryOpen = useCallback((next: boolean) => {
    if (
      next !== historyOpenRef.current &&
      window.matchMedia('(prefers-reduced-motion: no-preference)').matches
    ) {
      setHistoryAnim(next ? 'in' : 'out');
    }
    setHistoryOpenState(next);
  }, []);
  // Under a finger the drawer is pulled out from the left edge and pushed
  // back (useDrawerSwipe); it has moved by the time the swipe reports in, so
  // those changes skip the animation. On the full page the drawer only
  // exists below md; the History button is disabled mid-answer, and so is this.
  const rootRef = useRef<HTMLDivElement>(null);
  // On the full page the history sits beside the chat from md up; it can be
  // shut down to a bar of icons (open it again, new chat, search) to give
  // the conversation the width, and the choice is kept for next time.
  const [sidebarShut, setSidebarShutState] = useState(false);
  useEffect(() => {
    try {
      setSidebarShutState(window.localStorage.getItem(SIDEBAR_SHUT_KEY) === '1');
    } catch {
      // No storage: the sidebar just starts open.
    }
  }, []);
  const setSidebarShut = useCallback((shut: boolean) => {
    setSidebarShutState(shut);
    try {
      if (shut) window.localStorage.setItem(SIDEBAR_SHUT_KEY, '1');
      else window.localStorage.removeItem(SIDEBAR_SHUT_KEY);
    } catch {
      // Not remembered, then.
    }
  }, []);
  // It slides shut and open (.ask-sidebar, styles/admin.css): data-anim is
  // set only for the length of the move, and a close waits for it to end.
  const [sidebarAnim, setSidebarAnim] = useState<'in' | 'out' | null>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const toggleSidebar = useCallback(
    (shut: boolean) => {
      const moves = window.matchMedia(
        '(min-width: 48rem) and (prefers-reduced-motion: no-preference)'
      ).matches;
      if (!moves) {
        setSidebarAnim(null);
        setSidebarShut(shut);
      } else if (shut) {
        setSidebarAnim('out');
      } else {
        setSidebarShut(false);
        setSidebarAnim('in');
      }
    },
    [setSidebarShut]
  );
  const endSidebarAnim = useCallback(() => {
    setSidebarAnim((anim) => {
      if (anim === 'out') setSidebarShut(true);
      return null;
    });
  }, [setSidebarShut]);
  useEffect(() => {
    if (!sidebarAnim) return;
    // Longer than either animation: lets go of one whose end event never came.
    const timer = window.setTimeout(endSidebarAnim, 500);
    return () => window.clearTimeout(timer);
  }, [sidebarAnim, endSidebarAnim]);
  const historyPanelRef = useRef<HTMLDivElement>(null);
  const historyBackdropRef = useRef<HTMLButtonElement>(null);
  const historyDragging = useDrawerSwipe(rootRef, historyPanelRef, historyBackdropRef, {
    open: historyOpen,
    canOpen: () =>
      !busyRef.current && (docked || window.matchMedia('(max-width: 47.99rem)').matches),
    onOpenChange: (next) => {
      setHistoryAnim(null);
      setHistoryOpenState(next);
    },
  });
  useEffect(() => {
    if (!historyAnim) return;
    // Longer than either animation: lets go of one whose end event never came.
    const timer = window.setTimeout(() => setHistoryAnim(null), 500);
    return () => window.clearTimeout(timer);
  }, [historyAnim]);
  const [peekSlug, setPeekSlug] = useState<string | null>(null);
  // Words the link pointed at in that document (its ?mark=), highlighted in the peek.
  const [peekMarks, setPeekMarks] = useState<string[]>([]);
  const openPeek = useCallback((slug: string, href = '') => {
    setPeekMarks(marksOf(href.split('#')[0]?.split('?')[1] ?? ''));
    setPeekSlug(slug);
  }, []);
  const [actions, setActions] = useState<ActionView[]>([]);
  const [suggestions, setSuggestions] = useState<ConversationSuggestions>(NO_SUGGESTIONS);
  const [workingActionId, setWorkingActionId] = useState<string | null>(null);
  /** The routine that opened the conversation on screen, if one did. */
  const [routine, setRoutine] = useState<RoutineRunOrigin | null>(null);
  /** The task the conversation on screen belongs to, if it is one's. */
  const [task, setTask] = useState<TaskLink | null>(null);
  /** The email thread the conversation on screen is, if it is one. */
  const [emailThread, setEmailThread] = useState<EmailLink | null>(null);
  const [routineRequestOpen, setRoutineRequestOpen] = useState(false);
  /** The suggestion the next message is about ("Chat about this" on its card). */
  const [about, setAbout] = useState<ChatSeed | null>(null);
  const aboutRef = useRef<ChatSeed | null>(null);
  aboutRef.current = about;
  /** This conversation was sent a suggestion, so a turn in it may have revised one. */
  const mayRevise = useRef(false);
  /**
   * Suggestions from elsewhere in the queue that this conversation is about
   * or revised; their cards are read along with the ones it filed.
   */
  const aboutIdsRef = useRef<string[]>([]);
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
  const refreshActions = useCallback(async (sessionId: string | null, about?: string[]) => {
    actionsFor.current = sessionId;
    if (about) aboutIdsRef.current = [...new Set([...aboutIdsRef.current, ...about])];
    const params = new URLSearchParams();
    if (sessionId) params.set('sessionId', sessionId);
    if (aboutIdsRef.current.length > 0) params.set('about', aboutIdsRef.current.join(','));
    // A chat with no conversation yet and nothing attached has nothing to read.
    if (!sessionId && aboutIdsRef.current.length === 0) return;
    try {
      const res = await fetch(`${ACTIONS_URL}?${params}`);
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
    // One brought in from the queue is also on the page under the chat, and
    // one just applied may have changed what that page shows.
    if (aboutIdsRef.current.includes(next.id) || next.status === 'approved') {
      announceSuggestionsChanged();
    }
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

  // Words typed into the server-rendered box before the island hydrated are
  // in the textarea but not in state, and React hydrates in the background,
  // after Astro has marked the island done. The box is controlled, so the
  // next render would set it back to '' and the words would be lost. Take
  // them in before that render.
  useLayoutEffect(() => {
    const typed = composerRef.current?.value;
    if (!typed) return;
    setQuestion(typed.slice(0, MAX_QUESTION_LENGTH));
    resizeComposer();
  }, [resizeComposer]);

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
      // openPages: the person sent this turn from here, so a page the agent
      // opens for them (open_page) is opened in this window. Not on a turn
      // being replayed or followed: that would take them somewhere twice, or
      // take someone who only shares the conversation.
      options: { resume?: boolean; openPages?: boolean } = {}
    ): Promise<TurnOutcome> => {
      running.current = { localId: turnId, session: current, turnId: null };
      /** Which tool each call was, to know an open_page result when it lands. */
      const callTools = new Map<string, string>();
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
                  if (options.openPages) liveSpeech.current?.(turnId, event.text, 'writing');
                  patchTurn(turnId, { live: event.text, status: 'streaming' });
                  break;
                case 'message':
                  liveText = '';
                  // Narration before a tool call joins the trail; the final block is the answer.
                  if (options.openPages) {
                    const final = event.finishReason === 'stop' || event.finishReason === 'length';
                    liveSpeech.current?.(turnId, event.text, final ? 'final' : 'written');
                  }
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
                  for (const call of event.calls) callTools.set(call.callId, call.tool);
                  patchTurn(turnId, (t) => ({
                    live: '',
                    trail: trailWithCalls(t.trail, event.calls),
                  }));
                  break;
                case 'result':
                  patchTurn(turnId, (t) => ({ trail: trailWithResult(t.trail, event) }));
                  // The agent is showing them a page: go there, the chat beside it.
                  if (
                    options.openPages &&
                    event.status === 'completed' &&
                    callTools.get(event.callId) === OPEN_PAGE_TOOL
                  ) {
                    const opened = openedPageOf(event.output);
                    if (opened) {
                      // The full page goes, and the dock takes over: voice chat goes along.
                      const { on, muted } = voiceNow.current;
                      if (!docked && on) carryVoice({ muted, answering: true });
                      if (!requestPage(opened.url)) carryVoice(null);
                    }
                  }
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
    [patchTurn, refreshActions, recordStopped, docked]
  );

  // -- The queue ------------------------------------------------------------
  // Local state is what the chat shows; the server copy (per conversation) is
  // what survives leaving the page and what other tabs see. A message queued
  // before its conversation exists (the first answer's request still in
  // flight) is stored once it does.

  /** Local ids whose store request is in flight, so none is stored twice. */
  const storing = useRef(new Set<string>());
  /**
   * The server id each stored message was given, by its local id. Whoever
   * holds a message may have read it a render before it was stored: taken off
   * the queue by its local id alone, it stayed there under the other one and
   * was sent again.
   */
  const storedAs = useRef(new Map<string, string>());
  const currentId = useCallback((id: string) => storedAs.current.get(id) ?? id, []);
  /** Drop a message from the queue, whichever of its ids it is there under. */
  const dropQueued = useCallback(
    (id: string) => {
      const without = (list: QueuedMessage[]) =>
        list.filter((m) => currentId(m.id) !== currentId(id));
      // At once as well as on the next render: a store that answers in between
      // has to see that it is gone.
      queueRef.current = without(queueRef.current);
      setQueue(without);
    },
    [currentId]
  );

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
        storedAs.current.set(message.id, item.id);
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
      const id = currentId(message.id);
      dropQueued(id);
      if (isLocalId(id)) return true;
      try {
        const res = await fetch(`${QUEUE_URL}?id=${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        if (!res.ok) throw new Error(await readError(res));
        const { deleted } = (await res.json()) as { deleted: boolean };
        if (!deleted && conversationRef.current) void loadQueue(conversationRef.current);
        return deleted;
      } catch (error) {
        // Could not claim it: put it back rather than risk sending it twice,
        // and pause, so the queue does not retry in a loop.
        setQueue((prev) => [{ ...message, id }, ...prev]);
        setQueuePaused('failed');
        setNotice(
          `Could not send a queued message: ${error instanceof Error ? error.message : 'unknown error'}`
        );
        return false;
      }
    },
    [currentId, dropQueued, loadQueue]
  );

  // Which model answers, as chosen when a question goes out: one that waited
  // in the queue takes the choice at that moment.
  const [intelligence, setIntelligence] = useIntelligence();
  const intelligenceRef = useRef(intelligence);
  intelligenceRef.current = intelligence;
  // What this conversation may do (./ChatCapabilities): approvals and tools.
  const {
    caps: chatCaps,
    setCaps: setChatCaps,
    adopt: adoptChatCaps,
  } = useChatCapabilities(activeSessionId);
  const chatCapsRef = useRef(chatCaps);
  chatCapsRef.current = chatCaps;

  // Set the moment a question goes out and cleared when its answer ends.
  // `busy` says the same a render later, and in that gap the queue sent its
  // next message too: both streamed from the same place in the log, so the
  // second question showed the first one's answer.
  const asking = useRef(false);

  const ask = useCallback(
    async (raw: string, heard?: HeardAudio): Promise<TurnOutcome | null> => {
      const text = raw.trim();
      if (!text || busy || asking.current || openingSessionId) return null;
      asking.current = true;
      setBusy(true);
      setNotice(null);
      setQuestion('');
      noteTyping('');
      requestAnimationFrame(resizeComposer);
      stickToBottom.current = true;

      // The suggestion goes with this message only; the conversation keeps it from there.
      const sentAbout = aboutRef.current;
      if (sentAbout) {
        setAbout(null);
        mayRevise.current = true;
      }
      // So do the passages highlighted for it.
      const sentQuotes = quotesRef.current;
      if (sentQuotes.length > 0) setQuotes([]);
      // And the files attached to it.
      const sentFiles = takeFiles();

      const id = `local-${nextId.current++}`;
      setTurns((prev) => [
        ...prev,
        {
          id,
          question: text,
          ...(sentAbout ? { about: sentAbout.label, aboutIds: sentAbout.suggestionIds } : {}),
          ...(sentQuotes.length > 0 ? { quotes: sentQuotes } : {}),
          ...(sentFiles.length > 0
            ? {
                files: sentFiles.map((f) => ({
                  name: f.name,
                  ...('data' in f && f.mediaType.startsWith('image/') ? { preview: f.data } : {}),
                })),
              }
            : {}),
          ...(sharingRef.current?.role === 'collaborator' ? { sentBy: sharingRef.current.me } : {}),
          ...(heard ? { heard } : {}),
          answer: '',
          live: '',
          trail: [],
          trailOpen: false,
          status: 'pending',
        },
      ]);
      if (window.matchMedia('(prefers-reduced-motion: no-preference)').matches) setSentTurnId(id);

      try {
        // In a shared conversation somebody else may have written since this
        // browser last read the stream, so its position is asked for again.
        const prior =
          session.current && sharingRef.current
            ? { ...session.current, nextIndex: null }
            : session.current;
        const res = await fetch('/api/admin/knowledge-ask', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question: text,
            ...(sentAbout
              ? {
                  about: {
                    suggestionIds: sentAbout.suggestionIds,
                    artifactId: sentAbout.artifactId,
                    newsletterId: sentAbout.newsletterId,
                    journeyId: sentAbout.journeyId,
                  },
                }
              : {}),
            ...(sentQuotes.length > 0 ? { quotes: sentQuotes } : {}),
            ...(sentFiles.length > 0 ? { files: sentFiles } : {}),
            // The answer will be said aloud: it is asked for short and spoken.
            ...(speaksRepliesRef.current ? { voice: true } : {}),
            intelligence: intelligenceRef.current,
            capabilities: chatCapsRef.current,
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
        // A new chat's options go with the conversation its question made.
        if (!sameConversation) adoptChatCaps(conversationId);
        conversationRef.current = conversationId;
        setActiveSessionId(conversationId);
        if (!sameConversation) {
          actionsFor.current = conversationId;
          setActions([]);
          // The cards brought into this chat stay up while its first answer is written.
          setSuggestions((prev) => ({
            ...prev,
            items: prev.items.filter((s) => aboutIdsRef.current.includes(s.id)),
          }));
          setRoutine(null);
          setTask(null);
          setEmailThread(null);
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

        const outcome = await streamAnswer(id, current, { openPages: true });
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
        asking.current = false;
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
      takeFiles,
      noteTyping,
      adoptChatCaps,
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
      noteTyping('');
      requestAnimationFrame(resizeComposer);
      if (conversationRef.current) void storeQueued(message, conversationRef.current);
    },
    [resizeComposer, storeQueued, noteTyping]
  );

  const removeQueued = useCallback(
    (message: QueuedMessage) => {
      const id = currentId(message.id);
      dropQueued(id);
      setEditing((e) => (e && currentId(e.id) === id ? null : e));
      if (!isLocalId(id)) {
        void fetch(`${QUEUE_URL}?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      }
    },
    [currentId, dropQueued]
  );

  const saveQueuedEdit = useCallback(async () => {
    if (!editing) return;
    const text = editing.text.trim().slice(0, MAX_QUESTION_LENGTH);
    setEditing(null);
    if (!text) return;
    const id = currentId(editing.id);
    setQueue((prev) => prev.map((m) => (currentId(m.id) === id ? { ...m, text } : m)));
    if (isLocalId(id)) return;
    try {
      const res = await fetch(QUEUE_URL, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, text }),
      });
      // Sent or removed in another tab meanwhile: show the queue as it is.
      if (res.status === 404 && conversationRef.current) {
        setQueue((prev) => prev.filter((m) => m.id !== id));
        void loadQueue(conversationRef.current);
      }
    } catch {
      // This tab still sends the edited text.
    }
  }, [currentId, editing, loadQueue]);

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

  /** Return a message already taken off the queue to its front. */
  const putBack = useCallback(
    (message: QueuedMessage) => {
      const back: QueuedMessage = { id: `local-${nextId.current++}`, text: message.text };
      queueRef.current = [back, ...queueRef.current];
      setQueue(queueRef.current);
      if (conversationRef.current) void storeQueued(back, conversationRef.current, true);
    },
    [storeQueued]
  );

  /** Take a message off the queue and ask it, unless another question went out meanwhile. */
  const sendQueued = useCallback(
    async (message: QueuedMessage) => {
      if (!(await claimQueued(message))) return;
      if (asking.current) putBack(message);
      else void ask(message.text);
    },
    [ask, claimQueued, putBack]
  );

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
        await sendQueued(message);
        return;
      }
      if (!(await claimQueued(message))) return;
      try {
        const res = await fetch(ASK_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question: message.text,
            session: { id: turn.session.id, token: turn.session.token },
            turnPolicy: 'steer',
            capabilities: chatCapsRef.current,
          }),
        });
        if (res.status === 409) {
          putBack(message);
          return;
        }
        if (!res.ok) throw new Error(await readError(res));
        patchTurn(turn.localId, (t) => ({ steers: [...(t.steers ?? []), message.text] }));
      } catch (error) {
        putBack(message);
        setNotice(
          `Could not send it into the answer: ${error instanceof Error ? error.message : 'unknown error'}`
        );
      }
    },
    [busy, claimQueued, openingSessionId, patchTurn, putBack, sendQueued]
  );

  // Send the queue, one message per turn, oldest first, whenever no answer is
  // being written — unless it is paused after Stop or a failure.
  const draining = useRef(false);
  useEffect(() => {
    if (busy || asking.current || openingSessionId || queuePaused || draining.current) return;
    const next = queue[0];
    if (!next || storing.current.has(next.id)) return;
    draining.current = true;
    void (async () => {
      try {
        await sendQueued(next);
      } finally {
        draining.current = false;
      }
    })();
  }, [busy, openingSessionId, queue, queuePaused, sendQueued]);

  /** Whether leaving this conversation would drop queued messages not stored yet. */
  // -- Voice chat -------------------------------------------------------------
  // The microphone beside Send (useVoiceChat). What it hears is asked as a
  // typed question would be — queued when an answer is being written — and,
  // unless the person chose text only, each answer asked for this visit is
  // said aloud as it is written, a sentence at a time, so the voice starts
  // on the first while the rest is on its way (a line written before some
  // work is said too). A draft in the composer is left alone.
  // A spoken question keeps its recording for the visit, playable under it.
  // While the assistant works, the voice strip names what it is doing (the
  // trail's own words) and, with spoken replies on, says each new step.
  // Talking over the assistant interrupts it: the talking stops at once, and
  // an answer still being written is stopped so that what was said is asked
  // next. "Stop" or "never mind" said over it only stops it.
  const [spokenReplies, setSpokenReplies] = useState(true);
  useEffect(() => setSpokenReplies(readSpokenReplies()), []);
  const [speechSpeed, setSpeechSpeedState] = useState(1);
  useEffect(() => setSpeechSpeedState(readSpeechSpeed()), []);
  const setSpeechSpeed = (speed: number) => {
    setSpeechSpeedState(speed);
    writeSpeechSpeed(speed);
  };
  const [speechVoice] = useSpeechVoice();
  /** The assistant has begun its answer: the wait, and its cue, are over. */
  const [answerBegun, setAnswerBegun] = useState(false);
  /** The answer being said aloud, by its turn. */
  const [readingTurnId, setReadingTurnId] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const questionRef = useRef(question);
  questionRef.current = question;
  /** An answer was stopped by talking over it: the queue Stop paused carries straight on. */
  const interrupted = useRef(false);
  useEffect(() => {
    if (busy || !interrupted.current) return;
    interrupted.current = false;
    if (queuePaused === 'stopped') setQueuePaused(null);
  }, [busy, queuePaused]);
  const clipUrls = useRef<string[]>([]);
  useEffect(
    () => () => {
      for (const url of clipUrls.current) URL.revokeObjectURL(url);
    },
    []
  );
  const voice = useVoiceChat({
    hold: busy || openingSessionId !== null,
    cue: spokenReplies && !answerBegun,
    speed: speechSpeed,
    voice: speechVoice,
    onError: setVoiceError,
    onHeard: (heard, clip) => {
      const text = heard.slice(0, MAX_QUESTION_LENGTH);
      const draft = questionRef.current;
      setVoiceError(null);
      if (clip.interrupted && isStopPhrase(text)) {
        if (busyRef.current) void stop();
        return;
      }
      if (busyRef.current) {
        // Said over an answer being written: it goes next, and that answer makes way.
        enqueue(text);
        if (clip.interrupted) {
          interrupted.current = true;
          void stop();
        }
      } else {
        const url = URL.createObjectURL(clip.audio);
        clipUrls.current.push(url);
        void ask(text, { url, seconds: clip.seconds });
      }
      // Asking clears the composer, and the draft in it is not what was said.
      if (draft) setQuestion(draft);
    },
  });
  const voiceOn = voice.status !== 'off';
  // Clipped only while it folds and unfolds: open, the /command menu rises out of it.
  const composerFolding = useLinger(voiceOn);
  const { stop: stopVoice, speak: speakAnswer, speakStream, stopSpeaking, say } = voice;
  const toggleVoice = () => {
    setVoiceError(null);
    if (voiceOn) {
      stopVoice();
      // Back to typing: ready to type, except where that would bring up a keyboard.
      if (window.matchMedia('(hover: hover)').matches) {
        window.requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }));
      }
    } else void voice.start();
  };
  const voiceMuted = voice.muted;
  voiceNow.current = { on: voiceOn, muted: voiceMuted };
  const onVoiceChangeRef = useRef(onVoiceChange);
  onVoiceChangeRef.current = onVoiceChange;
  useEffect(() => {
    onVoiceChangeRef.current?.({ on: voiceOn, muted: voiceMuted });
  }, [voiceOn, voiceMuted]);
  /** Voice chat came here from another chat mid-answer: that answer is said here once it is done. */
  const answerOwed = useRef(false);
  const { start: startVoice, setMuted: muteVoice } = voice;
  useEffect(() => {
    if (!active) {
      stopVoice();
      return;
    }
    const carried = takeCarriedVoice();
    if (!carried) return;
    answerOwed.current = carried.answering;
    void startVoice().then(() => {
      if (carried.muted) muteVoice(true);
    });
  }, [active, startVoice, stopVoice, muteVoice]);
  useEffect(() => {
    if (!voiceControls) return;
    voiceControls.current = { setMuted: muteVoice, stop: stopVoice };
    return () => {
      voiceControls.current = null;
    };
  }, [voiceControls, muteVoice, stopVoice]);
  /** Say one answer, marking it as the one being said until it ends or is stopped. */
  const readAloud = useCallback(
    (turnId: string, answer: string) => {
      setVoiceError(null);
      setReadingTurnId(turnId);
      void speakAnswer(answer).finally(() =>
        setReadingTurnId((current) => (current === turnId ? null : current))
      );
    },
    [speakAnswer]
  );
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const speaksReplies = voiceOn && spokenReplies;
  const speaksRepliesRef = useRef(speaksReplies);
  speaksRepliesRef.current = speaksReplies;
  /** The answer being said as it is written: whose it is, and what of it has gone to the voice. */
  const saying = useRef<{ turnId: string; feed: SpeechFeed; stream: SpeechStream } | null>(null);
  liveSpeech.current = (turnId, text, block) => {
    if (!speaksRepliesRef.current) return;
    if (saying.current?.turnId !== turnId) {
      const stream = speakStream();
      if (!stream) return;
      saying.current = { turnId, feed: speechFeed(), stream };
      setVoiceError(null);
      setReadingTurnId(turnId);
      void stream.finished.finally(() =>
        setReadingTurnId((current) => (current === turnId ? null : current))
      );
    }
    const { feed, stream } = saying.current;
    stream.add(feed.take(text, block !== 'writing'));
    if (block === 'final') stream.end();
  };
  const answering = useRef(false);
  const lastStatus = turns[turns.length - 1]?.status;
  useEffect(() => {
    const finished = answering.current && !busy;
    answering.current = busy;
    // However the turn ended, nothing more of it is coming: what was held back of it goes now.
    if (finished && saying.current) {
      const { turnId, feed, stream } = saying.current;
      const ended = turnsRef.current[turnsRef.current.length - 1];
      if (ended?.id === turnId && ended.answer && !ended.stopped) {
        stream.add(feed.take(ended.answer, true));
      }
      stream.end();
    }
    // One owed may have finished before this chat had even loaded it.
    const owed = answerOwed.current && !busy && !openingSessionId && lastStatus === 'done';
    if ((!finished && !owed) || !speaksReplies) return;
    answerOwed.current = false;
    const last = turnsRef.current[turnsRef.current.length - 1];
    if (last?.status !== 'done' || last.stopped || !last.answer) return;
    // Said already, while it was being written.
    if (!owed && saying.current?.turnId === last.id) return;
    if (owed || isLocalId(last.id)) readAloud(last.id, last.answer);
  }, [busy, openingSessionId, lastStatus, speaksReplies, readAloud]);

  // What the assistant is doing right now, in the trail's words, while it works.
  const lastTurn = turns[turns.length - 1];
  const working =
    busy && lastTurn && (lastTurn.status === 'pending' || lastTurn.status === 'streaming');
  const activity = working ? liveActivityLabel(lastTurn.trail) : null;
  const begun = !!working && (lastTurn.live !== '' || lastTurn.answer !== '');
  useEffect(() => setAnswerBegun(begun), [begun]);
  // Each new step is said once ("Searching the web"); plain thinking has the cue.
  useEffect(() => {
    if (activity && activity !== 'Thinking' && speaksRepliesRef.current) say(activity);
  }, [activity, say]);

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
    setQuotes([]);
    clearFiles();
    mayRevise.current = false;
    aboutIdsRef.current = [];
    // The queue stays stored with the conversation it was typed in.
    setQueue([]);
    setQueuePaused(null);
    setEditing(null);
    session.current = null;
    conversationRef.current = null;
    setTurns([]);
    setActiveSessionId(null);
    playSwap();
    actionsFor.current = null;
    setActions([]);
    setSuggestions(NO_SUGGESTIONS);
    setRoutine(null);
    setTask(null);
    setEmailThread(null);
    setSharing(null);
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
    // Its card is drawn in the chat straight away, before anything is sent.
    void refreshActions(conversationRef.current, seed.suggestionIds);
    requestAnimationFrame(() => composerRef.current?.focus());
    return true;
  }, [docked, refreshActions]);
  // The launcher held down (PyreAgentDock): a new conversation, the one that
  // was open left in the history. An answer still being written is not
  // walked away from; the window opens on it and says so.
  const acceptNewChat = useCallback((): boolean => {
    if (docked && window.location.pathname === PYRE_AGENT_HREF) return false;
    if (!takeNewChatRequest()) return false;
    if (busyRef.current) {
      setNotice('Pyre Agent is still writing an answer. Start a new chat once it has finished.');
    } else {
      startNewRef.current();
    }
    return true;
  }, [docked]);
  useEffect(
    () =>
      onChatOpen(() => {
        if (!acceptNewChat()) void acceptSeed();
      }),
    [acceptNewChat, acceptSeed]
  );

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
              trailOpen: false,
              status: 'pending',
            },
          ]);
          token = stored.token;
          live = stored.sessionId;
          conversationId = stored.conversationId ?? stored.sessionId;
          reattach = { turnId, current: { id: live, token, nextIndex: null } };
          setRoutine(null);
          setTask(null);
          setEmailThread(null);
          setSharing(null);
        } else {
          if (!res.ok) throw new Error(await readError(res));
          const body = (await res.json()) as ConversationPayload;
          live = body.sessionId;
          conversationId = body.conversationId ?? body.sessionId;
          token = body.token ?? stored?.token ?? null;
          const loaded = body.turns.map(turnFromHistory);
          // Suggestions from the queue the agent revised here are read back with it.
          aboutIdsRef.current = loaded.flatMap((t) => suggestionIdsOf(t.trail));
          const last = body.turns[body.turns.length - 1];
          const lastTurn = loaded[loaded.length - 1];
          pause = lastTurn?.stopped ? 'stopped' : lastTurn?.status === 'error' ? 'failed' : null;
          setRoutine(body.routine ?? null);
          setTask(body.task ?? null);
          setEmailThread(body.email ?? null);
          setSharing(body.sharing ?? null);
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
              trailOpen: false,
              status: 'pending',
            });
            reattach = { turnId, current: { id: body.sessionId, token, nextIndex: null } };
          } else if (token && last?.status === 'pending' && !last.answer) {
            // Still being answered (or never finished): replay it live.
            const turnId = loaded[loaded.length - 1].id;
            loaded[loaded.length - 1] = {
              ...loaded[loaded.length - 1],
              trail: [],
              trailOpen: false,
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
              trailOpen: false,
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
        setQuotes([]);
        clearFiles();
        playSwap();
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
        setSettling(false);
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
    [
      patchTurn,
      refreshActions,
      streamAnswer,
      history.reload,
      syncParam,
      loadQueue,
      playSwap,
      clearFiles,
    ]
  );

  // -- A shared conversation, live ---------------------------------------------
  //
  // The log of a shared conversation broadcasts its changes (the migration's
  // pyre-chat:<conversation> topic). On one, the conversation is read again;
  // when its newest question is still being answered — somebody else's — the
  // chat attaches to that answer and streams it like one of its own. While
  // this browser is itself sending or streaming, changes are let pass: the
  // read after the answer catches up.
  const openingRef = useRef(false);
  openingRef.current = openingSessionId !== null;
  const syncSharedRef = useRef<(follow?: boolean) => Promise<void>>(async () => {});
  const syncShared = useCallback(
    async (follow = true) => {
      const conversationId = conversationRef.current;
      if (!conversationId || busyRef.current || openingRef.current) return;
      let body: ConversationPayload;
      try {
        const res = await fetch(`${HISTORY_URL}?sessionId=${encodeURIComponent(conversationId)}`);
        if (res.status === 404 && sharingRef.current?.role === 'collaborator') {
          setSharing(null);
          session.current = null;
          setNotice('This conversation is no longer shared with you.');
          return;
        }
        if (!res.ok) return;
        body = (await res.json()) as ConversationPayload;
      } catch {
        return;
      }
      if (conversationRef.current !== conversationId || busyRef.current || openingRef.current) {
        return;
      }
      setSharing(body.sharing ?? null);
      const loaded = body.turns.map(turnFromHistory);
      const last = body.turns[body.turns.length - 1];
      const token = body.token ?? session.current?.token ?? null;
      if (token) session.current = { id: body.sessionId, token, nextIndex: null };
      if (!(follow && token && last?.status === 'pending' && !last.answer)) {
        // Nothing new leaves what is on screen (open trails, scroll) alone.
        setTurns((prev) => {
          const was = prev[prev.length - 1];
          const now = loaded[loaded.length - 1];
          const same =
            prev.length === loaded.length &&
            was?.id === now?.id &&
            was?.status === now?.status &&
            was?.question === now?.question &&
            was?.answer === now?.answer;
          return same ? prev : loaded;
        });
        return;
      }
      const turnId = loaded[loaded.length - 1].id;
      loaded[loaded.length - 1] = {
        ...loaded[loaded.length - 1],
        trail: [],
        trailOpen: false,
        status: 'pending',
      };
      setTurns(loaded);
      stickToBottom.current = true;
      busyRef.current = true;
      setBusy(true);
      try {
        await streamAnswer(
          turnId,
          { id: body.sessionId, token, nextIndex: null },
          { resume: true }
        );
        void refreshActions(conversationId);
      } catch (error) {
        patchTurn(turnId, {
          status: 'error',
          error: error instanceof Error ? error.message : 'Could not follow the answer',
        });
      } finally {
        busyRef.current = false;
        setBusy(false);
        // Once more, without following: the question as it was logged, and
        // anything that changed while the answer was streaming.
        setTimeout(() => {
          void history.reload();
          void syncSharedRef.current(false);
        }, 800);
      }
    },
    [streamAnswer, refreshActions, patchTurn, history.reload]
  );
  syncSharedRef.current = syncShared;
  // The same channel carries Presence: each person in the conversation
  // announces whether they are typing, and the chat says who is. Typing is a
  // draft that changed in the last few seconds; sending or clearing ends it.
  const me = sharing?.me ?? '';
  const announce = useMemo<TypingPresence | null>(
    () => (isShared && me ? { email: me, typing: typing.on, at: typing.at } : null),
    [isShared, me, typing]
  );
  const realtime = useRealtimeSession();
  const sharedChannel = useChannel<TypingPresence>(
    realtime,
    isShared && activeSessionId ? chatTopic(activeSessionId) : null,
    { onChange: () => void syncShared(), announce }
  );
  const sharedLive = sharedChannel.live;
  const othersTyping = useOthersTyping(sharedChannel.presence, me);
  // Until the channel is up (or where Realtime is not configured), look every
  // few seconds instead.
  useEffect(() => {
    if (!isShared || !activeSessionId || sharedLive) return;
    const timer = window.setInterval(() => void syncSharedRef.current(), 6000);
    return () => window.clearInterval(timer);
  }, [isShared, activeSessionId, sharedLive]);

  const openConversation = useCallback(
    async (sessionId: string) => {
      if (busy || openingSessionId) return;
      setHistoryOpen(false);
      if (sessionId === activeSessionId) return;
      if (!confirmLeavingQueue()) return;
      await loadConversation(sessionId);
    },
    [activeSessionId, busy, openingSessionId, loadConversation, confirmLeavingQueue, setHistoryOpen]
  );

  // Coming back: reopen the conversation in the URL, else the one this
  // browser had open. A ?q= question (handled above) starts a new one instead.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    // Opened about a suggestion: that is the conversation, not the last one.
    if (peekSeed() && acceptSeed()) return setSettling(false);
    // Opened for a new conversation (the launcher held down): nothing is
    // restored, and the one that was open is no longer the open one.
    if (!(docked && window.location.pathname === PYRE_AGENT_HREF) && takeNewChatRequest()) {
      writeStored(null);
      return setSettling(false);
    }
    const params = new URLSearchParams(docked ? '' : initialSearch.current);
    if (params.get('q')?.trim()) return setSettling(false);
    const stored = readStored();
    const sessionId =
      params.get(CONVERSATION_PARAM)?.trim() || stored?.conversationId || stored?.sessionId;
    if (!sessionId) return setSettling(false);
    // loadConversation settles it once the turns are on screen.
    void loadConversation(sessionId, { stored, quiet: true });
  }, [loadConversation, docked, acceptSeed]);

  /**
   * Archive, unarchive or delete a conversation from the history. The list
   * changes at once and is read again afterwards either way; deleting the
   * conversation on screen starts a new one.
   */
  const changeConversation = async (sessionId: string, action: ConversationAction) => {
    const onScreen = sessionId === activeSessionId;
    if (onScreen && busy) return;
    // One somebody shared with them is not theirs to archive or delete:
    // deleting it leaves it.
    if (conversations.find((c) => c.sessionId === sessionId)?.sharedBy) {
      if (action !== 'delete') {
        setNotice('Only its owner can archive a shared conversation. Delete it to leave it.');
        return;
      }
      if (!window.confirm('Leave this shared conversation? It goes from your history.')) return;
      try {
        await sendJson(HISTORY_URL, 'POST', { sessionId, action: 'leave' });
        if (onScreen) startNew();
      } catch (error) {
        setNotice(
          `Could not leave the conversation: ${error instanceof Error ? error.message : 'unknown error'}`
        );
      } finally {
        void history.reload();
      }
      return;
    }
    if (
      action === 'delete' &&
      !window.confirm('Delete this conversation? It will be gone from your history for good.')
    ) {
      return;
    }
    history.setData((prev) =>
      prev
        ? {
            conversations:
              action === 'delete'
                ? prev.conversations.filter((c) => c.sessionId !== sessionId)
                : prev.conversations.map((c) =>
                    c.sessionId === sessionId
                      ? // Archiving unpins it, as the route does.
                        { ...c, archived: action === 'archive', pinned: false }
                      : c
                  ),
          }
        : prev
    );
    try {
      await sendJson(HISTORY_URL, 'POST', { sessionId, action });
      if (action === 'delete' && onScreen) startNew();
    } catch (error) {
      setNotice(
        `Could not ${action} the conversation: ${error instanceof Error ? error.message : 'unknown error'}`
      );
    } finally {
      void history.reload();
    }
  };

  /**
   * Pin a conversation to the top of this person's own list, or unpin it.
   * Theirs to do on a shared one too, and while an answer is being written.
   */
  const pinConversation = async (sessionId: string, pinned: boolean) => {
    history.setData((prev) =>
      prev
        ? {
            conversations: prev.conversations.map((c) =>
              c.sessionId === sessionId ? { ...c, pinned } : c
            ),
          }
        : prev
    );
    try {
      await sendJson(HISTORY_URL, 'POST', { sessionId, action: pinned ? 'pin' : 'unpin' });
    } catch (error) {
      setNotice(
        `Could not ${pinned ? 'pin' : 'unpin'} the conversation: ${error instanceof Error ? error.message : 'unknown error'}`
      );
    } finally {
      void history.reload();
    }
  };

  // The open conversation's name, for the top bar: the routine's for a
  // routine, otherwise its title in the history — the written one once it
  // exists, the first question until then.
  const activeConversation = activeSessionId
    ? conversations.find((c) => c.sessionId === activeSessionId)
    : undefined;
  const activeTitle = activeConversation
    ? (activeConversation.routine?.title ?? activeConversation.title)
    : (routine?.title ?? null);
  // No title to show yet: the chat has not settled, or the open conversation
  // is waiting on the history list that names it.
  const titlePending =
    settling || (activeSessionId !== null && !activeTitle && history.loading && !history.data);

  // A conversation gets its written title the first time it is open, idle
  // and listed without one: just after its first answer, or when an older
  // one is reopened. Asked once per conversation per visit; a failure (no
  // model reachable) just leaves the first question standing.
  const titleAsked = useRef(new Set<string>());
  /** The ones the person named themselves this visit. */
  const titleTyped = useRef(new Set<string>());
  const untitled =
    !busy &&
    activeConversation &&
    !activeConversation.titled &&
    !activeConversation.routine &&
    !activeConversation.sharedBy
      ? activeConversation.sessionId
      : null;
  const setHistoryData = history.setData;
  useEffect(() => {
    if (!untitled || titleAsked.current.has(untitled)) return;
    titleAsked.current.add(untitled);
    sendJson<{ title: string }>(HISTORY_URL, 'POST', { sessionId: untitled, action: 'title' })
      .then(({ title }) => {
        // Renamed while it was being written: the person's name stands.
        if (titleTyped.current.has(untitled)) return;
        setHistoryData((prev) =>
          prev
            ? {
                conversations: prev.conversations.map((c) =>
                  c.sessionId === untitled ? { ...c, title, titled: true } : c
                ),
              }
            : prev
        );
      })
      .catch(() => undefined);
  }, [untitled, setHistoryData]);

  /** The person's own name for the open conversation, from the top bar. */
  const renameConversation = (typed: string) => {
    const id = activeConversation?.sessionId;
    const title = cleanTypedTitle(typed);
    if (!id || !title || title === activeConversation?.title) return;
    titleAsked.current.add(id);
    titleTyped.current.add(id);
    history.setData((prev) =>
      prev
        ? {
            conversations: prev.conversations.map((c) =>
              c.sessionId === id ? { ...c, title, titled: true } : c
            ),
          }
        : prev
    );
    sendJson(HISTORY_URL, 'POST', { sessionId: id, action: 'rename', title }).catch((error) => {
      setNotice(
        `Could not rename the conversation: ${error instanceof Error ? error.message : 'unknown error'}`
      );
      void history.reload();
    });
  };

  const historyPanel = (onClose?: () => void) => (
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
      onClose={onClose}
      onArchive={(id, archived) => void changeConversation(id, archived ? 'archive' : 'unarchive')}
      onDelete={(id) => void changeConversation(id, 'delete')}
      onPin={(id, pinned) => void pinConversation(id, pinned)}
    />
  );

  // Files dropped anywhere on the chat are attached, like ones picked or pasted.
  const fileDrop = useFileDrop({
    disabled: openingSessionId !== null || readingFiles,
    onFiles: (dropped) => {
      void addFiles(dropped);
      if (!voiceOn) composerRef.current?.focus();
    },
  });
  const canSend = !busy && !openingSessionId && !readingFiles && question.trim().length > 0;
  /** Whose question it is, when it is somebody else's in a shared conversation. */
  const senderOf = (turn: Turn): string | null => {
    const sender = turn.sentBy ?? sharing?.owner;
    return sharing && sender && sender !== sharing.me ? personLabel(sender, people) : null;
  };
  const canQueue = busy && question.trim().length > 0;
  // Saved prompts: typing /name in the composer lists them, and picking one
  // (or sending its exact name) asks its request, queued like any other
  // message when an answer is still being written.
  const slash = slashQuery(question);
  const slashMatches = slash !== null ? matchPrompts(saved.prompts, slash) : [];
  const runSaved = (prompt: SavedPrompt) => {
    if (openingSessionId) return;
    saved.markUsed(prompt.id);
    setSlashIndex(0);
    if (busy) enqueue(prompt.prompt);
    else void ask(prompt.prompt);
  };
  const submit = () => {
    const named = slash ? saved.prompts.find((p) => p.command === slash) : undefined;
    if (named) runSaved(named);
    else if (busy) enqueue(question);
    else void ask(question);
  };

  // Each proposal and suggestion sits under the answer whose trail made it.
  const actionsByTurn = placeByTurn(turns, actions, proposalIdsOf);
  const artifactIdsByTurn = artifactsByTurn(turns);
  // On the full page an opened artifact sits beside the chat (from lg up).
  const [besideId, setBesideId] = useState<string | null>(null);
  useEffect(() => (docked ? undefined : claimArtifactSplit(setBesideId)), [docked]);
  // A change the agent just made reaches the artifact wherever it is open.
  useArtifactChanges(turns);
  const waitingAbout = about?.suggestionIds ?? [];
  const suggestionsByTurn = suggestionsByTurnOf(turns, suggestions.items, waitingAbout);
  const waitingSuggestions = suggestions.items.filter((s) => waitingAbout.includes(s.id));
  const draftsByTurn = draftWeeksByTurn(turns);
  const appliedCount = actions.filter((a) => a.status === 'applied').length;
  const examples = hasBoards ? [...BOARD_EXAMPLES, ...EXAMPLES.slice(0, 2)] : EXAMPLES;

  return (
    <div
      ref={rootRef}
      className={`relative flex min-h-0 flex-1 ${docked ? '' : 'gap-4'}`}
      {...fileDrop.handlers}
    >
      {fileDrop.over && <DropFilesHere />}
      {!docked && (
        <aside
          ref={sidebarRef}
          data-anim={sidebarAnim ?? undefined}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) endSidebarAnim();
          }}
          className={`ask-sidebar hidden shrink-0 overflow-hidden rounded border border-white/10 bg-white/[0.03] md:flex ${
            sidebarShut ? 'w-12' : 'w-64'
          }`}
        >
          {sidebarShut ? (
            // Shut: a bar of icons, each a way back into what the sidebar holds.
            <div className="flex w-full flex-col items-center gap-2 py-3">
              <button
                type="button"
                aria-label="Open history"
                title="Open history"
                className={railButtonClass}
                onClick={() => toggleSidebar(false)}
              >
                <SidebarIcon />
              </button>
              <button
                type="button"
                aria-label="New chat"
                title="New chat"
                className={railButtonClass}
                onClick={startNew}
                disabled={busy}
              >
                <PlusIcon />
              </button>
              <button
                type="button"
                aria-label="Search conversations"
                title="Search conversations"
                className={railButtonClass}
                onClick={() => {
                  toggleSidebar(false);
                  // The field exists once the open sidebar has rendered.
                  window.setTimeout(
                    () =>
                      sidebarRef.current
                        ?.querySelector<HTMLInputElement>('input[type="search"]')
                        ?.focus(),
                    0
                  );
                }}
              >
                <SearchIcon />
              </button>
            </div>
          ) : (
            // Its own fixed width, so the list does not reflow as the sidebar narrows.
            <div inert={sidebarAnim === 'out'} className="flex w-64 shrink-0 flex-col">
              {historyPanel(() => toggleSidebar(true))}
            </div>
          )}
        </aside>
      )}

      {(historyOpen || historyAnim === 'out' || historyDragging) && (
        <div
          className={`ask-history ${docked ? 'absolute inset-0 z-10 overflow-hidden' : 'fixed inset-0 z-50 md:hidden'}`}
          role="dialog"
          aria-label="Previous conversations"
          data-anim={historyAnim ?? undefined}
          inert={!historyOpen && !historyDragging}
        >
          <button
            type="button"
            ref={historyBackdropRef}
            className="ask-history-backdrop absolute inset-0 bg-black/60"
            aria-label="Close history"
            onClick={() => setHistoryOpen(false)}
          />
          <div
            ref={historyPanelRef}
            className="ask-history-panel absolute inset-y-0 left-0 flex w-80 max-w-[85%] flex-col border-r border-white/10 bg-[var(--pyre-black)] shadow-lg"
            onAnimationEnd={(event) => {
              if (event.target === event.currentTarget) setHistoryAnim(null);
            }}
          >
            <div className="min-h-0 flex-1">{historyPanel(() => setHistoryOpen(false))}</div>
          </div>
        </div>
      )}

      <section
        className={`flex min-h-0 min-w-0 flex-1 flex-col ${
          docked ? '' : 'rounded border border-white/10 bg-white/[0.03]'
        }`}
      >
        <div
          data-chat-toolbar
          className={`flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-3 py-2 ${
            // On the wide full page the bar is only the conversation's title:
            // the history is beside the chat, so a new chat has no bar at all.
            docked
              ? 'pt-[max(0.5rem,env(safe-area-inset-top))] md:pt-2'
              : activeTitle || titlePending
                ? ''
                : 'md:hidden'
          }`}
        >
          <button
            type="button"
            aria-label="History"
            title="History"
            className={`rounded border border-white/10 bg-white/5 p-1.5 text-white/70 transition-colors hover:border-white/30 hover:text-white disabled:opacity-40 ${
              docked ? '' : 'md:hidden'
            }`}
            onClick={() => setHistoryOpen(true)}
            disabled={busy}
          >
            <SidebarIcon />
          </button>
          {titlePending ? (
            <span
              aria-hidden="true"
              data-testid="title-skeleton"
              className="h-4 min-w-0 max-w-56 flex-1 rounded bg-white/10 motion-safe:animate-pulse"
            />
          ) : (
            <>
              <ConversationMarks
                routine={!!(activeConversation?.routine ?? routine)}
                task={activeConversation?.task ?? task}
                email={activeConversation?.email ?? emailThread}
                sharedBy={activeConversation?.sharedBy}
                sharedWith={activeConversation?.sharedWith}
              />
              <ConversationTitle
                key={activeSessionId ?? 'new'}
                title={activeTitle}
                editable={
                  !!activeConversation &&
                  !activeConversation.routine &&
                  !activeConversation.sharedBy
                }
                onRename={renameConversation}
              />
            </>
          )}
          {activeSessionId && activeConversation && !settling && (
            <ShareConversation
              sessionId={activeSessionId}
              sharing={sharing ?? { role: 'owner', owner: '', with: [], me: '' }}
              people={people}
              onChange={(sharedWith) => {
                setSharing((prev) => ({
                  ...(prev ?? { role: 'owner', owner: '', me: '' }),
                  with: sharedWith,
                }));
                void history.reload();
                // Who is in it, as the route has it (the caller's own email too).
                void syncSharedRef.current(false);
              }}
              onLeft={() => {
                startNew();
                void history.reload();
              }}
            />
          )}
          {toolbarEnd && <div className="flex shrink-0 items-center gap-2">{toolbarEnd}</div>}
        </div>

        {/* Everything in the conversation wraps inside it: a web address or any
            other unbroken run of text breaks where it must. Tables keep whole
            words, and scroll sideways on their own when they are too wide. */}
        <div
          ref={scrollRef}
          onScroll={onScroll}
          data-anim={swapping ? 'in' : undefined}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) setSwapping(false);
          }}
          className={`ask-conversation min-h-0 flex-1 overflow-y-auto wrap-anywhere [&_table]:wrap-break-word px-3 py-4 motion-safe:transition-opacity motion-safe:duration-150 ${
            openingSessionId !== null && !settling ? 'motion-safe:opacity-0' : ''
          } ${docked ? '' : 'sm:px-5'}`}
        >
          {notice && <ErrorBanner className="mb-4">{notice}</ErrorBanner>}

          {settling && turns.length === 0 ? (
            <ConversationSkeleton />
          ) : turns.length === 0 && waitingSuggestions.length === 0 ? (
            <div className="flex h-full flex-col justify-center">
              <div className="mx-auto w-full max-w-2xl">
                <h2 className="mb-2 text-center font-mono text-xs uppercase tracking-wide text-[var(--pyre-gold)]">
                  Try asking
                </h2>
                <ul className={`grid gap-2 ${docked ? '' : 'sm:grid-cols-2'}`}>
                  {saved.prompts.slice(0, MAX_OFFERED_PROMPTS).map((prompt) => (
                    <li key={prompt.id}>
                      <button
                        type="button"
                        className="w-full rounded border border-[var(--pyre-gold)]/30 bg-white/5 px-4 py-3 text-left text-sm text-[var(--pyre-creme)] transition-colors hover:border-[var(--pyre-gold)]/60 disabled:opacity-40"
                        disabled={busy || openingSessionId !== null}
                        onClick={() => runSaved(prompt)}
                      >
                        <span className="block font-mono text-xs text-[var(--pyre-gold)]">
                          /{prompt.command}
                        </span>
                        <span className="line-clamp-2">{prompt.prompt}</span>
                      </button>
                    </li>
                  ))}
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
              {(task ?? activeConversation?.task) && (
                <TaskBanner task={(task ?? activeConversation?.task) as TaskLink} />
              )}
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
                    {/* biome-ignore lint/a11y/noStaticElementInteractions: a right click only reveals the icons hover already shows */}
                    <div
                      className="group/prompt flex flex-col items-end"
                      onContextMenu={(e) => {
                        // A right click on the question holds its icons open. With
                        // text selected the browser's own menu (Copy) is left alone.
                        if (window.getSelection()?.toString()) return;
                        e.preventDefault();
                        setPromptMenuFor((id) => (id === turn.id ? null : turn.id));
                      }}
                    >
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
                          {(turn.quotes ?? []).map((quote, i) => (
                            <p
                              // biome-ignore lint/suspicious/noArrayIndexKey: quotes are positional
                              key={i}
                              className="mb-1 line-clamp-3 max-w-[85%] border-l-2 border-[var(--pyre-gold)]/40 pl-2 text-xs italic text-white/50"
                            >
                              {quote}
                            </p>
                          ))}
                          {isShared && senderOf(turn) && (
                            <p className="mb-1 max-w-[85%] truncate font-mono text-[10px] text-sky-300/80">
                              {senderOf(turn)}
                            </p>
                          )}
                          <SentFiles files={turn.files ?? []} sessionId={activeSessionId} />
                          {turn.about && (
                            <p className="mb-1 max-w-[85%] truncate font-mono text-[10px] text-white/50">
                              <span className="uppercase tracking-wide text-[var(--pyre-gold)]/80">
                                About
                              </span>{' '}
                              {turn.about}
                            </p>
                          )}
                          <p
                            data-anim={turn.id === sentTurnId ? 'sent' : undefined}
                            onAnimationEnd={() => setSentTurnId(null)}
                            className="ask-bubble max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm border border-[var(--pyre-gold)]/40 bg-[var(--pyre-gold)]/10 px-4 py-2 text-sm text-[var(--pyre-creme)]"
                          >
                            {turn.question}
                          </p>
                          {turn.heard && <HeardClipPlayer clip={turn.heard} />}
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
                      {!(routine && index === 0) && (
                        <PromptActions
                          question={turn.question}
                          canSave={turn.status === 'done' && !turn.stopped}
                          savedCommand={
                            saved.prompts.find((p) => p.prompt === turn.question)?.command ?? null
                          }
                          onSave={saved.save}
                          revealed={promptMenuFor === turn.id}
                        />
                      )}
                    </div>
                    <div className="flex justify-start">
                      <div className="w-full min-w-0">
                        {turn.fresh && (
                          <p className="mb-2 text-xs text-white/40">
                            The earlier session had ended and the conversation could not be carried
                            over, so this answer starts fresh.
                          </p>
                        )}
                        <AskTrail
                          steps={turn.trail}
                          live={turn.status === 'pending' || turn.status === 'streaming'}
                          writing={turn.live !== '' || turn.answer !== ''}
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
                            {(() => {
                              const split = splitSources(relativizeDashboardLinks(turn.answer));
                              return (
                                <>
                                  <SopMarkdown
                                    content={split.body}
                                    onSopLink={openPeek}
                                    remoteImages={false}
                                  />
                                  <AnswerSources
                                    sources={split.sources}
                                    links={split.links}
                                    onSopLink={openPeek}
                                  />
                                </>
                              );
                            })()}
                          </div>
                        ) : turn.live ? (
                          <div className="text-sm">
                            {(() => {
                              const split = splitSources(relativizeDashboardLinks(turn.live));
                              return (
                                <>
                                  <SopMarkdown
                                    content={split.body}
                                    onSopLink={openPeek}
                                    remoteImages={false}
                                    streaming
                                  />
                                  <AnswerSources
                                    sources={split.sources}
                                    links={split.links}
                                    onSopLink={openPeek}
                                  />
                                </>
                              );
                            })()}
                          </div>
                        ) : // Still working: the trail line above says what it is doing.
                        null}
                        {turn.stopped && turn.status === 'done' && (
                          <p className="mt-2 font-mono text-[10px] uppercase tracking-wide text-white/45">
                            Stopped
                          </p>
                        )}
                        {turn.status === 'done' && turn.answer && (
                          <ReplyActions
                            markdown={turn.answer}
                            reading={voice.speaking && readingTurnId === turn.id}
                            speed={speechSpeed}
                            onRead={() => readAloud(turn.id, turn.answer)}
                            onStop={stopSpeaking}
                            onSpeedChange={setSpeechSpeed}
                          />
                        )}
                        {(draftsByTurn.get(turn.id) ?? []).map((week) => (
                          <ScheduleDraftWatch
                            key={week}
                            weekStart={week}
                            refreshKey={appliedCount}
                          />
                        ))}
                        <AgentArtifacts ids={artifactIdsByTurn.get(turn.id) ?? []} />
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
              {/* Brought in with "Chat about this" and not sent yet: the card
                  itself, so it can be read, edited or decided right here. */}
              {waitingSuggestions.length > 0 && (
                <div className="mx-auto mt-5 max-w-3xl">
                  <AgentSuggestions
                    suggestions={waitingSuggestions}
                    context={suggestions}
                    onChange={updateSuggestion}
                  />
                </div>
              )}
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
                      {editing && currentId(editing.id) === currentId(message.id) ? (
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
                        <p className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere text-sm leading-6 text-white/75">
                          {message.text}
                        </p>
                      )}
                      <div className="flex shrink-0 gap-1">
                        {editing && currentId(editing.id) === currentId(message.id) ? (
                          <button
                            type="button"
                            aria-label="Save"
                            title="Save the edit"
                            className={queueButtonClass}
                            onClick={() => void saveQueuedEdit()}
                          >
                            <CheckIcon className="h-3.5 w-3.5" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            aria-label="Edit"
                            title="Edit this message"
                            className={queueButtonClass}
                            onClick={() => setEditing({ id: message.id, text: message.text })}
                          >
                            <EditIcon className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label="Remove"
                          title="Remove from the queue"
                          className={queueButtonClass}
                          onClick={() => removeQueued(message)}
                        >
                          <TrashIcon className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label="Send now"
                          className={queueButtonClass}
                          title={
                            busy
                              ? 'Send now: goes into the answer being written, so it is taken into account'
                              : 'Send now'
                          }
                          disabled={busy ? !stoppable : openingSessionId !== null}
                          onClick={() => void sendNow(message)}
                        >
                          <SendIcon className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            )}
            {quotes.map((quote, i) => (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: quotes are positional
                key={i}
                className="mb-2 flex items-center gap-2 rounded border border-white/15 bg-white/5 px-2.5 py-1.5"
              >
                <span className="shrink-0 text-[var(--pyre-gold)]">
                  <QuoteIcon className="h-3.5 w-3.5" />
                  <span className="sr-only">Quote</span>
                </span>
                <span className="min-w-0 flex-1 truncate text-xs italic text-white/80">
                  {quote}
                </span>
                <button
                  type="button"
                  className="shrink-0 text-white/40 hover:text-white"
                  aria-label="Remove this quote from the message"
                  title="Remove this quote"
                  onClick={() => setQuotes((prev) => prev.filter((_, j) => j !== i))}
                >
                  <CloseIcon className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            {othersTyping.length > 0 && (
              <p
                role="status"
                className="mb-2 flex items-center gap-2 text-xs text-sky-300/80"
                data-testid="typing-indicator"
              >
                <span aria-hidden="true" className="flex gap-0.5">
                  {[0, 1, 2].map((n) => (
                    <span
                      key={n}
                      className="h-1 w-1 rounded-full bg-current motion-safe:animate-pulse"
                      style={{ animationDelay: `${n * 200}ms` }}
                    />
                  ))}
                </span>
                {typingLabel(othersTyping.map((email) => personLabel(email, people)))}
              </p>
            )}
            <PendingFiles files={pendingFiles} onRemove={removeFile} />
            {filesError && (
              <p role="alert" className="mb-2 text-xs text-[var(--pyre-red)]">
                {filesError}
              </p>
            )}
            {about && (
              <div className="mb-2 flex items-center gap-2 rounded border border-[var(--pyre-gold)]/30 bg-[var(--pyre-gold)]/10 px-2.5 py-1.5">
                <span className="shrink-0 font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]">
                  About
                </span>
                <span className="min-w-0 flex-1 truncate text-xs text-white/80">{about.label}</span>
                <button
                  type="button"
                  className="shrink-0 text-white/40 hover:text-white"
                  aria-label={`Remove the ${aboutNoun(about)} from this message`}
                  title={`Remove the ${aboutNoun(about)}`}
                  onClick={() => setAbout(null)}
                >
                  <CloseIcon className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            <VoicePanel
              status={voice.status}
              activity={activity}
              heard={voice.heard}
              spoken={spokenReplies}
              muted={voice.muted}
              onMutedChange={voice.setMuted}
              pushing={voice.pushing}
              onPushToTalk={voice.pushToTalk}
              notice={voice.notice}
              attach={
                <>
                  <ChatOptionsMenu
                    caps={chatCaps}
                    onChange={setChatCaps}
                    filesDisabled={openingSessionId !== null || readingFiles}
                    onPickFiles={(picked) => void addFiles(picked)}
                  />
                  <IntelligencePicker intelligence={intelligence} onChange={setIntelligence} />
                </>
              }
              onSpokenChange={(spoken) => {
                setSpokenReplies(spoken);
                writeSpokenReplies(spoken);
                if (!spoken) stopSpeaking();
              }}
              onStopSpeaking={stopSpeaking}
              onStopAnswer={busy && stoppable && !stopping ? () => void stop() : null}
              onExit={toggleVoice}
            />
            {voiceError && (
              <p role="alert" className="mb-2 text-xs text-[var(--pyre-red)]">
                {voiceError}
              </p>
            )}
            {/* The text box folds away while voice chat is on; VoicePanel opens in its place. */}
            <div
              inert={voiceOn}
              data-testid="text-composer"
              className={`grid transition-[grid-template-rows,opacity,visibility] duration-300 ease-out motion-reduce:transition-none ${
                voiceOn ? 'invisible grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'
              }`}
            >
              <div
                className={composerFolding ? 'min-h-0 min-w-0 overflow-hidden' : 'min-h-0 min-w-0'}
              >
                <label htmlFor={docked ? 'ask-question-dock' : 'ask-question'} className="sr-only">
                  Your question
                </label>
                <div className="relative flex items-end gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 transition-colors focus-within:border-white/30">
                  {slash !== null && (
                    <SlashMenu
                      matches={slashMatches}
                      hasAny={saved.prompts.length > 0}
                      activeIndex={Math.min(slashIndex, Math.max(0, slashMatches.length - 1))}
                      onHover={setSlashIndex}
                      onRun={runSaved}
                      onDelete={(prompt) => {
                        if (window.confirm(`Delete /${prompt.command}?`))
                          void saved.remove(prompt.id);
                      }}
                    />
                  )}
                  <ChatOptionsMenu
                    caps={chatCaps}
                    onChange={setChatCaps}
                    disabled={openingSessionId !== null}
                    filesDisabled={readingFiles}
                    onPickFiles={(picked) => void addFiles(picked)}
                  />
                  <textarea
                    id={docked ? 'ask-question-dock' : 'ask-question'}
                    ref={composerRef}
                    className="max-h-40 min-h-[1.5rem] min-w-0 flex-1 resize-none bg-transparent text-sm leading-6 text-[var(--pyre-creme)] placeholder-white/30 focus:outline-none"
                    rows={1}
                    placeholder={
                      about
                        ? 'What should change, or what do you want to know?'
                        : busy
                          ? 'Queue a follow-up…'
                          : turns.length > 0
                            ? 'Ask a follow-up…'
                            : 'What can I help you with?'
                    }
                    value={question}
                    maxLength={MAX_QUESTION_LENGTH}
                    disabled={openingSessionId !== null}
                    onChange={(e) => {
                      setQuestion(e.target.value);
                      noteTyping(e.target.value);
                      resizeComposer();
                    }}
                    onPaste={(e) => {
                      // A pasted screenshot or file is attached; pasted text is typed.
                      const pasted = Array.from(e.clipboardData.files);
                      if (pasted.length === 0) return;
                      e.preventDefault();
                      void addFiles(pasted);
                    }}
                    onKeyDown={(e) => {
                      if (slash !== null && slashMatches.length > 0) {
                        const picked = Math.min(slashIndex, slashMatches.length - 1);
                        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                          e.preventDefault();
                          const step = e.key === 'ArrowDown' ? 1 : slashMatches.length - 1;
                          setSlashIndex((picked + step) % slashMatches.length);
                          return;
                        }
                        if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                          e.preventDefault();
                          runSaved(slashMatches[picked]);
                          return;
                        }
                      }
                      if (slash !== null && e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        setQuestion('');
                        return;
                      }
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        submit();
                      }
                    }}
                  />
                  <IntelligencePicker
                    intelligence={intelligence}
                    disabled={openingSessionId !== null}
                    onChange={setIntelligence}
                  />
                  <VoiceButton
                    status={voice.status}
                    disabled={openingSessionId !== null}
                    onToggle={toggleVoice}
                  />
                  {busy ? (
                    <>
                      {canQueue && (
                        <button
                          type="submit"
                          aria-label="Queue"
                          title="Queue: sends when this answer finishes"
                          className="shrink-0 rounded-lg border border-white/15 bg-white/5 p-1.5 text-white/75 transition-colors hover:border-white/40 hover:text-white"
                        >
                          <QueueIcon />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={stopping ? 'Stopping…' : 'Stop'}
                        className="shrink-0 rounded-lg border border-[var(--pyre-red)]/50 bg-[var(--pyre-red)]/10 p-1.5 text-[var(--pyre-red)] transition-colors hover:border-[var(--pyre-red)] disabled:opacity-40"
                        title={stopping ? 'Stopping…' : `Stop: ${STOP_TOOLTIP}`}
                        disabled={!stoppable || stopping}
                        onClick={() => void stop()}
                      >
                        <StopIcon
                          className={stopping ? 'h-4 w-4 motion-safe:animate-pulse' : 'h-4 w-4'}
                        />
                      </button>
                    </>
                  ) : (
                    <button
                      type="submit"
                      aria-label="Send"
                      title="Send"
                      className="shrink-0 rounded-lg border border-[var(--pyre-gold)]/50 bg-[var(--pyre-gold)]/10 p-1.5 text-[var(--pyre-gold)] transition-colors hover:border-[var(--pyre-gold)] disabled:opacity-40"
                      disabled={!canSend}
                    >
                      <SendIcon />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </form>
      </section>

      {!docked && besideId && (
        <ArtifactBeside key={besideId} id={besideId} onClose={() => setBesideId(null)} />
      )}
      <QuoteButton containerRef={scrollRef} onQuote={addQuote} />
      {peekSlug && (
        <SopPeekModal slug={peekSlug} marks={peekMarks} onClose={() => setPeekSlug(null)} />
      )}
    </div>
  );
}
