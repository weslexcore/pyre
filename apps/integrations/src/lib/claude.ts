// Claude for this app, called straight at Anthropic with Pyre's own key
// (ANTHROPIC_API_KEY) rather than through Vercel AI Gateway. The gateway
// retries a request our key could not pay for on Vercel's credentials and
// bills it as gateway credit, with no setting against it. Called directly, a
// request Anthropic refuses fails with Anthropic's reason. pyre-agents does
// the same (agent/lib/claude.ts there). Models that are not Claude still go
// through the gateway (lib/jev.ts). Server-only.

import { createAnthropic } from '@ai-sdk/anthropic';
import { APICallError, type LanguageModel, RetryError } from 'ai';

/** Anthropic's ids, by the names the rest of the app stores and shows. */
const CLAUDE_IDS = {
  'anthropic/claude-haiku-5.5': 'claude-haiku-5-5',
  'anthropic/claude-sonnet-5.5': 'claude-sonnet-5-5',
} as const;

export type ClaudeModel = keyof typeof CLAUDE_IDS;

function anthropicKey(): string | undefined {
  // process.env fallback: vars added after the cached build only exist at runtime.
  return (import.meta.env.ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_API_KEY)?.trim() || undefined;
}

/** Whether this app has a key to call Claude with. */
export function claudeAvailable(): boolean {
  return anthropicKey() !== undefined;
}

/** The model on Pyre's own Anthropic account, or null when no key is set. */
export function claude(model: ClaudeModel): LanguageModel | null {
  const apiKey = anthropicKey();
  return apiKey ? createAnthropic({ apiKey })(CLAUDE_IDS[model]) : null;
}

/**
 * Why Anthropic refused a call, in its words ("Your credit balance is too
 * low…"), or null when the call failed some other way.
 */
export function claudeRefusal(error: unknown): string | null {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  return APICallError.isInstance(cause) && cause.statusCode !== undefined ? cause.message : null;
}
