import { describe, expect, it } from 'vitest';
import type { EmailEventOption } from '@/lib/email/events/source';
import { shapeEmailEvents } from './email-events';

const option = (
  id: number,
  title: string,
  startsAt: string,
  special = false
): EmailEventOption => ({
  details: {
    id,
    title,
    description: 'x'.repeat(900),
    startsAt,
    date: 'a day',
    time: 'a time',
    location: 'Pyre Sauna',
    url: `https://pyresauna.com/events/${id}`,
  },
  tags: [],
  special,
  spotsLeft: 4,
});
const EVENTS = [
  option(1, 'Full Moon Sauna', '2027-01-11T01:00:00Z', true),
  option(2, 'Open Hours', '2027-01-06T15:00:00Z'),
];
const ids = (input: Record<string, unknown>) =>
  (shapeEmailEvents(EVENTS, input) as { events?: { eventId: number }[] }).events?.map(
    (e) => e.eventId
  );

describe('get_email_events', () => {
  it('filters by words, Eastern days and special events', () => {
    expect(ids({})).toEqual([1, 2]);
    expect(ids({ query: 'moon full' })).toEqual([1]);
    expect(ids({ specialOnly: true })).toEqual([1]);
    // 1 AM UTC on the 11th is still the 10th in Richmond.
    expect(ids({ from: '2027-01-10', to: '2027-01-10' })).toEqual([1]);
    expect(ids({ limit: 1 })).toEqual([1]);
    expect(shapeEmailEvents(EVENTS, { from: 'January' })).toHaveProperty('error');
  });
});
