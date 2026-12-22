import { beforeEach, describe, expect, it, vi } from 'vitest';

const members = Array.from({ length: 250 }, (_, i) => ({
  email: `Guest${i}@example.com`,
  phoneNumber: i % 2 ? `+1212555${String(i).padStart(4, '0')}` : null,
}));
const fetchMembersFiltered = vi.fn(async ({ page }: { page: number }) => ({
  members: members.slice(page * 100, (page + 1) * 100),
  totalCount: members.length,
}));
vi.mock('./host-api', () => ({ fetchMembersFiltered }));
vi.mock('@pyre/webhook-core', () => ({ getRedis: () => null }));

beforeEach(() => vi.resetModules());

describe('phone numbers', () => {
  it('reads every page once, by lower-case email, and keeps them', async () => {
    const { cachedPhones, loadPhones } = await import('./phones');
    expect(await cachedPhones()).toBeNull();
    const phones = await loadPhones();
    expect(Object.keys(phones)).toHaveLength(125);
    expect(phones['guest249@example.com']).toBe('+12125550249');
    expect(fetchMembersFiltered).toHaveBeenCalledTimes(3);
    expect(await cachedPhones()).toEqual(phones);
  });

  it('keeps nothing when Momence stops part way', async () => {
    const { cachedPhones, loadPhones } = await import('./phones');
    fetchMembersFiltered.mockRejectedValueOnce(new Error('down'));
    await expect(loadPhones()).rejects.toThrow('down');
    expect(await cachedPhones()).toBeNull();
  });
});
