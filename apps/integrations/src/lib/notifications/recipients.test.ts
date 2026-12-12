import { describe, expect, it } from 'vitest';
import {
  adminEmails,
  boardRecipients,
  canOpenSchedule,
  claimAlertRecipients,
  dashboardRecipients,
  nameFor,
  pageAlertCandidates,
  type RosterRow,
  sopUpdateRecipients,
} from './recipients';

function person(overrides: Partial<RosterRow> & { id: string }): RosterRow {
  return {
    email: `${overrides.id}@pyre.test`,
    display_name: overrides.id,
    active: true,
    is_admin: false,
    is_shift_lead: false,
    pages: [],
    ...overrides,
  };
}

const roster: RosterRow[] = [
  // Admins hold their pages like everyone else.
  person({ id: 'admin', is_admin: true, pages: ['/admin/sops', '/admin/schedule'] }),
  person({ id: 'lead', is_shift_lead: true, pages: ['/admin/sops', '/admin/schedule'] }),
  person({ id: 'staff', pages: ['/admin/sops'] }),
  person({ id: 'nosops', pages: ['/admin/schedule'] }),
  // Left: off the schedule with no admin flag or grants, so no dashboard.
  person({ id: 'gone', active: false, pages: [] }),
  person({ id: 'noemail', email: null }),
];

describe('dashboardRecipients / adminEmails', () => {
  it('keeps dashboard users with an email', () => {
    expect(dashboardRecipients(roster).map((r) => r.id)).toEqual([
      'admin',
      'lead',
      'staff',
      'nosops',
    ]);
    expect(adminEmails(roster)).toEqual(['admin@pyre.test']);
  });

  it('keeps people off the schedule who still use the dashboard', () => {
    const offSchedule = [
      person({ id: 'owner', active: false, is_admin: true }),
      person({ id: 'marketing', active: false, pages: ['/admin/campaigns'] }),
    ];
    expect(dashboardRecipients(offSchedule).map((r) => r.id)).toEqual(['owner', 'marketing']);
    expect(adminEmails(offSchedule)).toEqual(['owner@pyre.test']);
  });
});

describe('sopUpdateRecipients', () => {
  const sop = {
    view_roles: ['shift_lead' as const],
    edit_roles: ['admin' as const],
    view_emails: ['staff@pyre.test'],
    edit_emails: [],
    archived: false,
  };

  it('needs the SOP page and a view grant; admins with the page always qualify', () => {
    expect(sopUpdateRecipients(roster, sop)).toEqual([
      'admin@pyre.test',
      'lead@pyre.test',
      'staff@pyre.test',
    ]);
  });

  it('drops people who hold the page but not the document', () => {
    expect(sopUpdateRecipients(roster, { ...sop, view_emails: [] })).toEqual([
      'admin@pyre.test',
      'lead@pyre.test',
    ]);
  });
});

describe('canOpenSchedule / nameFor', () => {
  it('reads the schedule grant, admins included', () => {
    expect(canOpenSchedule(roster[0])).toBe(true);
    expect(canOpenSchedule(person({ id: 'bare', is_admin: true }))).toBe(false);
    expect(canOpenSchedule(roster[2])).toBe(false);
    expect(canOpenSchedule(roster[3])).toBe(true);
  });

  it('falls back from roster name to the email local part', () => {
    expect(nameFor(roster, 'LEAD@pyre.test')).toBe('lead');
    expect(nameFor(roster, 'stranger@elsewhere.test')).toBe('stranger');
    expect(nameFor(roster, null)).toBe('Someone');
  });
});

describe('boardRecipients', () => {
  const boardRoster: RosterRow[] = [
    person({ id: 'boss', is_admin: true, pages: ['/admin/boards'] }),
    // An admin without the page hears about no board.
    person({ id: 'bookkeeper', is_admin: true, pages: ['/admin/business'] }),
    person({ id: 'cofounder', pages: ['/admin/boards'] }),
    person({ id: 'community', pages: ['board:rentals'] }),
    person({ id: 'attendant', pages: ['/admin/shift-notes'] }),
    // Left: off the schedule and their grants taken away.
    person({ id: 'former', pages: [], active: false }),
    // Off the schedule but still holding the page — still works the boards.
    person({ id: 'advisor', pages: ['/admin/boards'], active: false }),
  ];

  it('reaches the page grant, admins included, and that board\u2019s own grant', () => {
    expect(boardRecipients(boardRoster, 'rentals').sort()).toEqual([
      'advisor@pyre.test',
      'boss@pyre.test',
      'cofounder@pyre.test',
      'community@pyre.test',
    ]);
  });

  it('does not wake a single-board grantee about another board', () => {
    // The whole point of board:rentals: the founders' task board stays out
    // of this person's inbox as well as out of their nav.
    expect(boardRecipients(boardRoster, 'goals').sort()).toEqual([
      'advisor@pyre.test',
      'boss@pyre.test',
      'cofounder@pyre.test',
    ]);
  });

  it('skips people with no board access and people off the roster', () => {
    const reached = boardRecipients(boardRoster, 'rentals');
    expect(reached).not.toContain('attendant@pyre.test');
    expect(reached).not.toContain('bookkeeper@pyre.test');
    expect(reached).not.toContain('former@pyre.test');
  });
});

describe('claimAlertRecipients', () => {
  const lostFoundRoster: RosterRow[] = [
    person({ id: 'owner', is_admin: true, pages: [] }),
    person({ id: 'desk', pages: ['/admin/lost-found'] }),
    person({ id: 'manager', pages: ['/admin/lost-found', 'lost-found:manage'] }),
    // Can use the dashboard, but not the lost-and-found page.
    person({ id: 'cook', pages: ['/admin/inventory'] }),
    // Left: off the schedule and their grants taken away.
    person({ id: 'former', pages: [], active: false }),
  ];
  const fallback = ['owner@pyre.test', 'manager@pyre.test'];

  it('offers admins and people who can open the page', () => {
    expect(pageAlertCandidates(lostFoundRoster, '/admin/lost-found').map((r) => r.id)).toEqual([
      'owner',
      'desk',
      'manager',
    ]);
  });

  it('reaches only the people chosen, leaving out unlisted admins and managers', () => {
    expect(claimAlertRecipients(lostFoundRoster, [' Desk@pyre.test '])).toEqual(['desk@pyre.test']);
  });

  it('drops a chosen person who can no longer open the page or has left', () => {
    expect(
      claimAlertRecipients(lostFoundRoster, [
        'desk@pyre.test',
        'cook@pyre.test',
        'former@pyre.test',
      ])
    ).toEqual(['desk@pyre.test']);
  });

  it('falls back to admins plus lost-found:manage with nobody chosen', () => {
    expect(claimAlertRecipients(lostFoundRoster, [])).toEqual(fallback);
  });

  it('falls back when nobody chosen is still eligible', () => {
    expect(
      claimAlertRecipients(lostFoundRoster, ['cook@pyre.test', 'stranger@elsewhere.test'])
    ).toEqual(fallback);
  });
});
