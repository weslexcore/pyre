// A staff member's own conversation history with the knowledge assistant,
// as the Ask page's sidebar shows it. The rows come from the assistant's
// audit log (public.knowledge_queries, written by pyre-agents): one row per
// question, keyed by the Eve session it was asked in, so a conversation is
// simply every row sharing a session id. Client-bundle-safe (types + pure
// helpers); the reads live in /api/admin/knowledge-history.

import type { SentFile } from './files';
import type { TrailStep } from './trail';

/**
 * The routine a conversation was opened by, when a saved routine ran it
 * rather than a person asking (lib/pyre-agent/routines).
 */
export interface RoutineOrigin {
  /** Null once the routine has been deleted. */
  routineId: string | null;
  title: string;
}

/** The same, for an open conversation: when it ran, how, and on what schedule. */
export interface RoutineRunOrigin extends RoutineOrigin {
  trigger: 'scheduled' | 'manual';
  ranAt: string;
  /** "Mondays at 8am"; null once the routine is gone. */
  schedule: string | null;
  /** False while the routine is paused (or gone). */
  enabled: boolean;
  /** The saved request, while the routine exists — shown until its first turn is logged. */
  prompt: string | null;
}

/** The task a conversation belongs to: the one whose comments named the agent into it. */
export interface TaskLink {
  cardId: string;
  title: string;
  /** What the board calls its cards ("task", "lead"). */
  noun: string;
  href: string;
}

/** The email thread a conversation is, when it was opened by emailing the agent. */
export interface EmailLink {
  /** The subject it was started with; may be empty. */
  subject: string;
}

/** One conversation in the sidebar list. */
export interface ConversationSummary {
  sessionId: string;
  /** Set when a routine opened it; the list shows the routine's name and a marker. */
  routine?: RoutineOrigin | null;
  /**
   * What the row is called: the title a small model wrote for it once it had
   * an answer, and until then the first question asked, shortened for a row.
   */
  title: string;
  /** Set once the title is the written one (lib/knowledge/title.ts). */
  titled?: boolean;
  startedAt: string;
  /** When the latest question in it was asked — the list sorts by this. */
  lastAt: string;
  turnCount: number;
  /** Set when its owner archived it: listed under Archived, not in the main list. */
  archived?: boolean;
  /** Set when the caller pinned it: listed under Pinned, above the rest. */
  pinned?: boolean;
  /** On the caller's own conversation: the people they shared it with. */
  sharedWith?: string[];
  /** On a conversation somebody shared with the caller: its owner's email. */
  sharedBy?: string;
  /** Set when it is a task's conversation (lib/pyre-agent/task-conversations). */
  task?: TaskLink;
  /** Set when it is an email thread (lib/pyre-agent/email-conversations). */
  email?: EmailLink;
}

/** Who is in a conversation, as the route that opens it reports. */
export interface ConversationSharing {
  /** What the caller is to it. */
  role: 'owner' | 'collaborator';
  owner: string;
  /** The people its owner shared it with. */
  with: string[];
  /** The caller's own email, to tell their questions from the others'. */
  me: string;
}

/** How its owner wants a conversation listed (public.pyre_agent_conversation_states). */
export interface ConversationStateRow {
  conversation_id: string;
  state: 'archived' | 'deleted';
  updated_at: string;
}

/** The most conversations one person can keep pinned. */
export const MAX_PINNED = 25;

/** What the history's archive and delete controls ask the route to do. */
export type ConversationAction = 'archive' | 'unarchive' | 'delete';

/**
 * Apply the owner's archive and delete choices to their conversations: a
 * deleted one is dropped, an archived one is marked — unless it has been
 * written into since it was archived, which brings it back to the main list.
 */
export function applyConversationStates(
  conversations: ConversationSummary[],
  states: ConversationStateRow[]
): ConversationSummary[] {
  const byId = new Map(states.map((row) => [row.conversation_id, row]));
  const listed: ConversationSummary[] = [];
  for (const conversation of conversations) {
    const state = byId.get(conversation.sessionId);
    if (state?.state === 'deleted') continue;
    const archived =
      state?.state === 'archived' &&
      new Date(conversation.lastAt).getTime() <= new Date(state.updated_at).getTime();
    listed.push(archived ? { ...conversation, archived: true } : conversation);
  }
  return listed;
}

/**
 * The most conversations the list shows, newest activity first — except
 * that a pinned one is never the one left out.
 */
export function limitConversations(
  conversations: ConversationSummary[],
  pinned: ReadonlySet<string>,
  limit: number
): ConversationSummary[] {
  let room = limit;
  return conversations.filter((c) => pinned.has(c.sessionId) || room-- > 0);
}

