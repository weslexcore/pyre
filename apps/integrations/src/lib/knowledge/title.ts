// A short title for a Pyre Agent conversation, written once by a small model
// from the first question and its answer (public.pyre_agent_conversation_titles).
// The naming is a few words of summary, so it goes to the cheapest model
// rather than the one that answers. Server-only.
//
// Called at Anthropic with this app's own key (lib/claude.ts).

import { generateText } from 'ai';
import { type ClaudeModel, claude } from '@/lib/claude';
import { cleanGeneratedTitle } from './history';

export const TITLE_MODEL: ClaudeModel = 'anthropic/claude-haiku-5.5';

const TITLE_TIMEOUT_MS = 15_000;
/** Enough of each side to tell what the conversation is about. */
const EXCERPT_LENGTH = 1_500;

const SYSTEM = [
  'You name conversations between a staff member of a sauna business and its internal assistant.',
  'Write one title of three to six words that says what the conversation is about.',
  'Plain text in sentence case. No quotation marks, no full stop, no emoji, and nothing but the title.',
].join(' ');

/**
 * A title for a conversation that opened with this question and answer, or
 * null when there is no Anthropic key or the model returned nothing usable.
 */
export async function generateConversationTitle(
  question: string,
  answer: string | null
): Promise<string | null> {
  const model = claude(TITLE_MODEL);
  if (!model) return null;
  const { text } = await generateText({
    model,
    system: SYSTEM,
    prompt: [
      `First question:\n${question.slice(0, EXCERPT_LENGTH)}`,
      answer?.trim() ? `Answer:\n${answer.slice(0, EXCERPT_LENGTH)}` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    maxOutputTokens: 40,
    abortSignal: AbortSignal.timeout(TITLE_TIMEOUT_MS),
  });
  return cleanGeneratedTitle(text) || null;
}
