// When someone takes over a shift they get its duties, except those that need
// training they don't have.

import { isTrainedFor } from '@pyre/schedule-core';

type Catalog = Parameters<typeof isTrainedFor>[0];
type Training = Parameters<typeof isTrainedFor>[1];

export function splitDuties(
  catalog: Catalog,
  training: Training,
  staffId: string,
  duties: string[]
): { carried: string[]; dropped: string[] } {
  const carried = duties.filter((key) => isTrainedFor(catalog, training, staffId, key));
  return { carried, dropped: duties.filter((key) => !carried.includes(key)) };
}
