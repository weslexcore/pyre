// Naming Pyre Agent in a comment. People are named by `@<email>`
// (lib/mentions); the agent has no address, so it is named by a short handle
// the admins choose on /admin/settings (`@pyre` unless they changed it). A
// task comment that names it starts a Pyre Agent conversation as whoever
// wrote the comment, and the answer comes back as a comment from the agent
// (lib/pyre-agent/card-mentions, server-only). Pure and client-bundle-safe.

/** Who a comment the agent wrote is from: `board_events.actor`, where people have an email. */
export const PYRE_AGENT_ACTOR = 'pyre-agent';
export const PYRE_AGENT_NAME = 'Pyre Agent';

export const DEFAULT_AGENT_HANDLE = 'pyre';
export const MAX_AGENT_HANDLE = 30;

const HANDLE_RE = /^[a-z][a-z0-9_-]{1,29}$/;

/** Whether an actor on a record is the agent rather than a person. */
export function isAgentActor(actor: string | null | undefined): boolean {
  return (actor ?? '').trim().toLowerCase() === PYRE_AGENT_ACTOR;
}

/**
 * A handle as it is stored: lowercase, without the `@`, a letter then
 * letters, digits, `-` or `_` (2 to 30 in all). Null when it is not one.
 */
export function normalizeAgentHandle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const handle = raw.trim().replace(/^@/, '').toLowerCase();
  return HANDLE_RE.test(handle) ? handle : null;
}

/** Code spans and fences, inside which nothing is a mention (as lib/mentions). */
const CODE_RE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g;

/**
 * Whether the text names the agent: `@handle` as a word of its own, in any
 * case, outside code. The boundaries are the ones a person's mention uses,
 * so `@pyre,` and `(@pyre)` count while `@pyresauna`, an address such as
 * `sam@pyre.com` and a person's `@pyre@example.com` do not.
 */
export function mentionsAgent(text: string, handle: string): boolean {
  const name = normalizeAgentHandle(handle);
  if (!name || !text.includes('@')) return false;
  const token = new RegExp(`(?:^|[\\s([{])@${name}(?=$|[\\s.,!?;:)\\]}])`, 'i');
  return text.split(CODE_RE).some((piece, index) => index % 2 === 0 && token.test(piece));
}
