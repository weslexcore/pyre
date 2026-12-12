import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LostFoundItemRow, LostFoundNoticeRow } from '@/lib/db';
import type { RosterRow } from '@/lib/notifications/recipients';

// The roster, the two settings and both senders are the boundaries of the
// claim alert; the recipient rules between them run for real.
const listStaff = vi.fn();
const settings: Record<string, unknown> = {};
const sendToEach = vi.fn();
const createNotifications = vi.fn();

vi.mock('@/lib/auth/access', () => ({ listStaff: () => listStaff() }));
vi.mock('@/lib/settings/store', () => ({ getSetting: async (key: string) => settings[key] }));
vi.mock('@/lib/email/send-each', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/email/send-each')>('@/lib/email/send-each');
  return { ...actual, sendToEach: (...args: unknown[]) => sendToEach(...args) };
});
vi.mock('@/lib/notifications/notify', () => ({
  createNotifications: (...args: unknown[]) => createNotifications(...args),
}));

const { itemLabelFor, notifyStaffOfClaim } = await import('./notify');

function item(fields: Partial<LostFoundItemRow>): LostFoundItemRow {
  return { title: 'Black water bottle', ...fields } as LostFoundItemRow;
}

describe('itemLabelFor', () => {
  it('is the title staff typed, which is written to be recognised', () => {
    expect(itemLabelFor(item({ title: '  Black water bottle  ' }))).toBe('Black water bottle');
  });

  // This is the subject line of an email to a guest, composed after the item
  // row is already saved. A blank title used to reach toLowerCase() through a
  // missing category label and take a whole session blast down with it.
  it('still says something when the title is blank', () => {
    expect(itemLabelFor(item({ title: '   ' }))).toBe('item');
    expect(itemLabelFor({} as LostFoundItemRow)).toBe('item');
  });
});

describe('notifyStaffOfClaim', () => {
  const db = {} as SupabaseClient;
  const claimed = {
    id: 'item-1',
    reference: 'LF-0042',
    title: 'Black water bottle',
  } as LostFoundItemRow;
  const notice = {
    id: 'notice-1',
    email: 'guest@example.test',
    name: 'Alex Rivera',
    session_name: null,
    session_starts_at: null,
  } as LostFoundNoticeRow;

  function staff(id: string, fields: Partial<RosterRow> = {}): RosterRow {
    return {
      id,
      email: `${id}@pyre.test`,
      display_name: id,
      active: true,
      is_admin: false,
      is_shift_lead: false,
      pages: ['/admin/lost-found'],
      ...fields,
    };
  }

  beforeEach(() => {
    listStaff
      .mockReset()
      .mockResolvedValue([
        staff('admin', { is_admin: true, pages: [] }),
        staff('lead'),
        staff('manager', { pages: ['/admin/lost-found', 'lost-found:manage'] }),
      ]);
    sendToEach
      .mockReset()
      .mockImplementation(async (to: string[]) =>
        to.map((email) => ({ to: email, status: 'sent' }))
      );
    createNotifications.mockReset().mockResolvedValue(1);
    settings['lost_found.claimAlertRecipients'] = ['lead@pyre.test'];
    settings['lost_found.claimAlertChannels'] = ['email'];
  });

  it('emails only the chosen people when email is the only channel', async () => {
    await notifyStaffOfClaim(db, claimed, notice, 'https://ops.test');
    expect(sendToEach).toHaveBeenCalledTimes(1);
    expect(sendToEach.mock.calls[0][0]).toEqual(['lead@pyre.test']);
    const build = sendToEach.mock.calls[0][1] as (to: string) => { sendKey: string };
    expect(build('lead@pyre.test').sendKey).toBe('lost-found-claimed:notice-1:lead@pyre.test');
    expect(createNotifications).not.toHaveBeenCalled();
  });

  it('only notifies in the app when that is the only channel', async () => {
    settings['lost_found.claimAlertChannels'] = ['in_app'];
    expect(await notifyStaffOfClaim(db, claimed, notice, 'https://ops.test')).toBe(0);
    expect(sendToEach).not.toHaveBeenCalled();
    expect(createNotifications).toHaveBeenCalledWith(db, ['lead@pyre.test'], {
      kind: 'lost_found_claim',
      title: 'Alex Rivera claimed the black water bottle',
      body: 'LF-0042. Set it aside for their next visit.',
      href: '/admin/lost-found/item-1',
      source: { type: 'lost_found_notice', id: 'notice-1' },
      supersede: true,
      expiresAt: expect.any(String),
    });
  });

  it('does both when both channels are on', async () => {
    settings['lost_found.claimAlertChannels'] = ['email', 'in_app'];
    expect(await notifyStaffOfClaim(db, claimed, notice, 'https://ops.test')).toBe(1);
    expect(sendToEach.mock.calls[0][0]).toEqual(['lead@pyre.test']);
    expect(createNotifications.mock.calls[0][1]).toEqual(['lead@pyre.test']);
  });

  it('falls back to admins plus lost-found:manage over the chosen channels', async () => {
    settings['lost_found.claimAlertRecipients'] = [];
    settings['lost_found.claimAlertChannels'] = ['in_app'];
    await notifyStaffOfClaim(db, claimed, notice, 'https://ops.test');
    expect(createNotifications.mock.calls[0][1]).toEqual(['admin@pyre.test', 'manager@pyre.test']);
    expect(sendToEach).not.toHaveBeenCalled();
  });
});
