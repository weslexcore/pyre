// The order inventory counts are applied in when one note moves the same
// supply more than once. A note like
//
//   328 accepted towels, 19 rejected, 10 backup, 357 counted.
//   54 dirty towels
//
// is a count of what is on hand (328 accepted) and, separately, what went out
// (54 dirty). Applied in the order written it works; applied the other way
// round the count would wipe out the 54. So across a run: counts of what is on
// hand go first, then what came in, then what was used — every increase lands
// before any decrease. Intake stores a run's suggestions in this order (and
// checks a later change against the stock the earlier rows leave), and a batch
// approval applies them in it whatever order the rows were ticked in.
// Client-bundle-safe: pure.

/** 0 a count of what is on hand (and anything that isn't a count), 1 an increase, 2 a decrease. */
export function inventoryPhase(kind: unknown, payload: unknown): 0 | 1 | 2 {
  if (kind !== 'inventory.count' || !payload || typeof payload !== 'object') return 0;
  const change = (payload as { change?: unknown }).change;
  if (typeof change !== 'number' || !Number.isFinite(change)) return 0;
  return change < 0 ? 2 : 1;
}

/**
 * `items` with every inventory increase ahead of every decrease, counts of
 * what is on hand ahead of both; everything else keeps its relative order.
 */
export function orderInventoryChanges<T>(
  items: readonly T[],
  phaseOf: (item: T) => 0 | 1 | 2
): T[] {
  return items
    .map((item, index) => ({ item, index, phase: phaseOf(item) }))
    .sort((a, b) => a.phase - b.phase || a.index - b.index)
    .map(({ item }) => item);
}
