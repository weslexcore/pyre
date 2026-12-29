import { describe, expect, it, vi } from 'vitest';
import type { RosterRow } from '@/lib/notifications/recipients';

vi.mock('@/lib/db', () => ({ getDb: () => null }));

const { absolutizePlainPaths, emailDigest, MAX_RECIPIENTS, parseEmailInput, resolveRecipients } =
  await import('./email');

function row(
  display_name: string,
  email: string | null,
  extra: Partial<RosterRow> = {}
): RosterRow {
  return {
    id: display_name,
    display_name,
    email,
    active: true,
    is_admin: false,
    is_shift_lead: false,
    pages: [],
    ...extra,
  };
}

const ROSTER: RosterRow[] = [
  row('Wes McLaughlin', 'wes@pyre.test', { is_admin: true }),
  row('Sarah Lee', 'Sarah@Pyre.test', { is_shift_lead: true }),
  row('Sarah Kim', 'skim@pyre.test'),
  row('Jordan Park', 'jordan@pyre.test', { is_shift_lead: true }),
  row('Old Timer', 'old@pyre.test', { active: false }),
  row('No Email', null),
];

describe('resolveRecipients', () => {
  it('resolves me, full names, unique first names and staff emails', () => {
    expect(
      resolveRecipients(ROSTER, 'WES@pyre.test', ['me', 'sarah lee', 'Jordan', 'skim@PYRE.test'])
    ).toEqual({
      ok: true,
      recipients: ['jordan@pyre.test', 'sarah@pyre.test', 'skim@pyre.test', 'wes@pyre.test'],
    });
  });

  it('expands groups and dedupes', () => {
    expect(resolveRecipients(ROSTER, 'wes@pyre.test', ['shift leads', 'Jordan Park'])).toEqual({
      ok: true,
      recipients: ['jordan@pyre.test', 'sarah@pyre.test'],
    });
    expect(resolveRecipients(ROSTER, 'wes@pyre.test', ['admins'])).toEqual({
      ok: true,
      recipients: ['wes@pyre.test'],
    });
    const everyone = resolveRecipients(ROSTER, 'wes@pyre.test', ['everyone']);
    expect(everyone).toEqual({
      ok: true,
      recipients: ['jordan@pyre.test', 'sarah@pyre.test', 'skim@pyre.test', 'wes@pyre.test'],
    });
  });

  it('refuses anyone outside the active roster, and the whole email with them', () => {
    const outside = resolveRecipients(ROSTER, 'wes@pyre.test', ['me', 'vendor@supplies.com']);
    expect(outside).toMatchObject({ ok: false, unknown: ['vendor@supplies.com'] });
    expect(outside.ok === false && outside.error).toContain('Jordan Park');
    expect(outside.ok === false && outside.error).not.toContain('jordan@pyre.test');
    expect(resolveRecipients(ROSTER, 'wes@pyre.test', ['old@pyre.test'])).toMatchObject({
      ok: false,
    });
    expect(resolveRecipients(ROSTER, 'wes@pyre.test', ['Old Timer'])).toMatchObject({ ok: false });
  });

  it('refuses a first name more than one person has', () => {
    expect(resolveRecipients(ROSTER, 'wes@pyre.test', ['Sarah'])).toMatchObject({
      ok: false,
      unknown: ['Sarah'],
    });
  });

  it('refuses "me" when the sender is not on the roster', () => {
    expect(resolveRecipients(ROSTER, 'stranger@pyre.test', ['me'])).toMatchObject({ ok: false });
  });
});

describe('parseEmailInput', () => {
  it('trims and folds the subject to one line', () => {
    expect(
      parseEmailInput({ to: [' me '], subject: ' Re-order\nlist ', bodyMd: ' - towels ' })
    ).toEqual({ ok: true, email: { to: ['me'], subject: 'Re-order list', bodyMd: '- towels' } });
  });

  it('keeps plain only when it is exactly true', () => {
    const base = { to: ['me'], subject: 's', bodyMd: 'b' };
    expect(parseEmailInput({ ...base, plain: true })).toEqual({
      ok: true,
      email: { ...base, plain: true },
    });
    expect(parseEmailInput({ ...base, plain: false })).toEqual({ ok: true, email: base });
    expect(parseEmailInput({ ...base, plain: 'yes' })).toEqual({ ok: true, email: base });
  });

  it('shares the chat only when it is exactly true', () => {
    const base = { to: ['me'], subject: 's', bodyMd: 'b' };
    expect(parseEmailInput({ ...base, shareChat: true })).toEqual({
      ok: true,
      email: { ...base, shareChat: true },
    });
    expect(parseEmailInput({ ...base, shareChat: 'yes' })).toEqual({ ok: true, email: base });
  });

  it('needs recipients, a subject and a body, within limits', () => {
    expect(parseEmailInput({ to: [], subject: 's', bodyMd: 'b' }).ok).toBe(false);
    expect(parseEmailInput({ to: ['me'], subject: ' ', bodyMd: 'b' }).ok).toBe(false);
    expect(parseEmailInput({ to: ['me'], subject: 's', bodyMd: '' }).ok).toBe(false);
    expect(parseEmailInput({ to: ['me'], subject: 'x'.repeat(151), bodyMd: 'b' }).ok).toBe(false);
    expect(
      parseEmailInput({ to: Array(MAX_RECIPIENTS + 1).fill('me'), subject: 's', bodyMd: 'b' }).ok
    ).toBe(false);
  });
});

describe('emailDigest', () => {
  it('is stable for the same email and changes with content or recipients', () => {
    const email = { to: ['me'], subject: 's', bodyMd: 'b' };
    const a = emailDigest(email, ['a@pyre.test']);
    expect(emailDigest({ ...email, to: ['someone else'] }, ['a@pyre.test'])).toBe(a);
    expect(emailDigest({ ...email, bodyMd: 'c' }, ['a@pyre.test'])).not.toBe(a);
    expect(emailDigest(email, ['b@pyre.test'])).not.toBe(a);
  });

  it('tells a plain email from the branded one with the same words', () => {
    const email = { to: ['me'], subject: 's', bodyMd: 'b' };
    expect(emailDigest({ ...email, plain: true }, ['a@pyre.test'])).not.toBe(
      emailDigest(email, ['a@pyre.test'])
    );
  });
});

describe('absolutizePlainPaths', () => {
  it('makes dashboard paths absolute and leaves everything else', () => {
    const origin = 'https://x.test';
    expect(
      absolutizePlainPaths('See /admin/inventory.\n/admin\n(/admin/sops/a) and/or 1/admin', origin)
    ).toBe(
      'See https://x.test/admin/inventory.\nhttps://x.test/admin\n(https://x.test/admin/sops/a) and/or 1/admin'
    );
    expect(absolutizePlainPaths('https://x.test/admin/inventory /administer', origin)).toBe(
      'https://x.test/admin/inventory /administer'
    );
  });
});
