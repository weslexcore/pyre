import { describe, expect, it } from 'vitest';
import { inSectionOrder, keepUnnamed } from './sections';

describe('keepUnnamed', () => {
  it('keeps what the page did not show behind what it was behind', () => {
    // a, c and e were showing; b and d are hidden.
    expect(keepUnnamed(['a', 'b', 'c', 'd', 'e'], ['e', 'a', 'c'])).toEqual([
      'e',
      'a',
      'b',
      'c',
      'd',
    ]);
    expect(keepUnnamed(['hidden', 'a'], ['a'])).toEqual(['hidden', 'a']);
  });

  it('takes in one arriving from another section', () => {
    expect(keepUnnamed(['a', 'b'], ['new', 'a'])).toEqual(['new', 'a', 'b']);
    expect(keepUnnamed([], ['new'])).toEqual(['new']);
  });
});

describe('inSectionOrder', () => {
  it('puts the unnamed group first, then the sections, then position, then the tie', () => {
    const item = (id: string, sectionId: string | null, sortOrder: number) => ({
      id,
      sectionId,
      sortOrder,
    });
    const items = [
      item('d', 's2', 1),
      item('c', 's1', 2),
      item('b', 's1', 1),
      item('z', null, 5),
      item('a', 's1', 1),
      item('lost', 'gone', 6),
    ];
    const ordered = inSectionOrder(items, [{ id: 's1' }, { id: 's2' }], (x, y) =>
      x.id.localeCompare(y.id)
    );
    expect(ordered.map((i) => i.id)).toEqual(['z', 'lost', 'a', 'b', 'c', 'd']);
  });
});
