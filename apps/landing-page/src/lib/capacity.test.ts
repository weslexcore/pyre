// Never more people in the space than it holds, in any hour, whatever mix of
// one, two and three hour sessions is sold.
import fc from 'fast-check';
import { expect, it } from 'vitest';
import {
  computeHourlyCaps,
  computeHourlyOccupancy,
  MAX_OCCUPANCY,
  type OccupancySession,
  ownPoolSpotsLeftForSlot,
  poolSpotsLeftForSlot,
} from './capacity';

const OPENS = Date.UTC(2026, 7, 21, 14);
const HOURS = [0, 1, 2, 3, 4, 5, 6, 7];

const session = fc.record({
  start: fc.integer({ min: 0, max: 5 }),
  hours: fc.constantFrom(1, 2, 3),
});
type Slot = { start: number; hours: number };

const at = ({ start, hours }: Slot, booked: number, totalSpots?: number): OccupancySession => ({
  isoDate: new Date(OPENS + start * 60 * 60 * 1000).toISOString(),
  durationMinutes: hours * 60,
  location: 'Pyre',
  booked,
  totalSpots,
});

/** People inside during each hour, counted one hour at a time. */
const inside = (sold: { slot: Slot; people: number }[]) =>
  HOURS.map((hour) =>
    sold
      .filter(({ slot }) => slot.start <= hour && hour < slot.start + slot.hours)
      .reduce((sum, { people }) => sum + people, 0)
  );

/** Guests arrive one party at a time, and each buys only if the site offers the seats. */
function sell(
  parties: { slot: Slot; people: number }[],
  left: (sold: OccupancySession[], slot: Slot) => number
) {
  const sold: typeof parties = [];
  for (const party of parties) {
    const booked = sold.map(({ slot, people }) => at(slot, people));
    if (left(booked, party.slot) >= party.people) sold.push(party);
  }
  return sold;
}

const parties = fc.array(fc.record({ slot: session, people: fc.integer({ min: 1, max: 9 }) }), {
  maxLength: 40,
});

const sharedLeft = (sold: OccupancySession[], slot: Slot) =>
  poolSpotsLeftForSlot(at(slot, 0), computeHourlyOccupancy(sold));

it('never sells an hour past what the space holds', () => {
  fc.assert(
    fc.property(parties, (wanted) => {
      expect(Math.max(...inside(sell(wanted, sharedLeft)))).toBeLessThanOrEqual(MAX_OCCUPANCY);
    })
  );
});

it('never turns away someone who would fit', () => {
  fc.assert(
    fc.property(parties, session, (wanted, slot) => {
      const sold = sell(wanted, sharedLeft);
      const left = sharedLeft(
        sold.map((party) => at(party.slot, party.people)),
        slot
      );
      const filled = inside([...sold, { slot, people: left }]);
      // Taking every seat offered fills the busiest hour of the visit exactly.
      expect(Math.max(...filled.slice(slot.start, slot.start + slot.hours))).toBe(MAX_OCCUPANCY);
    })
  );
});

it('keeps an event with its own room to its own size', () => {
  fc.assert(
    fc.property(parties, fc.integer({ min: 9, max: 60 }), (wanted, size) => {
      const caps = computeHourlyCaps(wanted.map(({ slot }) => at(slot, 0, size)));
      const sold = sell(wanted, (booked, slot) =>
        ownPoolSpotsLeftForSlot(at(slot, 0), computeHourlyOccupancy(booked), caps)
      );
      expect(Math.max(...inside(sold))).toBeLessThanOrEqual(size);
    })
  );
});

it('counts another location separately', () => {
  const full = computeHourlyOccupancy([at({ start: 0, hours: 2 }, MAX_OCCUPANCY)]);
  expect(poolSpotsLeftForSlot(at({ start: 1, hours: 1 }, 0), full)).toBe(0);
  expect(
    poolSpotsLeftForSlot({ ...at({ start: 1, hours: 1 }, 0), location: 'Elsewhere' }, full)
  ).toBe(MAX_OCCUPANCY);
});
