// Which model each role runs on. All of them are Claude, called directly at
// Anthropic (./claude). In its own file, not agent.ts, so the channel can log
// the model a turn ran on and the tests can read the choice.

import type { SessionAuth } from 'eve/context';
import type { ClaudeModel } from './claude';
import { type Intelligence, intelligenceOf } from './role';

export const SCHEDULER_MODEL: ClaudeModel = 'anthropic/claude-opus-5.6';
export const SUGGESTER_MODEL: ClaudeModel = 'anthropic/claude-opus-5.6';

/** The knowledge assistant's models, by the chat's Intelligence choice. */
export const KNOWLEDGE_MODELS: Record<Intelligence, ClaudeModel> = {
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
export function knowledgeModelOf(auth: SessionAuth | undefined): ClaudeModel {
  return KNOWLEDGE_MODELS[intelligenceOf(auth)];
}
