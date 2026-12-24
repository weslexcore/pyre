import { expect, it } from 'vitest';
import { buildPooledBookingModel } from './booking-model';
import type { EventItem } from './types';

/** A session on one day: start hour, length in hours, capacity, people booked. */
type Session = [start: number, hours: number, capacity: number, booked: number];

/** Spots offered per start hour, shortest duration first. */
function spotsByStart(sessions: Session[], tag = 'Open Hours') {
  const events = sessions.map(
    ([start, hours, capacity, booked]): EventItem => ({
      id: `${start}-${hours}`,
      title: tag,
      description: '',
      date: 'Thu, December 24, 2026',
      time: '',
      location: 'Pyre',
      isoDate: new Date(Date.UTC(2026, 11, 24, start + 5)).toISOString(),
      durationMinutes: hours * 60,
      totalSpots: capacity,
      spotsRemaining: capacity - booked,
      tags: [tag],
    })
  );
  return Object.fromEntries(
    [...buildPooledBookingModel(events).optionsById].map(([id, options]) => [
      id.split('-')[0],
      options.map((option) => option.spotsLeft),
    ])
  );
}

// December 24, 2026, one person working. The site offered 1 + 8 more spots at
// 9am and 8 more at 10am, with 10 and 12 people already booked into those hours.
it('shares a capacity of 10 between overlapping sessions', () => {
  expect(
    spotsByStart([
      [8, 1, 10, 0],
      [8, 2, 10, 1],
      [9, 1, 10, 9],
      [9, 2, 10, 0],
      [10, 1, 10, 10],
      [10, 2, 10, 2],
      [11, 1, 10, 0],
    ])
  ).toEqual({ 8: [9, 0], 9: [0, 0], 10: [0, 0], 11: [8, 0] });
});

it('follows the capacity up when it grows during the day', () => {
  expect(
    spotsByStart([
      [12, 1, 10, 0],
      [12, 2, 10, 4],
      [13, 1, 20, 0],
      [13, 2, 20, 0],
      [14, 1, 20, 0],
    ])
  ).toEqual({ 12: [6, 6], 13: [16, 16], 14: [20, 0] });
});

it('follows the capacity down when it shrinks during the day', () => {
  expect(
    spotsByStart([
      [15, 1, 20, 0],
      [15, 2, 20, 4],
      [16, 1, 10, 0],
    ])
  ).toEqual({ 15: [16, 6], 16: [6, 0] });
});

it('sells a session larger than 20 to its own capacity', () => {
  expect(spotsByStart([[18, 3, 40, 15]], 'Social')).toEqual({ 18: [25] });
});

it('does not let a small long session hold down the shorter ones', () => {
  expect(
    spotsByStart([
      [10, 1, 20, 2],
      [10, 2, 20, 1],
      [10, 3, 2, 2],
    ])
  ).toEqual({ 10: [15, 15, 0] });
});