/** One question and its answer, as the log recorded them. */
export interface ConversationTurn {
  id: string;
  question: string;
  answer: string | null;
  status: 'pending' | 'answered' | 'failed' | 'cancelled';
  error: string | null;
  /** What the assistant said to itself and looked at on the way to the answer. */
  trail: TrailStep[];
  /**
   * Messages the person sent into this turn while it was being answered
   * ("Send now"), oldest first. The question is always the turn's first.
   */
  steers?: string[];
  /** Passages the person highlighted in the conversation and sent with this question. */
  quotes?: string[];
  /** The files sent with this question; images and PDFs are kept and have a path. */
  files?: SentFile[];
  /** Who sent it into a shared conversation, when it was not the owner. */
  sentBy?: string;
  askedAt: string;
  /**
   * Set on the first question a new session took after the conversation's
   * earlier session ended — it was handed the conversation so far.
   */
  continuesConversation?: boolean;
}

/** What the list endpoint reads per row. */
export interface HistoryRow {
  session_id: string;
  question: string;
  asked_at: string;
}

/** The steer texts out of knowledge_queries.steers ([{ text, at }]), oldest first. */
export function steersFromJson(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) =>
      entry && typeof entry === 'object' && typeof (entry as { text?: unknown }).text === 'string'
        ? (entry as { text: string }).text.trim()
        : ''
    )
    .filter(Boolean);
}

/** A written title is a handful of words; a model that runs on is cut here. */
export const GENERATED_TITLE_MAX_LENGTH = 60;

/**
 * A title out of what the model returned: its first line, without the quotes,
 * markdown or full stop models like to add. Empty when nothing usable is left.
 */
export function cleanGeneratedTitle(raw: string): string {
  const line =
    raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ?? '';
  const title = line
    .replace(/^[#*_\s"'“”‘’`]+/, '')
    .replace(/^title\s*:\s*/i, '')
    .replace(/[*_\s"'“”‘’`]+$/, '')
    .replace(/\.$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (title.length <= GENERATED_TITLE_MAX_LENGTH) return title;
  return `${title.slice(0, GENERATED_TITLE_MAX_LENGTH - 1).trimEnd()}…`;
}

/** A title someone types; the column allows this much. */
export const TYPED_TITLE_MAX_LENGTH = 80;

/** A title as its owner typed it: one line, single-spaced; null when empty or too long. */
export function cleanTypedTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const title = raw.replace(/\s+/g, ' ').trim();
  return title && title.length <= TYPED_TITLE_MAX_LENGTH ? title : null;
}

/** The written titles laid over the list: a conversation that has one is called by it. */
export function applyConversationTitles(
  conversations: ConversationSummary[],
  titles: { conversation_id: string; title: string }[]
): ConversationSummary[] {
  const byId = new Map(titles.map((row) => [row.conversation_id, row.title]));
  return conversations.map((conversation) => {
    const title = byId.get(conversation.sessionId);
    return title ? { ...conversation, title, titled: true } : conversation;
  });
}

/** The quoted passages out of knowledge_queries.quotes (["...", "..."]), in order. */
export function quotesFromJson(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => (typeof entry === 'string' ? entry.trim() : '')).filter(Boolean);
}

/** Sidebar rows are one line; anything past this is cut with an ellipsis. */
export const TITLE_MAX_LENGTH = 80;

/** The first line of a question, trimmed to fit a list row. */
export function conversationTitle(question: string): string {
  const firstLine = question.trim().split(/\r?\n/)[0]?.trim() ?? '';
  if (!firstLine) return 'Untitled conversation';
  if (firstLine.length <= TITLE_MAX_LENGTH) return firstLine;
  return `${firstLine.slice(0, TITLE_MAX_LENGTH - 1).trimEnd()}…`;
}

/**
 * Fold log rows (any order) into conversations, newest activity first. The
 * title is the earliest question that was actually recorded — the agent
 * writes the question a beat after the row, so a row can briefly be blank.
 */
export function groupConversations(rows: HistoryRow[], limit = 100): ConversationSummary[] {
  const byTitleSource = new Map<string, { at: string; question: string }>();
  const groups = new Map<string, ConversationSummary>();

  for (const row of rows) {
    const existing = groups.get(row.session_id);
    if (existing) {
      if (row.asked_at < existing.startedAt) existing.startedAt = row.asked_at;
      if (row.asked_at > existing.lastAt) existing.lastAt = row.asked_at;
      existing.turnCount += 1;
    } else {
      groups.set(row.session_id, {
        sessionId: row.session_id,
        title: '',
        startedAt: row.asked_at,
        lastAt: row.asked_at,
        turnCount: 1,
      });
    }
    if (row.question.trim()) {
      const source = byTitleSource.get(row.session_id);
      if (!source || row.asked_at < source.at) {
        byTitleSource.set(row.session_id, { at: row.asked_at, question: row.question });
      }
    }
  }

  const conversations = [...groups.values()].map((group) => ({
    ...group,
    title: conversationTitle(byTitleSource.get(group.sessionId)?.question ?? ''),
  }));
  conversations.sort((a, b) => (a.lastAt < b.lastAt ? 1 : a.lastAt > b.lastAt ? -1 : 0));
  return conversations.slice(0, limit);
}
