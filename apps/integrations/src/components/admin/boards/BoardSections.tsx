// The boards index laid out under its sections (SectionShelf), arranged by
// whoever holds the whole tool, saved through the boards' own routes.

import type { ReactNode } from 'react';
import { SectionShelf } from '@/components/admin/SectionShelf';
import type { BoardRow, BoardSectionRow } from '@/lib/db';

const API = {
  sections: '/api/admin/board-sections',
  order: '/api/admin/board-order',
  itemIds: 'boardIds',
};
const WORDS = { loose: 'Other boards', empty: 'No boards here yet.' };

export function BoardSections({
  boards,
  renderBoard,
  ...shelf
}: {
  sections: BoardSectionRow[];
  /** Active boards only, in display order. */
  boards: BoardRow[];
  canManage: boolean;
  busy: boolean;
  /** A board's card; `handle` is the drag grip to place inside it, or null. */
  renderBoard: (board: BoardRow, handle: ReactNode) => ReactNode;
  /** After anything was written; the caller reloads. */
  onChanged: () => Promise<void>;
  onError: (message: string) => void;
}) {
  return (
    <SectionShelf
      {...shelf}
      items={boards}
      api={API}
      words={WORDS}
      itemsClass="grid grid-cols-1 gap-3 sm:grid-cols-2"
      renderItem={renderBoard}
    />
  );
}
