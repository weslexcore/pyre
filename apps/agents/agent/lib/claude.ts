// Claude, called straight at Anthropic with Pyre's own key (ANTHROPIC_API_KEY)
// rather than through Vercel AI Gateway. The gateway retries a request our key
// could not pay for on Vercel's credentials and bills it to us as gateway
// credit, and has no setting against it. Called directly, a request Anthropic
// refuses (out of credit, over the spend limit, a bad key) fails, and the
// error that reaches the person is Anthropic's own reason.
//
// So there is no fallback here on purpose: without a key this throws.
//
// Models keep their gateway-style names everywhere else, which is what the
// question log stores and the dashboard reads.

import { createAnthropic } from '@ai-sdk/anthropic';
import { APICallError, type LanguageModel, wrapLanguageModel } from 'ai';

interface Rates {
  /** USD per million tokens. */
  input: number;
  output: number;
  cacheRead: number;
  /** Writing the five-minute cache, the only kind used here. */
  cacheWrite: number;
}

const HAIKU: Rates = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 };
/** Haiku costs more for every token of a call whose prompt is over 100k. */
const HAIKU_LONG: Rates = { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 };
const HAIKU_LONG_PROMPT = 100_000;

/** Every Claude model used here: Anthropic's id for it, and its list prices. */
const CLAUDE = {
  'anthropic/claude-haiku-5.5': {
    id: 'claude-haiku-5-5',
    rates: (promptTokens: number) => (promptTokens > HAIKU_LONG_PROMPT ? HAIKU_LONG : HAIKU),
  },
  'anthropic/claude-sonnet-5.6': {
    id: 'claude-sonnet-5-6',
    rates: (): Rates => ({ input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }),
  },
  'anthropic/claude-opus-5.6': {
    id: 'claude-opus-5-6',
    rates: (): Rates => ({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }),
  },
} as const;

export type ClaudeModel = keyof typeof CLAUDE;

/** Of all three. Given to eve with each model, which would otherwise ask the gateway's catalog. */
export const CLAUDE_CONTEXT_TOKENS = 1_000_000;

/**
 * A refused key, in words that say whose. eve takes any `authentication_error`
 * for the gateway's and tells people to set up AI Gateway.
 */
function keyRefused(error: unknown): unknown {
  if (!APICallError.isInstance(error) || error.statusCode !== 401) return error;
  return new Error(`Anthropic refused the ANTHROPIC_API_KEY of this app: ${error.message}`);
}

/** The model, on Pyre's own Anthropic account. Throws when the key is not set. */
export function claude(model: ClaudeModel): Exclude<LanguageModel, string> {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Claude cannot be reached: ANTHROPIC_API_KEY is not set for this app.');
  }
  return wrapLanguageModel({
    model: createAnthropic({ apiKey })(CLAUDE[model].id),
    middleware: {
      specificationVersion: 'v4',
      wrapGenerate: async ({ doGenerate }) => {
        try {
          return await doGenerate();
        } catch (error) {
          throw keyRefused(error);
        }
      },
      wrapStream: async ({ doStream }) => {
        try {
          return await doStream();
        } catch (error) {
          throw keyRefused(error);
        }
      },
    },
  });
}

export interface ClaudeUsage {
  /** The whole prompt, what was read from and written to the cache included. */
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/**
 * What one call cost in USD at list prices, for the question log. Anthropic
 * reports tokens, not money. One call at a time: Haiku's price depends on the
 * length of the prompt, so a sum of calls cannot be priced.
 */
export function claudeCost(model: ClaudeModel, usage: ClaudeUsage): number | undefined {
  const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } = usage;
  if (inputTokens === undefined || outputTokens === undefined) return undefined;
  const rates = CLAUDE[model].rates(inputTokens);
  const uncached = Math.max(0, inputTokens - cacheReadTokens - cacheWriteTokens);
  return (
    (uncached * rates.input +
      cacheReadTokens * rates.cacheRead +
      cacheWriteTokens * rates.cacheWrite +
      outputTokens * rates.output) /
    1_000_000
  );
}
