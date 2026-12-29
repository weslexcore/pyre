import { beforeEach, describe, expect, it, vi } from 'vitest';

const createCampaign = vi.fn();
vi.mock('@pyre/webhook-core', () => ({
  createCampaign: (...args: unknown[]) => createCampaign(...args),
}));
vi.mock('@/lib/campaigns/server', () => ({ LANDING_ORIGIN: 'https://pyresauna.com' }));

const { ensureNewsletterCampaign } = await import('./campaign');
const { slugifyCampaign } = await import('@/lib/campaigns/slug');

// 9 PM on the 22nd in Richmond, already the 23rd in UTC.
const AT = new Date('2026-12-23T02:00:00Z');
const ensure = (campaign: string) =>
  ensureNewsletterCampaign({ id: 'n1', campaign }, 'editor@example.com', AT);

describe('ensureNewsletterCampaign', () => {
  beforeEach(() => {
    createCampaign.mockReset().mockResolvedValue({ ok: true, campaign: {} });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('makes a newsletter campaign for the month of a monthly issue', async () => {
    expect(await ensure('newsletter-2027-02')).toBe(true);
    expect(createCampaign).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Newsletter 2027-02',
        type: 'newsletter',
        startsAt: '2027-02-01',
        endsAt: '2027-02-28',
        createdBy: 'editor@example.com',
      })
    );
  });

  it('starts any other issue on the day, by the bathhouse clock', async () => {
    await ensure('full-moon');
    expect(createCampaign).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Full moon', startsAt: '2026-12-22', endsAt: '' })
    );
  });

  it.each(['newsletter-2027-02', 'newsletter-2027-13', 'full-moon', 'full_moon'])(
    'files %s under the slug its links report to',
    async (slug) => {
      await ensure(slug);
      expect(slugifyCampaign(createCampaign.mock.calls[0][0].name)).toBe(slugifyCampaign(slug));
    }
  );

  it('leaves a campaign that exists as it is', async () => {
    createCampaign.mockResolvedValue({ ok: false, reason: 'slug_taken', existing: {} });
    expect(await ensure('full-moon')).toBe(true);
    expect(createCampaign).toHaveBeenCalledTimes(1);
  });

  it('never throws when the campaign store is down', async () => {
    createCampaign.mockResolvedValue({ ok: false, reason: 'storage_unavailable' });
    expect(await ensure('full-moon')).toBe(false);
    createCampaign.mockRejectedValue(new Error('timeout'));
    expect(await ensure('full-moon')).toBe(false);
  });
});
