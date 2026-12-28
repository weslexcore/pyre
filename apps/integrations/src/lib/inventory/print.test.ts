import { describe, expect, it } from 'vitest';
import { inventoryPrintHref, type PrintQuery, parsePrintQuery, printSections } from './print';
import { UNCATEGORISED } from './rules';
import type { InventoryRow } from './types';

const ALL: PrintQuery = { search: '', filter: 'all', category: '', group: 'area' };
const NOW = new Date('2026-12-28T17:00:00Z');

const item = (name: string, location: string | null, category: string | null, active = true) =>
  ({ id: name, name, location, category, active }) as InventoryRow;

const ITEMS = [
  item('Mop heads', 'Storage', 'Cleaning'),
  item('Bleach', 'Storage', 'Cleaning'),
  item('Cups', 'Storage', 'Bar'),
  item('Tea', 'Front desk', 'Bar'),
  item('Mystery box', null, null),
  item('Fans', 'Storage', 'Seasonal', false),
];

const shape = (query: PrintQuery) =>
  printSections(ITEMS, query, NOW).map((s) => [s.title, s.items.map((i) => i.name)]);

describe('printSections', () => {
  it('groups by area, items without one last, inactive ones left out', () => {
    expect(shape(ALL)).toEqual([
      ['Front desk', ['Tea']],
      ['Storage', ['Cups', 'Bleach', 'Mop heads']],
      ['No area set', ['Mystery box']],
    ]);
  });

  it('groups by category, or not at all', () => {
    expect(shape({ ...ALL, group: 'category' })).toEqual([
      ['Bar', ['Tea', 'Cups']],
      ['Cleaning', ['Bleach', 'Mop heads']],
      ['No category', ['Mystery box']],
    ]);
    expect(shape({ ...ALL, group: 'none' })).toEqual([
      [null, ['Bleach', 'Cups', 'Mop heads', 'Mystery box', 'Tea']],
    ]);
  });

  it('prints only what the filters keep', () => {
    expect(shape({ ...ALL, category: UNCATEGORISED })).toEqual([['No area set', ['Mystery box']]]);
    expect(shape({ ...ALL, search: 'nothing here' })).toEqual([]);
  });
});

describe('the print URL', () => {
  it.each<PrintQuery>([
    ALL,
    { search: 'tea & cups', filter: 'due', category: 'Bar', group: 'none' },
    { search: '', filter: 'inactive', category: UNCATEGORISED, group: 'category' },
  ])('reads back what the list asked for: %j', (query) => {
    const href = inventoryPrintHref(query);
    expect(href).not.toContain('%00');
    expect(parsePrintQuery(new URL(href, 'https://x.test').searchParams)).toEqual(query);
  });

  it('falls back to defaults for unknown values', () => {
    expect(parsePrintQuery(new URLSearchParams('filter=huh&group=colour'))).toEqual(ALL);
  });
});
