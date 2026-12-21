import { describe, expect, it, vi } from 'vitest';

vi.mock('@vercel/functions', () => ({ waitUntil: vi.fn() }));

import type { RosterRow } from '@/lib/notifications/recipients';
import { reminderRecipients } from './reminders';

function person(email: string, extra: Partial<RosterRow> = {}): RosterRow {
  return {
    id: email,
    email,
    display_name: email.split('@')[0],
    active: true,
    is_admin: false,
    is_shift_lead: false,
    pages: ['board:founders'],
    ...extra,
  };
}

describe('reminderRecipients', () => {
  const roster = [
    person('wes@pyre.example'),
    person('jo@pyre.example', { pages: ['board:rentals'] }),
    person('gone@pyre.example', { active: false }),
  ];

  it('keeps people who can still open the board, once each', () => {
    expect(
      reminderRecipients(
        roster,
        { remind_emails: ['Wes@pyre.example', 'wes@pyre.example', 'jo@pyre.example'] },
        'founders'
      )
    ).toEqual(['wes@pyre.example']);
  });

  it('drops people no longer on the roster or no longer active', () => {
    expect(
      reminderRecipients(
        roster,
        { remind_emails: ['gone@pyre.example', 'stranger@x.example'] },
        'founders'
      )
    ).toEqual([]);
  });
});
