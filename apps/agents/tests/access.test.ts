// The access rules the knowledge assistant applies on the agent side: role
// selection from session auth, scope parsing from the dashboard's header,
// and SOP grant evaluation (a mirror of the dashboard's canViewSop). The
// SQL side of the same rules lives in knowledge_search() and is exercised
// against a local database, not here.

import { describe, expect, it } from 'vitest';
import { canViewSop, type SopRow } from '../agent/lib/knowledge/sops';
import { knowledgeModelOf } from '../agent/lib/models';
import {
  cardMentionOf,
  DEFAULT_KNOWLEDGE_SCOPE,
  emailRunOf,
  intelligenceOf,
  parseKnowledgeScope,
  resolveRole,
  routineRunOf,
} from '../agent/lib/role';

const principal = (attributes: Record<string, string>) => ({
  authenticator: 'channel-secret',
  principalId: 'pyre-integrations',
  principalType: 'service',
  attributes,
});

describe('intelligenceOf', () => {
  const asked = (intelligence?: string) =>
    principal({ agent: 'knowledge', scope: '{}', ...(intelligence ? { intelligence } : {}) });

  it('follows the message being answered, not the one that opened the session', () => {
    expect(intelligenceOf({ initiator: asked('low'), current: asked('high') })).toBe('high');
    expect(intelligenceOf({ initiator: asked('high'), current: asked('medium') })).toBe('medium');
    expect(intelligenceOf({ initiator: asked('low'), current: asked() })).toBe('medium');
  });

  it('reads the opening message when there is no other', () => {
    expect(intelligenceOf({ initiator: asked('medium'), current: null })).toBe('medium');
  });

  it('is medium for anything else', () => {
    expect(intelligenceOf(undefined)).toBe('medium');
    expect(intelligenceOf({ initiator: asked('xhigh'), current: null })).toBe('medium');
  });
});

describe('knowledgeModelOf', () => {
  it('is Haiku, Sonnet or Opus by the level, and Sonnet when none was chosen', () => {
    const on = (intelligence?: string) =>
      knowledgeModelOf({
        initiator: principal({ agent: 'knowledge', ...(intelligence ? { intelligence } : {}) }),
        current: null,
      });
    expect(on('low')).toContain('haiku');
    expect(on('medium')).toContain('sonnet');
    expect(on('high')).toContain('opus');
    expect(on()).toContain('sonnet');
  });
});

describe('resolveRole', () => {
  it('defaults to the scheduler with no auth, or no agent attribute', () => {
    expect(resolveRole(undefined).role).toBe('scheduler');
    expect(resolveRole({ initiator: principal({}), current: null }).role).toBe('scheduler');
  });

  it('runs as the knowledge assistant only when the initiator says so', () => {
    const scope = JSON.stringify({ role: 'shift_lead', email: 'Sam@PyreSauna.com', water: true });
    const resolved = resolveRole({
      initiator: principal({ agent: 'knowledge', scope }),
      current: principal({}),
    });
    expect(resolved.role).toBe('knowledge');
    expect(resolved.scope).toEqual({
      role: 'shift_lead',
      email: 'sam@pyresauna.com',
      shiftNotes: null,
      incidents: null,
      water: true,
      schedule: false,
      scheduleManage: false,
      scheduleTimesheet: false,
      scheduleChanges: false,
      boards: false,
      inventory: false,
      web: false,
      reads: [],
      approval: 'settings',
      toolsOff: [],
    });
  });

  it('answers each person in a shared conversation within their own scope', () => {
    const owner = JSON.stringify({ role: 'admin', email: 'ana@pyresauna.com', water: true });
    const guest = JSON.stringify({ role: 'staff', email: 'sam@pyresauna.com' });
    const shared = resolveRole({
      initiator: principal({ agent: 'knowledge', scope: owner }),
      current: principal({ agent: 'knowledge', scope: guest }),
    });
    expect(shared.role).toBe('knowledge');
    expect(shared.scope).toMatchObject({ role: 'staff', email: 'sam@pyresauna.com', water: false });
    expect(shared.owner).toBe('ana@pyresauna.com');
    // A follow-up with no scope of its own falls back to the opener's.
    const plain = resolveRole({
      initiator: principal({ agent: 'knowledge', scope: owner }),
      current: principal({}),
    });
    expect(plain.scope).toMatchObject({ role: 'admin', email: 'ana@pyresauna.com' });
  });

  it('never lets a follow-up caller widen or flip the initiator', () => {
    const resolved = resolveRole({
      initiator: principal({}),
      current: principal({
        agent: 'knowledge',
        scope: JSON.stringify({ role: 'admin', shiftNotes: 'all' }),
      }),
    });
    expect(resolved.role).toBe('scheduler');
  });
});

