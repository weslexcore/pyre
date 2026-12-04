// The order inventory counts are applied in when one note moves the same
// supply more than once. A note like
//
//   328 accepted towels, 19 rejected, 10 backup, 357 counted.
//   54 dirty towels
//
// is a count of what is on hand (328 accepted) and, separately, what went out
// (54 dirty). Applied in the order written it works; applied the other way
// round the count would wipe out the 54. So across a run: deliveries on
// orders go first (a note that unpacks a delivery and then counts the shelf
// is counting what the delivery left: the count is the truth), then counts of
// what is on hand, then what came in, then what was used — every increase
// lands before any decrease. Intake stores a run's suggestions in this order (and
// checks a later change against the stock the earlier rows leave), and a batch
// approval applies them in it whatever order the rows were ticked in.
// Client-bundle-safe: pure.

export type InventoryPhase = 0 | 1 | 2 | 3;

/**
 * 0 a delivery on an order, 1 a count of what is on hand (and anything that
 * isn't a count), 2 an increase, 3 a decrease.
 */
export function inventoryPhase(kind: unknown, payload: unknown): InventoryPhase {
  if (kind === 'inventory_order.receive') return 0;
  if (kind !== 'inventory.count' || !payload || typeof payload !== 'object') return 1;
  const change = (payload as { change?: unknown }).change;
  if (typeof change !== 'number' || !Number.isFinite(change)) return 1;
  return change < 0 ? 3 : 2;
}

/**
 * `items` with deliveries first, then counts of what is on hand, then every
 * inventory increase ahead of every decrease; everything else keeps its
 * relative order.
 */
export function orderInventoryChanges<T>(
  items: readonly T[],
  phaseOf: (item: T) => InventoryPhase
): T[] {
  return items
    .map((item, index) => ({ item, index, phase: phaseOf(item) }))
    .sort((a, b) => a.phase - b.phase || a.index - b.index)
    .map(({ item }) => item);
}
