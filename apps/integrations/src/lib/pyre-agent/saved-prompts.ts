// Saved prompts in the Pyre Agent chat (public.pyre_agent_saved_prompts): a
// request kept under a command name and run again by typing /name. The
// naming rule, the ranking, and what the composer's slash menu matches —
// kept pure so the route, the chat and the tests share them.
// Client-bundle-safe.

export interface SavedPrompt {
  id: string;
  /** What is typed after the slash. */
  command: string;
  /** The request it sends. */
  prompt: string;
  useCount: number;
  lastUsedAt: string | null;
  createdAt: string;
}

export const COMMAND_MAX_LENGTH = 32;
/** One person's saved prompts; plenty for a menu, and it keeps the menu a menu. */
export const MAX_SAVED_PROMPTS = 50;
/** Mirrors the table's check constraint: change both together. */
const COMMAND_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * A command name out of what someone typed: the leading slash dropped,
 * lowercased, spaces and underscores turned into hyphens. Null when what is
 * left is not a usable name.
 */
export function normalizeCommand(raw: string): string | null {
  const name = raw
    .trim()
    .replace(/^\/+/, '')
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/-+$/, '');
  return COMMAND_PATTERN.test(name) ? name : null;
}

const DAY_MS = 86_400_000;
/** A use counts half as much once it is this old. */
const RECENCY_DAYS = 7;

/**
 * How strongly a prompt should be offered: its uses, discounted by how long
 * ago the last one was. Twenty uses a year ago lose to three this week;
 * one never used scores nothing.
 */
export function promptScore(prompt: SavedPrompt, now: number = Date.now()): number {
  if (prompt.useCount <= 0 || !prompt.lastUsedAt) return 0;
  const days = Math.max(0, now - new Date(prompt.lastUsedAt).getTime()) / DAY_MS;
  return prompt.useCount / (1 + days / RECENCY_DAYS);
}

/** Most recently and most often used first; among the unused, the newest. */
export function rankPrompts(prompts: SavedPrompt[], now: number = Date.now()): SavedPrompt[] {
  return [...prompts].sort(
    (a, b) =>
      promptScore(b, now) - promptScore(a, now) ||
      (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)
  );
}

/**
 * The command being typed, when the composer holds a slash and a single
 * word and nothing else ("/", "/week"); null for anything that is a message.
 */
export function slashQuery(text: string): string | null {
  const match = /^\/([^\s/]*)$/.exec(text);
  return match ? match[1].toLowerCase() : null;
}

/** The prompts a typed command could mean, in ranked order: names that start with it, then names that contain it. */
export function matchPrompts(ranked: SavedPrompt[], query: string): SavedPrompt[] {
  if (!query) return ranked;
  return [
    ...ranked.filter((p) => p.command.startsWith(query)),
    ...ranked.filter((p) => !p.command.startsWith(query) && p.command.includes(query)),
  ];
}