describe('parseKnowledgeScope', () => {
  it('falls back to staff-only SOPs on garbage', () => {
    expect(parseKnowledgeScope('not json')).toEqual(DEFAULT_KNOWLEDGE_SCOPE);
    expect(parseKnowledgeScope(null)).toEqual(DEFAULT_KNOWLEDGE_SCOPE);
    expect(parseKnowledgeScope({ role: 'owner', shiftNotes: 'everyone', water: 'yes' })).toEqual(
      DEFAULT_KNOWLEDGE_SCOPE
    );
  });

  it('keeps only the recognised values', () => {
    expect(
      parseKnowledgeScope({
        role: 'admin',
        email: ' A@B.co ',
        shiftNotes: 'mine',
        incidents: 'all',
        water: true,
        schedule: true,
        scheduleManage: true,
        scheduleTimesheet: true,
        scheduleChanges: true,
        boards: true,
        inventory: true,
        web: false,
        reads: ['checklist_runs', 'lost_found', 'lost_found', 'Bad Op', 7, 'x'.repeat(60)],
        approval: 'ask',
        toolsOff: ['schedule', 'bogus', 'web'],
      })
    ).toEqual({
      role: 'admin',
      email: 'a@b.co',
      shiftNotes: 'mine',
      incidents: 'all',
      water: true,
      schedule: true,
      scheduleManage: true,
      scheduleTimesheet: true,
      scheduleChanges: true,
      boards: true,
      inventory: true,
      web: false,
      reads: ['checklist_runs', 'lost_found'],
      approval: 'ask',
      toolsOff: ['web', 'schedule'],
    });
  });

  it("reads the chat's approval mode, and the settings when it names none", () => {
    expect(parseKnowledgeScope({ approval: 'auto' }).approval).toBe('auto');
    expect(parseKnowledgeScope({ approval: 'yes' }).approval).toBe('settings');
    expect(parseKnowledgeScope({}).approval).toBe('settings');
    expect(parseKnowledgeScope({ toolsOff: 'web' }).toolsOff).toEqual([]);
  });

  it('treats the schedule grant as a strict boolean', () => {
    expect(parseKnowledgeScope({ schedule: 'true' }).schedule).toBe(false);
    expect(parseKnowledgeScope({ schedule: 1 }).schedule).toBe(false);
    expect(parseKnowledgeScope({ schedule: true }).schedule).toBe(true);
  });

  it('treats the schedule manage grant as a strict boolean', () => {
    expect(parseKnowledgeScope({ scheduleManage: 'true' }).scheduleManage).toBe(false);
    expect(parseKnowledgeScope({ scheduleManage: true }).scheduleManage).toBe(true);
  });

  it('treats the timesheet and change-log grants as strict booleans', () => {
    expect(parseKnowledgeScope({ scheduleTimesheet: 'true' }).scheduleTimesheet).toBe(false);
    expect(parseKnowledgeScope({ scheduleTimesheet: true }).scheduleTimesheet).toBe(true);
    expect(parseKnowledgeScope({ scheduleChanges: 1 }).scheduleChanges).toBe(false);
    expect(parseKnowledgeScope({ scheduleChanges: true }).scheduleChanges).toBe(true);
  });

  it('treats the boards grant as a strict boolean', () => {
    expect(parseKnowledgeScope({ boards: 'true' }).boards).toBe(false);
    expect(parseKnowledgeScope({ boards: true }).boards).toBe(true);
  });

  it('treats the inventory grant as a strict boolean', () => {
    expect(parseKnowledgeScope({ inventory: 'true' }).inventory).toBe(false);
    expect(parseKnowledgeScope({ inventory: true }).inventory).toBe(true);
  });
});

describe('canViewSop', () => {
  const sop = (overrides: Partial<SopRow>): SopRow => ({
    id: '1',
    slug: 'doc',
    title: 'Doc',
    category: 'General',
    content_md: '',
    archived: false,
    view_roles: ['staff', 'shift_lead', 'admin'],
    edit_roles: ['admin'],
    view_emails: [],
    edit_emails: [],
    sort_order: 0,
    current_version: 1,
    updated_at: '2026-09-01T00:00:00Z',
    ...overrides,
  });
  const staff = { ...DEFAULT_KNOWLEDGE_SCOPE, email: 'sam@pyresauna.com' };
  const lead = { ...staff, role: 'shift_lead' as const };
  const admin = { ...staff, role: 'admin' as const };

  it('follows the role grants as a set, not a ladder', () => {
    const leadsOnly = sop({ view_roles: ['shift_lead'] });
    expect(canViewSop(staff, leadsOnly)).toBe(false);
    expect(canViewSop(lead, leadsOnly)).toBe(true);
    expect(canViewSop(staff, sop({ view_roles: ['staff'] }))).toBe(true);
    expect(canViewSop(lead, sop({ view_roles: ['staff'] }))).toBe(false);
  });

  it('honours named emails and the edit-implies-view rule', () => {
    expect(canViewSop(staff, sop({ view_roles: [], view_emails: ['sam@pyresauna.com'] }))).toBe(true);
    expect(canViewSop(staff, sop({ view_roles: [], edit_emails: ['sam@pyresauna.com'] }))).toBe(true);
    expect(canViewSop(staff, sop({ view_roles: [], edit_roles: ['staff'] }))).toBe(true);
    expect(canViewSop({ ...staff, email: '' }, sop({ view_roles: [], view_emails: [''] }))).toBe(false);
  });

  it('hides archived documents from everyone but admins', () => {
    const archived = sop({ archived: true });
    expect(canViewSop(staff, archived)).toBe(false);
    expect(canViewSop(lead, archived)).toBe(false);
    expect(canViewSop(admin, archived)).toBe(true);
    expect(canViewSop(admin, sop({ view_roles: [], edit_roles: [] }))).toBe(true);
  });
});

