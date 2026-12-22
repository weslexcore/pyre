// The "Intelligence" choice for Pyre Agent: which model answers. Made in the
// composer, where it is sent with each question (knowledge-ask), and on a
// routine, where it is sent with each run. It reaches pyre-agents as a
// header, where each level is a model (apps/agents agent/lib/models.ts).
// Client-bundle-safe.

export const INTELLIGENCES = ['low', 'medium', 'high'] as const;
export type Intelligence = (typeof INTELLIGENCES)[number];

/** What answers when nobody chose: the most capable model. pyre-agents has the same default. */
export const DEFAULT_INTELLIGENCE: Intelligence = 'high';

/** Request header naming the level; pyre-agents reads the same name. */
export const INTELLIGENCE_HEADER = 'x-pyre-intelligence';

/** Each level as a person reads it. */
export const INTELLIGENCE_CHOICES: Record<
  Intelligence,
  { label: string; model: string; hint: string }
> = {
  low: { label: 'Low', model: 'Haiku', hint: 'fastest, cheapest' },
  medium: { label: 'Medium', model: 'Sonnet', hint: 'in between' },
  high: { label: 'High', model: 'Opus', hint: 'most capable' },
};

/** The level named by untrusted input, or the default. */
export function parseIntelligence(raw: unknown): Intelligence {
  return INTELLIGENCES.find((level) => level === raw) ?? DEFAULT_INTELLIGENCE;
}
