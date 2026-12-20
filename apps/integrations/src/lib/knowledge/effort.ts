// How hard Pyre Agent thinks about an answer: the "Intelligence" choice in the
// chat's composer. It is sent with each question (knowledge-ask) and reaches
// pyre-agents as a header, where it becomes the model's reasoning effort for
// that turn (apps/agents agent/lib/role.ts effortOf). Client-bundle-safe.

export const EFFORTS = ['low', 'medium', 'high'] as const;
export type Effort = (typeof EFFORTS)[number];

/** What a question is answered at when nobody chose: quick, for a guest who is waiting. */
export const DEFAULT_EFFORT: Effort = 'low';

/** Request header naming the effort; pyre-agents reads the same name. */
export const EFFORT_HEADER = 'x-pyre-effort';

/** The effort named by untrusted input, or the default. */
export function parseEffort(raw: unknown): Effort {
  return EFFORTS.find((effort) => effort === raw) ?? DEFAULT_EFFORT;
}