describe('routineRunOf', () => {
  const run = '6f1c2a9e-3b7d-4c55-9a10-2f4e8d1b7c33';

  it('reads the routine run off a knowledge session it opened', () => {
    expect(
      routineRunOf({ initiator: principal({ agent: 'knowledge', routine: run }), current: principal({}) })
    ).toBe(run);
  });

  it('is null for a person’s own conversation, another role, or a malformed id', () => {
    expect(routineRunOf({ initiator: principal({ agent: 'knowledge' }), current: principal({}) })).toBeNull();
    expect(
      routineRunOf({ initiator: principal({ agent: 'suggester', routine: run }), current: principal({}) })
    ).toBeNull();
    expect(
      routineRunOf({ initiator: principal({ agent: 'knowledge', routine: 'x' }), current: principal({}) })
    ).toBeNull();
  });
});

describe('cardMentionOf', () => {
  it('is the mention of the message being answered, in a session that takes several', () => {
    const first = '0b9f6c1e-5a2d-4e77-8c31-7d4a2e9b1f06';
    const second = '7d4a2e9b-5a2d-4e77-8c31-0b9f6c1e1f06';
    const initiator = principal({ agent: 'knowledge', cardMention: first });
    // A later comment on the same task: its own mention.
    expect(
      cardMentionOf({ initiator, current: principal({ agent: 'knowledge', cardMention: second }) })
    ).toBe(second);
    // A question typed into the conversation from the Pyre Agent page: none.
    expect(cardMentionOf({ initiator, current: principal({ agent: 'knowledge' }) })).toBeNull();
  });

  const run = '0b9f6c1e-5a2d-4e77-8c31-7d4a2e9b1f06';

  it('reads the mention off a knowledge session a task comment opened', () => {
    expect(
      cardMentionOf({ initiator: principal({ agent: 'knowledge', cardMention: run }), current: principal({}) })
    ).toBe(run);
  });

  it('is null for any other conversation, another role, or a malformed id', () => {
    expect(cardMentionOf({ initiator: principal({ agent: 'knowledge' }), current: principal({}) })).toBeNull();
    expect(
      cardMentionOf({ initiator: principal({ agent: 'suggester', cardMention: run }), current: principal({}) })
    ).toBeNull();
    expect(
      cardMentionOf({ initiator: principal({ agent: 'knowledge', cardMention: 'x' }), current: principal({}) })
    ).toBeNull();
  });
});

describe('emailRunOf', () => {
  const first = '0b9f6c1e-5a2d-4e77-8c31-7d4a2e9b1f06';
  const second = '7d4a2e9b-5a2d-4e77-8c31-0b9f6c1e1f06';

  it('is the email run of the message being answered, in a thread that takes several', () => {
    const initiator = principal({ agent: 'knowledge', emailRun: first });
    // A later email in the same thread: its own run.
    expect(emailRunOf({ initiator, current: principal({ agent: 'knowledge', emailRun: second }) })).toBe(second);
    // A question typed into the conversation from the Pyre Agent page: none.
    expect(emailRunOf({ initiator, current: principal({ agent: 'knowledge' }) })).toBeNull();
  });

  it('reads the run off a knowledge session an email opened', () => {
    expect(emailRunOf({ initiator: principal({ agent: 'knowledge', emailRun: first }), current: principal({}) })).toBe(first);
  });

  it('is null for any other conversation, another role, or a malformed id', () => {
    expect(emailRunOf({ initiator: principal({ agent: 'knowledge' }), current: principal({}) })).toBeNull();
    expect(emailRunOf({ initiator: principal({ agent: 'suggester', emailRun: first }), current: principal({}) })).toBeNull();
    expect(emailRunOf({ initiator: principal({ agent: 'knowledge', emailRun: 'x' }), current: principal({}) })).toBeNull();
  });

  it('is not a card mention, and a card mention is not an email run', () => {
    const auth = { initiator: principal({ agent: 'knowledge', emailRun: first }), current: principal({}) };
    expect(cardMentionOf(auth)).toBeNull();
    expect(
      emailRunOf({ initiator: principal({ agent: 'knowledge', cardMention: first }), current: principal({}) })
    ).toBeNull();
  });
});
