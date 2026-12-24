import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  resend: vi.fn(),
  suppressed: vi.fn(),
  claim: vi.fn(),
  release: vi.fn(),
  record: vi.fn(),
  allowed: vi.fn(),
  live: vi.fn(),
  unsubscribeUrl: vi.fn(),
}));
vi.mock('./resend', () => ({ getResend: () => ({ emails: { send: mocks.resend } }) }));
vi.mock('./suppression', () => ({ isSuppressed: mocks.suppressed }));
vi.mock('./send-log', () => ({
  claimSend: mocks.claim,
  releaseSend: mocks.release,
  recordSend: mocks.record,
  attachResendId: vi.fn(),
}));
vi.mock('./dev-mode', () => ({
  getEmailGate: async () => ({ isLive: mocks.live, isAllowed: mocks.allowed }),
}));
vi.mock('./unsubscribe-token', () => ({ buildUnsubscribeUrl: mocks.unsubscribeUrl }));
vi.mock('./templates/render', () => ({
  composeEmail: async (_: string, props: object) => ({
    subject: 'Hello',
    html: JSON.stringify(props),
  }),
}));

import { type SendTemplateArgs, sendTemplate } from './send';

type Args = Partial<SendTemplateArgs<'partner-member-confirm'>>;
const send = (args: Args = {}) =>
  sendTemplate({
    to: 'guest@example.com',
    template: 'partner-member-confirm',
    props: {} as SendTemplateArgs<'partner-member-confirm'>['props'],
    ...args,
  });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.resend.mockResolvedValue({ data: { id: 're_1' }, error: null });
  mocks.suppressed.mockResolvedValue(false);
  mocks.claim.mockResolvedValue({ outcome: 'claimed', id: 'claim-1' });
  mocks.live.mockReturnValue(true);
  mocks.allowed.mockReturnValue(false);
  mocks.unsubscribeUrl.mockReturnValue('https://pyre.example/unsubscribe?t=1');
});

describe('sendTemplate', () => {
  it('never sends marketing to someone who unsubscribed, and still sends them what they booked', async () => {
    mocks.suppressed.mockResolvedValue(true);
    expect(await send({ kind: 'marketing' })).toMatchObject({ reason: 'unsubscribed' });
    expect(mocks.resend).not.toHaveBeenCalled();

    expect(await send({ kind: 'transactional' })).toMatchObject({ status: 'sent' });
    expect(mocks.resend).toHaveBeenCalledOnce();
  });

  it('gives marketing a one-click unsubscribe, and does not send it without one', async () => {
    await send({ kind: 'marketing' });
    expect(mocks.resend.mock.calls[0][0]).toMatchObject({
      headers: {
        'List-Unsubscribe': '<https://pyre.example/unsubscribe?t=1>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      html: expect.stringContaining('https://pyre.example/unsubscribe?t=1'),
    });

    mocks.resend.mockClear();
    mocks.unsubscribeUrl.mockReturnValue(null);
    expect(await send({ kind: 'marketing' })).toMatchObject({ status: 'skipped' });
    expect(mocks.resend).not.toHaveBeenCalled();
  });

  it.each(['duplicate', 'unavailable'])(
    'does not send when the send key is %s',
    async (outcome) => {
      mocks.claim.mockResolvedValue({ outcome });
      expect(await send({ sendKey: 'journey:1:welcome' })).toMatchObject({ status: 'skipped' });
      expect(mocks.resend).not.toHaveBeenCalled();
    }
  );

  it('frees the send key when Resend fails, so a later run can retry', async () => {
    mocks.resend.mockResolvedValue({ data: null, error: { message: 'down' } });
    await expect(send({ sendKey: 'journey:1:welcome' })).rejects.toThrow('down');
    expect(mocks.release).toHaveBeenCalledWith('claim-1');
  });

  it('keeps a template that is not live to whitelisted addresses, copies included', async () => {
    mocks.live.mockReturnValue(false);
    expect(await send()).toMatchObject({ reason: 'template-not-live' });
    expect(mocks.resend).not.toHaveBeenCalled();

    mocks.allowed.mockImplementation((to: string) => to.endsWith('@pyresauna.com'));
    await send({ to: 'staff@pyresauna.com', cc: ['partner@example.com', 'desk@pyresauna.com'] });
    expect(mocks.resend.mock.calls[0][0]).toMatchObject({ cc: ['desk@pyresauna.com'] });
  });
});
