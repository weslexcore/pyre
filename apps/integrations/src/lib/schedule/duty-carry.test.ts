import type { DutyCatalog } from '@pyre/schedule-core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { splitDuties } from './duty-carry';

const KEYS = ['fire', 'towels', 'chemicals', 'retired'];
/** `chemicals` and `fire` need training; `retired` is no longer in the catalog. */
const catalog = KEYS.slice(0, 3).map((key) => ({
  key,
  requiresTraining: key !== 'towels',
})) as unknown as DutyCatalog;

describe('splitDuties', () => {
  it('carries every duty but the ones needing training the taker lacks', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom(...KEYS)),
        fc.uniqueArray(fc.constantFrom(...KEYS)),
        (duties, trainedIn) => {
          const training = new Map(
            KEYS.map((key) => [key, new Set(trainedIn.includes(key) ? ['taker'] : ['requester'])])
          );
          const { carried, dropped } = splitDuties(catalog, training, 'taker', duties);
          expect([...carried, ...dropped].sort()).toEqual([...duties].sort());
          expect(dropped).toEqual(
            duties.filter(
              (key) => (key === 'fire' || key === 'chemicals') && !trainedIn.includes(key)
            )
          );
        }
      )
    );
  });
});
