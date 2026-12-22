import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionBooking } from '@/lib/momence/host-api';
import type { MomenceEvent } from '@/lib/momence-events';

const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

let due: { session_id: number; tags: string[]; ends_at: string }[] = [];
const upsert = vi.fn(async (_rows: unknown, _options: unknown) => ({ error: null }));
const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({ error: null }));
/** The query for the events to read: any filters, then the rows above. */
const query: Record<string, unknown> = { upsert };
for (const step of ['select', 'eq', 'neq', 'lt', 'or', 'order']) query[step] = () => query;
query.limit = async () => ({ data: due, error: null });
vi.mock('@/lib/db', () => ({ getDb: () => ({ from: () => query, rpc }) }));

const fetchMomenceEvents = vi.fn(async (): Promise<MomenceEvent[]> => []);
vi.mock('@/lib/momence-events', () => ({ fetchMomenceEvents }));
const fetchSessionBookings = vi.fn(async (_id: number): Promise<SessionBooking[]> => []);
const fetchHostMember = vi.fn();
vi.mock('@/lib/momence/host-api', async (original) => ({
  ...(await original<typeof import('@/lib/momence/host-api')>()),
  fetchSessionBookings,
  fetchHostMember,
}));
vi.spyOn(console, 'error').mockImplementation(() => {});

const { MomenceApiError } = await import('@/lib/momence/host-api');
const { checkedInEmails, eventRows, eventTagNames, syncEventAttendance } = await import(
  './event-attendance'
);

const ctx = { dryRun: false, timeRemainingMs: () => 60_000 };
const event = (change: Partial<MomenceEvent>): MomenceEvent => ({
  id: 1,
  title: 'Sound bath',
  dateTime: '2026-12-20T23:00:00.000Z',
  duration: 90,
  tags: ['Sound Bath'],
  ...change,
});
const booking = (change: Partial<SessionBooking>): SessionBooking => ({
  id: 1,
  checkedIn: true,
  ticketsBought: 1,
  cancelledAt: null,
  member: { id: 7, email: 'Ana@Example.com' },
  ...change,
});

beforeEach(() => {
  vi.clearAllMocks();
  due = [];
});

describe('the events that are kept', () => {
  it('have their tags in lower case, each once, however the feed gives them', () => {
    expect(eventTagNames([' Sound Bath', 'sound bath', { name: 'Guided' }, null, ' '])).toEqual([
      'guided',
      'sound bath',
    ]);
    expect(eventTagNames(undefined)).toEqual([]);
  });

  it('end when they end, and leave out what will not happen', () => {
    expect(
      eventRows([
        event({}),
        event({ id: 2, isCancelled: true }),
        event({ id: 3, isDeleted: true }),
        event({ id: 4, dateTime: 'soon' }),
      ])
    ).toEqual([{ session_id: 1, tags: ['sound bath'], ends_at: '2026-12-21T00:30:00.000Z' }]);
  });
});

describe('who came', () => {
  it('is everyone checked in, once, not those who cancelled or never showed', async () => {
    fetchSessionBookings.mockResolvedValueOnce([
      booking({}),
      booking({ id: 2 }),
      booking({ id: 3, checkedIn: false, member: { id: 8, email: 'no-show@example.com' } }),
      booking({ id: 4, cancelledAt: ago(30), member: { id: 9, email: 'gone@example.com' } }),
    ]);
    expect(await checkedInEmails(1, new Map())).toEqual(['ana@example.com']);
  });

  it('is looked up, once a person, when a booking has no address', async () => {
    fetchSessionBookings.mockResolvedValue([
      booking({ member: { id: 7 } }),
      booking({ id: 2, member: { id: 8 } }),
    ]);
    fetchHostMember.mockImplementation(async (id: number) => {
      if (id === 8) throw new MomenceApiError('deleted', 404);
      return { email: 'Ana@Example.com' };
    });
    const known = new Map<string, string>();
    expect(await checkedInEmails(1, known)).toEqual(['ana@example.com']);
    expect(await checkedInEmails(2, known)).toEqual(['ana@example.com']);
    expect(fetchHostMember).toHaveBeenCalledTimes(2);
  });

  it('is unknown, not nobody, when Momence does not answer', async () => {
    fetchSessionBookings.mockResolvedValue([booking({ member: { id: 7 } })]);
    fetchHostMember.mockRejectedValue(new MomenceApiError('down', 502));
    await expect(checkedInEmails(1, new Map())).rejects.toThrow('down');
    fetchSessionBookings.mockResolvedValue([booking({ member: null })]);
    await expect(checkedInEmails(1, new Map())).rejects.toThrow("doesn't say whose");
  });
});

describe('the hourly job', () => {
  it('reads an event again a day later, and only then is done with it', async () => {
    due = [
      { session_id: 1, tags: ['guided'], ends_at: ago(1) },
      { session_id: 2, tags: ['guided'], ends_at: ago(25) },
    ];
    fetchSessionBookings.mockResolvedValue([booking({})]);
    expect(await syncEventAttendance(ctx)).toEqual({ events: 0, read: 2, failed: 0, left: 0 });
    expect(rpc.mock.calls.map(([, args]) => [args.p_session, args.p_settled])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  it('leaves an event that could not be read for the next tick, and goes on', async () => {
    due = [1, 2, 3].map((session_id) => ({ session_id, tags: ['guided'], ends_at: ago(1) }));
    fetchSessionBookings.mockImplementation(async (id) => {
      if (id === 1) throw new MomenceApiError('down', 502);
      // Taken off the calendar.
      if (id === 2) throw new MomenceApiError('gone', 404);
      return [booking({})];
    });
    expect(await syncEventAttendance(ctx)).toMatchObject({ read: 2, failed: 1 });
    expect(rpc.mock.calls.map(([, args]) => [args.p_session, args.p_emails])).toEqual([
      [2, []],
      [3, ['ana@example.com']],
    ]);
  });

  it('still reads who came when the feed is down', async () => {
    due = [{ session_id: 1, tags: ['guided'], ends_at: ago(1) }];
    fetchMomenceEvents.mockRejectedValueOnce(new Error('down'));
    fetchSessionBookings.mockResolvedValue([booking({})]);
    expect(await syncEventAttendance(ctx)).toMatchObject({ events: null, read: 1 });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('stops when time is short, and saves nothing on a dry run', async () => {
    due = [{ session_id: 1, tags: ['guided'], ends_at: ago(1) }];
    fetchMomenceEvents.mockResolvedValue([event({})]);
    expect(await syncEventAttendance({ dryRun: false, timeRemainingMs: () => 5_000 })).toEqual({
      events: 1,
      read: 0,
      failed: 0,
      left: 1,
    });
    upsert.mockClear();
    expect(await syncEventAttendance({ ...ctx, dryRun: true })).toEqual({ events: 1, due: 1 });
    expect(upsert).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });
});
