import { describe, expect, it } from 'vitest';
import { inventoryPhase, orderInventoryChanges } from './inventory-order';

const count = (name: string, change: number | null) => ({
  name,
  kind: 'inventory.count',
  payload: { itemId: name, inStock: 0, change },
});

describe('inventoryPhase', () => {
  it('puts counts of what is on hand first, increases next, decreases last', () => {
    expect(inventoryPhase('inventory.count', { change: null })).toBe(0);
    expect(inventoryPhase('inventory.count', { change: 10 })).toBe(1);
    expect(inventoryPhase('inventory.count', { change: -54 })).toBe(2);
  });

  it('leaves everything else in the first phase', () => {
    expect(inventoryPhase('inventory.create', { change: -3 })).toBe(0);
    expect(inventoryPhase('board_card.create', {})).toBe(0);
    expect(inventoryPhase('inventory.count', null)).toBe(0);
  });
});

describe('orderInventoryChanges', () => {
  it('applies the towel count before the dirty towels come off it', () => {
    const note = [
      count('dirty', -54),
      count('accepted', null),
      count('delivery', 111),
      count('backup', null),
    ];
    const ordered = orderInventoryChanges(note, (s) => inventoryPhase(s.kind, s.payload));
    expect(ordered.map((s) => s.name)).toEqual(['accepted', 'backup', 'delivery', 'dirty']);
  });

  it('keeps the order of rows in the same phase', () => {
    const rows = [
      count('a', -1),
      { name: 'card', kind: 'board_card.create', payload: {} },
      count('b', -2),
    ];
    const ordered = orderInventoryChanges(rows, (s) => inventoryPhase(s.kind, s.payload));
    expect(ordered.map((s) => s.name)).toEqual(['card', 'a', 'b']);
  });
});
