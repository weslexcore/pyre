import { describe, expect, it } from 'vitest';
import type { BoardColumnRow } from '@/lib/db';
import { cardSwipeTargets } from './swipe';

const column = (id: string, kind: BoardColumnRow['kind'], sort_order: number, archived = false) =>
  ({ id, kind, sort_order, archived, label: id }) as unknown as BoardColumnRow;

const columns = [
  column('todo', 'open', 1),
  column('shipped', 'done', 4),
  column('done', 'done', 3),
  column('old-done', 'done', 2, true),
  column('not-doing', 'dropped', 5),
];

describe('cardSwipeTargets', () => {
  it('sends an open card to the first live done and dropped columns', () => {
    const targets = cardSwipeTargets({ completed_at: null }, columns);
    expect(targets?.done?.id).toBe('done');
    expect(targets?.dropped?.id).toBe('not-doing');
  });

  it('has no dropped column to offer on a board without one', () => {
    const targets = cardSwipeTargets({ completed_at: null }, columns.slice(0, 3));
    expect(targets?.dropped).toBeNull();
  });

  it('leaves a finished card alone', () => {
    expect(cardSwipeTargets({ completed_at: '2026-12-01T00:00:00Z' }, columns)).toBeNull();
  });
});
