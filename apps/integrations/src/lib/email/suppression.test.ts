import { beforeEach, describe, expect, it, vi } from 'vitest';

const markResendContactUnsubscribed = vi.fn(async (_email: string) => {});
let insertResult: { error: { message: string; code?: string } | null };
let lookupResult: { data: unknown; error: { message: string } | null };
let dbAvailable = true;

const db = {
  from: () => ({
    insert: async () => insertResult,
    select: () => ({ eq: () => ({ maybeSingle: async () => lookupResult }) }),
  }),
};

vi.mock('@/lib/db', () => ({ getDb: () => (dbAvailable ? db : null) }));
vi.mock('./audience', () => ({
  markResendContactUnsubscribed: (email: string) => markResendContactUnsubscribed(email),
}));

const { isSuppressed, lookupSuppression, suppressEmail } = await import('./suppression');

beforeEach(() => {
  markResendContactUnsubscribed.mockClear();
  dbAvailable = true;
});

describe('suppressEmail', () => {
  it('mirrors a new suppression to Resend', async () => {
    insertResult = { error: null };
    await suppressEmail({ email: 'A@Example.com', reason: 'unsubscribe', source: 'test' });
    expect(markResendContactUnsubscribed).toHaveBeenCalledWith('a@example.com');
  });

  it('never writes an unsubscribe back to Resend when it came from there', async () => {
    // Writing it back to Resend fires contact.updated again: a loop.
    insertResult = { error: null };
    await suppressEmail({
      email: 'a@example.com',
      reason: 'unsubscribe',
      source: 'resend-contact',
      from: 'resend',
    });
    expect(markResendContactUnsubscribed).not.toHaveBeenCalled();
  });

  it('does not mirror again when the address was already suppressed', async () => {
    // The echo of our own Resend update arriving back through contact.updated.
    insertResult = { error: { message: 'duplicate key value', code: '23505' } };
    await suppressEmail({
      email: 'a@example.com',
      reason: 'unsubscribe',
      source: 'resend-contact',
    });
    expect(markResendContactUnsubscribed).not.toHaveBeenCalled();
  });

  it('throws when the insert fails', async () => {
    insertResult = { error: { message: 'boom' } };
    await expect(
      suppressEmail({ email: 'a@example.com', reason: 'bounce', source: 'test' })
    ).rejects.toThrow('boom');
  });
});

describe('lookupSuppression and isSuppressed', () => {
  it('answers from the table', async () => {
    lookupResult = { data: { id: '1' }, error: null };
    expect(await lookupSuppression('a@example.com')).toBe(true);
    lookupResult = { data: null, error: null };
    expect(await lookupSuppression('a@example.com')).toBe(false);
    expect(await isSuppressed('a@example.com')).toBe(false);
  });

  it('is unknown without the table, and isSuppressed fails closed', async () => {
    lookupResult = { data: null, error: { message: 'down' } };
    expect(await lookupSuppression('a@example.com')).toBeNull();
    expect(await isSuppressed('a@example.com')).toBe(true);
    dbAvailable = false;
    expect(await lookupSuppression('a@example.com')).toBeNull();
    expect(await isSuppressed('a@example.com')).toBe(true);
  });
});
