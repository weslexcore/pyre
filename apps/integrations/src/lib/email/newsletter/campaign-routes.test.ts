// That starting a newsletter, and sending or scheduling one, makes its
// campaign: for the slug the saved issue carries by then.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const ISSUE = { id: '3f0c1f52-6f0e-4b43-9d0c-0f0b8d6f3a11', campaign: 'full-moon' };
const ensureNewsletterCampaign = vi.hoisted(() => vi.fn(async () => false));
const approveSend = vi.hoisted(() => vi.fn());
vi.mock('@/lib/email/newsletter/campaign', () => ({ ensureNewsletterCampaign }));
vi.mock('@/lib/email/newsletter/admin', () => ({
  createIssue: async () => ({ ok: true, issue: ISSUE }),
  listIssues: vi.fn(),
  getIssue: async () => ISSUE,
  approveSend,
}));
vi.mock('@/lib/email/newsletter/continue', () => ({ sendNewsletters: async () => ({}) }));
vi.mock('@/lib/email/dev-mode', () => ({ getEmailGate: async () => ({ isLive: () => true }) }));
vi.mock('@/lib/http/route', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/http/route')>()),
  beginMutation: async (_cookies: unknown, request: Request) => ({
    db: {},
    email: 'admin@example.com',
    gate: { access: { isAdmin: true } },
    body: await request.json(),
  }),
}));

const create = await import('@/pages/api/admin/newsletters/index');
const send = await import('@/pages/api/admin/newsletters/[id]/send');

const call = (route: { POST: unknown }, body: unknown = {}) =>
  (route.POST as (context: unknown) => Promise<Response>)({
    cookies: {},
    params: { id: ISSUE.id },
    request: new Request('https://x.test', { method: 'POST', body: JSON.stringify(body) }),
  });

describe('a newsletter and its campaign', () => {
  beforeEach(() => {
    ensureNewsletterCampaign.mockClear();
    approveSend.mockReset().mockResolvedValue({ ok: true, issue: ISSUE });
  });

  it('is made with the draft, which is there even if the campaign is not', async () => {
    expect((await call(create)).status).toBe(201);
    expect(ensureNewsletterCampaign).toHaveBeenCalledWith(ISSUE, 'admin@example.com');
  });

  it('is made when it is sent, and dated for when it is scheduled', async () => {
    expect((await call(send)).status).toBe(200);
    expect(ensureNewsletterCampaign).toHaveBeenCalledWith(ISSUE, 'admin@example.com', undefined);
    await call(send, { sendAfter: '2099-01-05T14:00:00Z' });
    expect(ensureNewsletterCampaign).toHaveBeenLastCalledWith(
      ISSUE,
      'admin@example.com',
      new Date('2099-01-05T14:00:00Z')
    );
  });

  it('is not made for one that was refused', async () => {
    approveSend.mockResolvedValue({ ok: false, status: 400, error: 'No subject' });
    expect((await call(send)).status).toBe(400);
    expect(ensureNewsletterCampaign).not.toHaveBeenCalled();
  });
});
