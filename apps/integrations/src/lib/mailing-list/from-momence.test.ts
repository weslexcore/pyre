import { beforeEach, describe, expect, it, vi } from 'vitest';

const members = Array.from({ length: 250 }, (_, i) => ({
  email: `Guest${i}@example.com`,
  customerTags: i % 2 ? [{ id: 1, name: 'VIP' }] : [],
  phoneNumber: i % 2 ? `(212) 555-${String(i).padStart(4, '0')}` : null,
}));
const fetchMembersFiltered = vi.fn(async ({ page }: { page: number }) => ({
  members: members.slice(page * 100, (page + 1) * 100),
  totalCount: members.length,
}));
const rpc = vi.fn(async (_name: string, args: { p_people: Record<string, unknown> }) => ({
  data: Object.keys(args.p_people).length,
  error: null,
}));
const redis = { get: vi.fn(async (): Promise<unknown> => null), set: vi.fn() };
vi.mock('@/lib/momence/host-api', () => ({ fetchMembersFiltered }));
vi.mock('@/lib/db', () => ({ getDb: () => ({ rpc }) }));
vi.mock('@pyre/webhook-core', () => ({ getRedis: () => redis }));

const { detailsByEmail, refreshFromMomence, storedPhone } = await import('./from-momence');
const ctx = { dryRun: false, timeRemainingMs: () => 60_000 };

beforeEach(() => vi.clearAllMocks());

describe('a stored phone number', () => {
  it('is written one way, or kept as given when it is not a plain number', () => {
    expect(storedPhone('757-555-0123')).toBe('+17575550123');
    expect(storedPhone(' 555-0123 ext 4 ')).toBe('555-0123 ext 4');
    expect(storedPhone('  ')).toBeNull();
    expect(storedPhone(null)).toBeNull();
  });

  it('goes with the tags, by lower-case email', () => {
    expect(
      detailsByEmail([
        {
          email: ' Ana@Example.com',
          phoneNumber: '7575550123',
          customerTags: [{ id: 1, name: 'VIP' }],
        },
        // No tags is said too, so that the ones they had come off.
        { email: 'ben@example.com', phoneNumber: '', customerTags: [] },
      ])
    ).toEqual({
      'ana@example.com': { phone: '+17575550123', tags: ['VIP'] },
      'ben@example.com': { phone: null, tags: [] },
    });
  });
});

describe('the daily refresh', () => {
  it('reads every page, saves what it read, and is done for the day', async () => {
    expect(await refreshFromMomence(ctx)).toEqual({ found: 250, changed: 250, finished: true });
    expect(fetchMembersFiltered.mock.calls.map(([{ page }]) => page)).toEqual([0, 1, 2]);
    expect(redis.set).toHaveBeenCalledOnce();
    redis.get.mockResolvedValueOnce({ finishedAt: 'today' });
    expect(await refreshFromMomence(ctx)).toEqual({ skipped: 'already-done' });
  });

  it('stops when time is short, and is not done for the day', async () => {
    let left = 20_000;
    const timeRemainingMs = () => {
      left -= 4_000;
      return left;
    };
    expect(await refreshFromMomence({ dryRun: false, timeRemainingMs })).toMatchObject({
      finished: false,
      found: 100,
    });
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('saves nothing on a dry run', async () => {
    expect(await refreshFromMomence({ ...ctx, dryRun: true })).toMatchObject({ found: 250 });
    expect(rpc).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });
});
