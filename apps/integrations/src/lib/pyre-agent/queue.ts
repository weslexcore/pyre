// The Pyre Agent chat's queue: messages typed while the agent is still
// answering. Each is sent later as its own turn, one at a time, oldest first.
// The queue is ours, not eve's. eve's "queue" turn policy may fold several
// waiting messages into one turn, and the chat wants one reply per message.
// Stored per conversation in public.pyre_agent_queued_messages (via
// /api/admin/knowledge-queue), so it survives leaving the page and is shared
// by every tab. Client-bundle-safe: types and pure helpers.

/** A queued message. `id` starts with `local-` until the server has stored it. */
export interface QueuedMessage {
  id: string;
  text: string;
}

/** What the route stores per message. */
export interface QueuedRow {
  id: string;
  text: string;
  position: number;
  created_at: string;
}

/** Messages one conversation may have waiting. */
export const MAX_QUEUED = 20;

/** Ids the client made up for messages not stored yet. */
export function isLocalId(id: string): boolean {
  return id.startsWith('local-');
}

/** Rows in send order: lowest position first, then oldest. */
export function sortQueue(rows: QueuedRow[]): QueuedMessage[] {
  return [...rows]
    .sort((a, b) =>
      a.position !== b.position
        ? a.position - b.position
        : a.created_at < b.created_at
          ? -1
          : a.created_at > b.created_at
            ? 1
            : 0
    )
    .map(({ id, text }) => ({ id, text }));
}

/**
 * The position for a new message: after the last one, or before the first
 * when it is going back to the front (a "Send now" that missed its turn).
 */
export function positionFor(positions: number[], front = false): number {
  if (positions.length === 0) return 0;
  return front ? Math.min(...positions) - 1 : Math.max(...positions) + 1;
}

/**
 * What happens to the queue when a turn ends. It keeps going after an
 * answer. It pauses after Stop (stopping usually means the person wants to
 * rethink) and after a failure (the next message may depend on the answer
 * that failed), and waits for "Send queued messages".
 */
export function pausesQueue(outcome: TurnOutcome): boolean {
  return outcome !== 'answered';
}

export type TurnOutcome = 'answered' | 'stopped' | 'failed';
