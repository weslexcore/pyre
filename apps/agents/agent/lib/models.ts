// Which model each role runs on. Model strings route through Vercel AI
// Gateway. In its own file, not agent.ts, so the channel can log the model a
// turn ran on and the tests can read the choice.

import type { SessionAuth } from 'eve/context';
import { type Intelligence, intelligenceOf } from './role';

export const SCHEDULER_MODEL = 'anthropic/claude-opus-5.5';
export const SUGGESTER_MODEL = 'anthropic/claude-opus-5.5';

/** The knowledge assistant's models, by the chat's Intelligence choice. */
export const KNOWLEDGE_MODELS: Record<Intelligence, string> = {
  low: 'anthropic/claude-haiku-5.5',
  medium: 'anthropic/claude-sonnet-5.5',
  high: 'anthropic/claude-opus-5.5',
};

/** The model a knowledge turn is answered with. */
export function knowledgeModelOf(auth: SessionAuth | undefined): string {
  return KNOWLEDGE_MODELS[intelligenceOf(auth)];
}
