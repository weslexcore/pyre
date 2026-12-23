// Overlapping sessions share the capacity they have in Momence: never more
// people in the space than the hour holds, whatever mix of one, two and three
// hour sessions is sold, and however the capacity changes during the day.
import fc from 'fast-check';
import { expect, it } from 'vitest';
import {
  computeHourlyCaps,
  computeHourlyOccupancy,
  type OccupancySession,
  poolSpotsLeftForSlot,
} from './capacity';

const OPENS = Date.UTC(2026, 7, 21, 14);
const HOURS = [0, 1, 2, 3, 4, 5, 6, 7];

type Slot = { start: number; hours: number };
type Party = { slot: Slot; people: number };

const at = ({ start, hours }: Slot, booked = 0, totalSpots?: number): OccupancySession => ({
  isoDate: new Date(OPENS + start * 60 * 60 * 1000).toISOString(),
  durationMinutes: hours * 60,
  location: 'Pyre',
  booked,
  totalSpots,
});

const slot = fc.record({
  start: fc.integer({ min: 0, max: 5 }),
  hours: fc.constantFrom(1, 2, 3),
});
const parties = fc.array(fc.record({ slot, people: fc.integer({ min: 1, max: 9 }) }), {
  maxLength: 40,
});
/** How many people the space holds in each hour of the day. */
const room = fc.array(fc.integer({ min: 9, max: 40 }), {
  minLength: HOURS.length,
  maxLength: HOURS.length,
});

/** The day's schedule: every hour sells 1, 2 and 3 hour sessions at that hour's size. */
const capsFor = (sizes: number[]) =>
  computeHourlyCaps(
    HOURS.flatMap((start) => [1, 2, 3].map((hours) => at({ start, hours }, 0, sizes[start])))
  );

/** People inside during each hour, counted one hour at a time. */
const inside = (sold: Party[]) =>
  HOURS.map((hour) =>
    sold
      .filter(({ slot }) => slot.start <= hour && hour < slot.start + slot.hours)
      .reduce((sum, { people }) => sum + people, 0)
  );

const leftFor = (sold: Party[], wanted: Slot, caps: Map<string, number>) =>
  poolSpotsLeftForSlot(
    at(wanted),
    computeHourlyOccupancy(sold.map((party) => at(party.slot, party.people))),
    caps
  );

/** Guests arrive one party at a time, and each buys only if the site offers the seats. */
function sell(wanted: Party[], caps: Map<string, number>) {
  const sold: Party[] = [];
  for (const party of wanted) {
    if (leftFor(sold, party.slot, caps) >= party.people) sold.push(party);
  }
  return sold;
}

it('never sells an hour past what it holds', () => {
  fc.assert(
    fc.property(parties, room, (wanted, sizes) => {
      inside(sell(wanted, capsFor(sizes))).forEach((people, hour) => {
        expect(people).toBeLessThanOrEqual(sizes[hour]);
      });
    })
  );
});

it('never turns away someone who would fit', () => {
  fc.assert(
    fc.property(parties, room, slot, (wanted, sizes, next) => {
      const caps = capsFor(sizes);
      const sold = sell(wanted, caps);
      const people = leftFor(sold, next, caps);
      const spare = inside([...sold, { slot: next, people }])
        .map((count, hour) => sizes[hour] - count)
        .slice(next.start, next.start + next.hours);
      // Taking every seat offered fills the tightest hour of the visit exactly.
      expect(Math.min(...spare)).toBe(0);
    })
  );
});

it('caps an hour nothing starts in at the smallest session still running', () => {
  const caps = computeHourlyCaps([
    at({ start: 0, hours: 3 }, 0, 20),
    at({ start: 1, hours: 2 }, 0, 10),
  ]);
  expect([...caps.values()].sort()).toEqual([10, 10, 20]);
  expect(poolSpotsLeftForSlot(at({ start: 2, hours: 1 }), new Map(), caps)).toBe(10);
});

it('counts another location separately', () => {
  const caps = computeHourlyCaps([
    at({ start: 0, hours: 2 }, 0, 10),
    { ...at({ start: 0, hours: 2 }, 0, 10), location: 'Elsewhere' },
  ]);
  const full = computeHourlyOccupancy([at({ start: 0, hours: 2 }, 10)]);
  const next = at({ start: 1, hours: 1 });
  expect(poolSpotsLeftForSlot(next, full, caps)).toBe(0);
  expect(poolSpotsLeftForSlot({ ...next, location: 'Elsewhere' }, full, caps)).toBe(10);
});
