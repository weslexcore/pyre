import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostSession, SessionBooking } from '@/lib/momence/host-api';

const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

let due: { session_id: number; tags: string[]; ends_at: string }[] = [];
/** Due too, but past the limit of one run. */
let waiting = 0;
let kept: { session_id: number }[] = [];
const upsert = vi.fn(async (_rows: unknown, _options: unknown) => ({ error: null }));
const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({ error: null }));
/** The events to read are the query with an order; the other asks if there are any. */
function table() {
  let ordered = false;
  const query: Record<string, unknown> = { upsert };
  for (const step of ['select', 'eq', 'neq', 'lt', 'or']) query[step] = () => query;
  query.order = () => {
    ordered = true;
    return query;
  };
  query.limit = async () => ({
    data: ordered ? due : kept,
    count: ordered ? due.length + waiting : null,
    error: null,
  });
  return query;
}
vi.mock('@/lib/db', () => ({ getDb: () => ({ from: table, rpc }) }));

const fetchHostSessions = vi.fn(
  async (_window: { startAfter: string; startBefore: string }): Promise<HostSession[]> => []
);
const fetchSessionBookings = vi.fn(async (_id: number): Promise<SessionBooking[]> => []);
vi.mock('@/lib/momence/host-api', async (original) => ({
  ...(await original<typeof import('@/lib/momence/host-api')>()),
  fetchHostSessions,
  fetchSessionBookings,
}));
vi.spyOn(console, 'error').mockImplementation(() => {});

const { MomenceApiError } = await import('@/lib/momence/host-api');
const { checkedInEmails, eventRows, syncEventAttendance } = await import('./event-attendance');

const ctx = { dryRun: false, timeRemainingMs: () => 60_000 };
const session = (change: Partial<HostSession>): HostSession => ({
  id: 1,
  name: 'Sound bath',
  startsAt: ago(3),
  endsAt: ago(1),
  isDraft: false,
  bookingCount: 4,
  tags: [{ id: 5, name: 'Sound Bath' }],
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
  vi.resetAllMocks();
  upsert.mockResolvedValue({ error: null });
  rpc.mockResolvedValue({ error: null });
  fetchHostSessions.mockResolvedValue([]);
  fetchSessionBookings.mockResolvedValue([booking({})]);
  due = [];
  waiting = 0;
  kept = [{ session_id: 1 }];
});

it('keeps tags in lower case, each once, and no session nobody booked', () => {
  const tags = [' Sound Bath', 'sound bath', 'Guided', ' '].map((name, id) => ({ id, name }));
  const endsAt = '2026-12-21T00:30:00.000Z';
  expect(
    eventRows([
      session({ endsAt, tags }),
      session({ id: 2, endsAt, tags: undefined }),
      session({ id: 3, bookingCount: 0 }),
    ])
  ).toEqual([
    { session_id: 1, tags: ['guided', 'sound bath'], ends_at: endsAt },
    // Untagged is said too, so that a tag taken off goes.
    { session_id: 2, tags: [], ends_at: endsAt },
  ]);
});

it('counts everyone checked in once, not those who cancelled or never showed', () => {
  expect(
    checkedInEmails([
      booking({}),
      booking({ id: 2 }),
      booking({ id: 3, checkedIn: false, member: { id: 8, email: 'no-show@example.com' } }),
      booking({ id: 4, cancelledAt: ago(30), member: { id: 9, email: 'gone@example.com' } }),
      booking({ id: 5, member: { id: 10, email: null } }),
    ])
  ).toEqual(['ana@example.com']);
});

describe('the hourly job', () => {
  const listedFrom = () => Date.parse(fetchHostSessions.mock.calls[0][0].startAfter);

  it('lists the past week, but everything the first time and when forced', async () => {
    await syncEventAttendance(ctx);
    expect(Date.now() - listedFrom()).toBeLessThan(8 * 24 * HOUR);
    fetchHostSessions.mockClear();
    await syncEventAttendance({ ...ctx, force: true });
    expect(new Date(listedFrom()).getUTCFullYear()).toBe(2025);
    fetchHostSessions.mockClear();
    kept = [];
    await syncEventAttendance(ctx);
    expect(new Date(listedFrom()).getUTCFullYear()).toBe(2025);
  });

  it('reads an event again a day later, and only then is done with it', async () => {
    due = [
      { session_id: 1, tags: ['guided'], ends_at: ago(1) },
      { session_id: 2, tags: ['guided'], ends_at: ago(25) },
    ];
    waiting = 30;
    expect(await syncEventAttendance(ctx)).toEqual({ events: 0, read: 2, failed: 0, left: 30 });
    expect(rpc.mock.calls.map(([, args]) => [args.p_session, args.p_settled])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  it('leaves an event that could not be read for the next tick, and goes on', async () => {
    due = [1, 2, 3, 4, 5].map((session_id) => ({
      session_id,
      tags: ['guided'],
      ends_at: ago(1),
    }));
    fetchSessionBookings.mockImplementation(async (id) => {
      if (id === 1) throw new MomenceApiError('down', 502);
      // Taken off the calendar.
      if (id === 2) throw new MomenceApiError('gone', 404);
      return [booking({})];
    });
    expect(await syncEventAttendance(ctx)).toMatchObject({ read: 4, failed: 1, left: 0 });
    const saved = new Map(rpc.mock.calls.map(([, args]) => [args.p_session, args.p_emails]));
    expect(saved.has(1)).toBe(false);
    expect(saved.get(2)).toEqual([]);
    expect(saved.get(5)).toEqual(['ana@example.com']);
  });

  it('still reads who came when the sessions cannot be listed', async () => {
    due = [{ session_id: 1, tags: ['guided'], ends_at: ago(1) }];
    fetchHostSessions.mockRejectedValue(new MomenceApiError('down', 502));
    expect(await syncEventAttendance(ctx)).toMatchObject({ events: null, read: 1 });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('stops when time is short, and saves nothing on a dry run', async () => {
    due = [{ session_id: 1, tags: ['guided'], ends_at: ago(1) }];
    fetchHostSessions.mockResolvedValue([session({})]);
    let left = 20_000;
    const timeRemainingMs = () => {
      left -= 5_000;
      return left;
    };
    expect(await syncEventAttendance({ dryRun: false, timeRemainingMs })).toEqual({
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
