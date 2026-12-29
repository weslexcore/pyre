// The printable count sheet (/admin/inventory/print): the URL the list's
// Print button builds from what it is showing, the page's parse of it, and
// the items in the order and groups they print in. Pure, so it's unit-tested.

import { type InventoryFilter, listItems, UNCATEGORISED } from './rules';
import type { InventoryRow } from './types';

export const INVENTORY_PRINT_PATH = '/admin/inventory/print';

/** How the sheet is split up; 'area' is an item's location. */
export const PRINT_GROUPS = ['area', 'category', 'none'] as const;
export type PrintGroup = (typeof PRINT_GROUPS)[number];

export const PRINT_GROUP_LABELS: Record<PrintGroup, string> = {
  area: 'Area',
  category: 'Category',
  none: 'No groups',
};

export interface PrintQuery {
  search: string;
  filter: InventoryFilter;
  /** As in ListQuery: '' = every category; UNCATEGORISED = items without one. */
  category: string;
  group: PrintGroup;
}

/** The sheet for these filters; anything at its default is left out of the URL. */
export function inventoryPrintHref(query: PrintQuery): string {
  const params = new URLSearchParams();
  if (query.search.trim()) params.set('search', query.search.trim());
  if (query.filter !== 'all') params.set('filter', query.filter);
  // UNCATEGORISED holds a NUL, which doesn't belong in a URL.
  if (query.category === UNCATEGORISED) params.set('uncategorised', '1');
  else if (query.category) params.set('category', query.category);
  if (query.group !== 'area') params.set('group', query.group);
  const qs = params.toString();
  return qs ? `${INVENTORY_PRINT_PATH}?${qs}` : INVENTORY_PRINT_PATH;
}

/** What a print URL asks for; anything unknown falls back to its default. */
export function parsePrintQuery(params: URLSearchParams): PrintQuery {
  const filter = params.get('filter');
  const group = params.get('group');
  return {
    search: params.get('search') ?? '',
    filter: filter === 'due' || filter === 'reorder' || filter === 'inactive' ? filter : 'all',
    category: params.get('uncategorised') === '1' ? UNCATEGORISED : (params.get('category') ?? ''),
    group: PRINT_GROUPS.find((g) => g === group) ?? 'area',
  };
}

export interface PrintSection {
  /** The group's heading; null when the sheet isn't grouped. */
  title: string | null;
  items: InventoryRow[];
}

/**
 * The items to print, in groups: areas (or categories) alphabetically, with
 * the items that have none last. Inside an area items run by category, and
 * inside a category by area, then by name.
 */
export function printSections(
  items: readonly InventoryRow[],
  query: PrintQuery,
  now: Date
): PrintSection[] {
  const { group } = query;
  const sort = group === 'area' ? 'category' : group === 'category' ? 'location' : 'name';
  const rows = listItems(items, { ...query, sort, desc: false }, now);
  if (rows.length === 0) return [];
  if (group === 'none') return [{ title: null, items: rows }];

  const key = group === 'area' ? 'location' : 'category';
  const groups = new Map<string | null, InventoryRow[]>();
  for (const item of rows) {
    const value = item[key] || null;
    const members = groups.get(value);
    if (members) members.push(item);
    else groups.set(value, [item]);
  }
  return [...groups]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
    .map(([value, members]) => ({
      title: value ?? (group === 'area' ? 'No area set' : 'No category'),
      items: members,
    }));
}
