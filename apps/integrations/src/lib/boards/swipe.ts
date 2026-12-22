// Swiping a card's row: where each direction sends it. Right finishes it
// (the board's first done column). Left says it is not happening: the
// board's first dropped column when it has one, which keeps the record, and
// otherwise the card is deleted. A card already in a finished column has
// nothing to swipe to.

import type { BoardCardRow, BoardColumnRow } from '@/lib/db';

export interface CardSwipeTargets {
  done: BoardColumnRow | null;
  /** Null on a board with no dropped column: left then deletes. */
  dropped: BoardColumnRow | null;
}

const first = (columns: BoardColumnRow[], kind: BoardColumnRow['kind']) =>
  columns
    .filter((column) => !column.archived && column.kind === kind)
    .sort((a, b) => a.sort_order - b.sort_order)[0] ?? null;

/** The columns a swipe moves this card to, or null when it is already finished. */
export function cardSwipeTargets(
  card: Pick<BoardCardRow, 'completed_at'>,
  columns: BoardColumnRow[]
): CardSwipeTargets | null {
  if (card.completed_at !== null) return null;
  return { done: first(columns, 'done'), dropped: first(columns, 'dropped') };
}
