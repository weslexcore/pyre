import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type BlockContent, blockContentSchema } from '@/lib/email/journeys/schema';
import type { MomenceEvent } from '@/lib/momence-events';

const events: MomenceEvent[] = [
  { id: 7, title: 'Full Moon Sauna', dateTime: '2099-01-10T23:00:00Z', duration: 120 },
  { id: 8, title: 'Last Year', dateTime: '2020-01-10T23:00:00Z', duration: 120 },
];
vi.mock('@/lib/momence-events', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/momence-events')>()),
  fetchMomenceEvents: async () => events,
}));

let kinds: typeof import('./email-events');
beforeEach(async () => {
  vi.resetModules();
  kinds = await import('./email-events');
});

const withEvent = (eventId: number, extra = {}): BlockContent =>
  blockContentSchema.parse({
    type: 'blocks',
    subject: 'January',
    blocks: [{ type: 'event', eventId, ...extra }],
  });

describe('an event Pyre Agent puts in an email', () => {
  it('gets its details from Momence', async () => {
    expect(await kinds.withEventDetails(withEvent(7))).toMatchObject({
      ok: true,
      value: { blocks: [{ event: { id: 7, title: 'Full Moon Sauna' } }] },
    });
  });

  it('is refused when it is made up or over', async () => {
    for (const id of [8, 12345]) {
      expect(await kinds.withEventDetails(withEvent(id))).toMatchObject({ ok: false, status: 422 });
    }
  });

  it('does not block an edit once the email already had it', async () => {
    const event = {
      id: 8,
      title: 'Last Year',
      description: '',
      startsAt: '2020-01-10T23:00:00.000Z',
      date: 'Friday, January 10',
      time: '6:00 PM',
      location: 'Pyre Sauna',
      url: 'https://pyresauna.com/events/8',
    };
    expect(await kinds.withEventDetails(withEvent(8, { event }))).toMatchObject({ ok: true });
  });
});
