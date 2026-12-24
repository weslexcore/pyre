import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
let dbAvailable = true;
vi.mock('@/lib/db', () => ({
  getDb: () => (dbAvailable ? { rpc: (...args: unknown[]) => rpc(...args) } : null),
}));

const dispatchTrigger = vi.fn(async () => {});
vi.mock('@/lib/triggers/dispatch', () => ({
  dispatchTrigger: (...args: unknown[]) => dispatchTrigger(...(args as [])),
}));
const waitUntil = vi.fn();
vi.mock('@vercel/functions', () => ({ waitUntil: (p: unknown) => waitUntil(p) }));

const { isMailingList, subscribeToMailingList } = await import('./subscribe');

beforeEach(() => {
  dbAvailable = true;
  rpc.mockReset().mockResolvedValue({ data: [], error: null });
  dispatchTrigger.mockClear();
  waitUntil.mockClear();
});

describe('subscribeToMailingList', () => {
  it('adds a newsletter sign-up to the newsletter list', async () => {
    const result = await subscribeToMailingList({
      email: ' A@Example.com ',
      list: 'newsletter',
      source: 'website_form',
    });
    expect(result).toEqual({ outcome: 'subscribed' });
    expect(rpc).toHaveBeenCalledWith('newsletter_subscribe', {
      p_email: 'a@example.com',
      p_lists: ['newsletter'],
      p_source: 'website_form',
      p_first_name: null,
      p_last_name: null,
      p_phone: null,
    });
  });

  it('puts a volunteer on both lists and passes names through', async () => {
    await subscribeToMailingList({
      email: 'v@example.com',
      list: 'volunteer',
      source: 'volunteer',
      firstName: 'Vee',
      phone: '(757) 555-0123',
    });
    expect(rpc.mock.calls[0][1]).toMatchObject({
      p_lists: ['newsletter', 'volunteer'],
      p_first_name: 'Vee',
      p_phone: '+17575550123',
    });
  });

  it('reports the list unavailable without a database or when the write fails', async () => {
    dbAvailable = false;
    expect(
      await subscribeToMailingList({ email: 'a@example.com', list: 'newsletter', source: 'x' })
    ).toEqual({ outcome: 'unavailable', reason: 'no-db' });

    dbAvailable = true;
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } });
    expect(
      await subscribeToMailingList({ email: 'a@example.com', list: 'newsletter', source: 'x' })
    ).toEqual({ outcome: 'unavailable', reason: 'db-error' });
  });
});

describe('the mailing-list-joined trigger', () => {
  it('fires in the background with the lists a new address joined', async () => {
    rpc.mockResolvedValue({ data: ['newsletter', 'volunteer'], error: null });
    await subscribeToMailingList({
      email: ' V@Example.com ',
      list: 'volunteer',
      source: 'Volunteer',
    });
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(dispatchTrigger).toHaveBeenCalledWith({
      type: 'mailing-list-joined',
      email: 'v@example.com',
      lists: ['newsletter', 'volunteer'],
      source: 'volunteer',
    });
  });

  it('does not fire for a repeat sign-up', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    await subscribeToMailingList({ email: 'a@example.com', list: 'newsletter', source: 'x' });
    expect(dispatchTrigger).not.toHaveBeenCalled();
  });

  it('does not fire for Momence customers or imports', async () => {
    rpc.mockResolvedValue({ data: ['newsletter'], error: null });
    await subscribeToMailingList({ email: 'a@example.com', list: 'newsletter', source: 'momence' });
    await subscribeToMailingList({
      email: 'b@example.com',
      list: 'newsletter',
      source: 'mailchimp-import',
    });
    expect(dispatchTrigger).not.toHaveBeenCalled();
  });

  it('does not fire when the database answers in the old shape (nothing)', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await subscribeToMailingList({ email: 'a@example.com', list: 'newsletter', source: 'x' });
    expect(dispatchTrigger).not.toHaveBeenCalled();
  });
});

describe('isMailingList', () => {
  it('knows the lists', () => {
    expect(isMailingList('newsletter')).toBe(true);
    expect(isMailingList('volunteer')).toBe(true);
    expect(isMailingList('everyone')).toBe(false);
    expect(isMailingList(undefined)).toBe(false);
  });
});
