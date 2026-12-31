// Which model each role runs on. Model strings route through Vercel AI
// Gateway. In its own file, not agent.ts, so the channel can log the model a
// turn ran on and the tests can read the choice.

import type { SessionAuth } from 'eve/context';
import { type Intelligence, intelligenceOf, isRoutineTurn } from './role';

export const SCHEDULER_MODEL = 'anthropic/claude-opus-5.6';
export const SUGGESTER_MODEL = 'anthropic/claude-opus-5.6';

/** The knowledge assistant's models, by the chat's Intelligence choice. */
export const KNOWLEDGE_MODELS: Record<Intelligence, string> = {
  low: 'anthropic/claude-haiku-5.5',
  medium: 'anthropic/claude-sonnet-5.6',
  high: 'anthropic/claude-opus-5.6',
};

/**
 * Sent with every role's turns. The system prompt and tools are resolved again
 * each turn (today's date, the standing instructions, a new deploy's tools),
 * and a thinking block is only valid under the prompt that produced it: sent
 * back under a changed one, the request is a 400. This drops those blocks
 * instead, so a conversation that crosses midnight carries on.
 *
 * `display` has to be said here: this object replaces the one the provider
 * builds from `reasoning`, which asks for summaries. Without it the thinking
 * comes back empty, and the chat's thought steps and the audit log lose it.
 */
export const MODEL_OPTIONS = {
  providerOptions: {
    anthropic: {
      thinking: {
        type: 'adaptive',
        display: 'summarized',
        blockBinding: { prefixMismatchBehavior: 'drop_block' },
      },
    },
  },
} as const;

/** The model a knowledge turn is answered with. */
export function knowledgeModelOf(auth: SessionAuth | undefined): string {
  return KNOWLEDGE_MODELS[intelligenceOf(auth)];
}

/** The share of a turn's context window (below) that fills before eve summarizes the conversation. */
export const COMPACTION_THRESHOLD = 0.5;

/** Every model here takes 1M tokens. */
const FULL_WINDOW = 1_000_000;
/** What a conversation is allowed of it, so it is summarized at 250k tokens. */
const CONVERSATION_WINDOW = 500_000;

/**
 * The context window eve is told a turn has. eve has one compaction threshold
 * for the whole agent, a share of this number, so this is where turns differ:
 *
 * - A conversation is summarized at 250k tokens. People come back after the
 *   prompt cache has expired, and then the whole of it is paid for again.
 * - A routine's own run is one turn, with little time between its calls. The
 *   cache holds, so carrying 300k tokens costs little, while summarizing
 *   rewrites most of them to the cache and drops results the run then looks up
 *   again. It gets the whole window: 500k tokens before it is summarized. A
 *   follow-up someone writes in the routine's chat is a conversation again.
 */
export function contextWindowFor(auth: SessionAuth | undefined): number {
  return isRoutineTurn(auth) ? FULL_WINDOW : CONVERSATION_WINDOW;
}
