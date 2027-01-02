// The granular schedule tools route through /api/agent/pyre as the person,
// which applies the dashboard's visibility. What the agent side owns: each
// read is refused before the network when the person lacks the Schedule
// page (and the change log its own grant), the email always comes from the
// scope, and the prompt tells the model what this person may see.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const postAgentApi = vi.fn(
  async (_path: string, _body: Record<string, unknown>, _signal?: AbortSignal) => ({
  status: 200,
  body: { ok: true } as Record<string, unknown>,
})
);
vi.mock('../agent/lib/api', () => ({ postAgentApi }));

const { areaOf } = await import('../agent/lib/knowledge/boards');
const { getAvailability, getDuties, getScheduleChanges, getScheduleRequests, getTimesheet } =
  await import('../agent/lib/knowledge/schedule-reads');
const { proposeAvailability, proposeRequestDecisions, proposeShiftCrew } = await import(
  '../agent/lib/knowledge/schedule-edits'
);
const { areaSkills } = await import('../agent/lib/knowledge/areas');
const { knowledgeInstructionsFor, scheduleAccessLine } = await import(
  '../agent/lib/prompts/knowledge'
);
const { DEFAULT_KNOWLEDGE_SCOPE } = await import('../agent/lib/role');

const EMPLOYEE = { ...DEFAULT_KNOWLEDGE_SCOPE, email: 'sam@pyresauna.com', schedule: true };

beforeEach(() => postAgentApi.mockClear());

describe('areaOf', () => {
  it('puts the reads on the Schedule page, not the manage grant', () => {
    expect(areaOf('schedule_requests')).toBe('schedule_read');
    expect(areaOf('schedule_availability')).toBe('schedule_read');
    expect(areaOf('schedule_duties')).toBe('schedule_read');
    expect(areaOf('schedule_timesheet')).toBe('schedule_read');
    expect(areaOf('schedule_changes')).toBe('schedule_changes');
    expect(areaOf('schedule_draft')).toBe('schedule');
  });

  it('puts orders on the Inventory page, reads and proposals alike', () => {
    expect(areaOf('inventory_orders')).toBe('inventory');
    expect(areaOf('propose', 'inventory_order.create')).toBe('inventory');
    expect(areaOf('propose', 'inventory_order.update')).toBe('inventory');
    expect(areaOf('propose', 'inventory_order.receive')).toBe('inventory');
    expect(areaOf('propose', 'board_card.create')).toBe('boards');
    expect(areaOf('propose', 'newsletter_section.change')).toBe('newsletters');
    expect(areaOf('propose', 'journey_section.change')).toBe('journeys');
    expect(areaOf('propose', 'email_template_section.change')).toBe('email_templates');
    expect(areaOf('propose', 'email_template.change')).toBe('email_templates');
    expect(areaOf('propose', 'subscriber.add')).toBe('subscribers');
    expect(areaOf('propose', 'segment.change')).toBe('subscribers');
  });

  it('keeps crew changes to schedule managers, and lets anyone on the schedule decide their own', () => {
    expect(areaOf('propose', 'schedule_crew.change')).toBe('schedule');
    expect(areaOf('propose', 'schedule_request.decide')).toBe('schedule_read');
    expect(areaOf('propose', 'schedule_availability.change')).toBe('schedule_read');
  });
});

describe('schedule edits', () => {
  const changes = [{ op: 'remove', shiftId: 'shift-1', person: 'Sam' }];

  it('refuse a crew change from someone who does not manage the schedule, before the network', async () => {
    expect(await proposeShiftCrew(EMPLOYEE, 'session-1', { changes })).toHaveProperty('error');
    expect(postAgentApi).not.toHaveBeenCalled();
    await proposeShiftCrew({ ...EMPLOYEE, scheduleManage: true }, 'session-1', { changes });
    expect(postAgentApi).toHaveBeenCalledWith(
      '/api/agent/pyre',
      {
        email: 'sam@pyresauna.com',
        sessionId: 'session-1',
        op: 'propose',
        input: { changes, kind: 'schedule_crew.change' },
        approval: 'settings',
      },
      undefined
    );
  });

  it("send the chat's approval mode with a proposal, for the route to decide by", async () => {
    await proposeAvailability({ ...EMPLOYEE, approval: 'ask' }, 'session-1', { changes: [] });
    expect(postAgentApi.mock.calls[0]?.[1]).toMatchObject({ op: 'propose', approval: 'ask' });
  });

  it('name the routine run they were made in, for the route to look up what it lets through', async () => {
    const routineRunId = '2f1c8f0e-6d0b-4a53-9f0e-0d6a5f0c1b2a';
    await proposeAvailability({ ...EMPLOYEE, approval: 'ask', routineRunId }, 'session-1', {
      changes: [],
    });
    expect(postAgentApi.mock.calls[0]?.[1]).toMatchObject({ approval: 'ask', routineRunId });
  });

  it('refuse, before the network, a schedule the person switched off for this chat', async () => {
    const off = { ...EMPLOYEE, schedule: false, toolsOff: ['schedule' as const] };
    const result = await proposeAvailability(off, 'session-1', { changes: [] });
    expect(result).toHaveProperty('error');
    expect(String((result as { error: string }).error)).toContain('switched off for this chat');
    expect(postAgentApi).not.toHaveBeenCalled();
  });

  it('let an employee propose their own request decisions and time off', async () => {
    await proposeRequestDecisions(EMPLOYEE, 'session-1', { decisions: [] });
    await proposeAvailability(EMPLOYEE, 'session-1', { changes: [] });
    expect(postAgentApi).toHaveBeenCalledTimes(2);
    expect(postAgentApi).toHaveBeenLastCalledWith(
      '/api/agent/pyre',
      expect.objectContaining({
        op: 'propose',
        input: { changes: [], kind: 'schedule_availability.change' },
      }),
      undefined
    );
  });

  it('refuse all of it without the Schedule page or a session', async () => {
    const scope = { ...EMPLOYEE, schedule: false };
    expect(await proposeRequestDecisions(scope, 'session-1', {})).toHaveProperty('error');
    expect(await proposeAvailability(scope, 'session-1', {})).toHaveProperty('error');
    expect(await proposeAvailability(EMPLOYEE, null, {})).toHaveProperty('error');
    expect(postAgentApi).not.toHaveBeenCalled();
  });
});

describe('schedule reads', () => {
  it('refuse without the Schedule page, before the network', async () => {
    const scope = { ...EMPLOYEE, schedule: false };
    for (const read of [getScheduleRequests, getAvailability, getDuties, getTimesheet]) {
      expect(await read(scope, {})).toHaveProperty('error');
    }
    expect(postAgentApi).not.toHaveBeenCalled();
  });

  it('go to /api/agent/pyre as the person in the scope', async () => {
    const signal = new AbortController().signal;
    await getScheduleRequests(EMPLOYEE, { status: 'decided', person: 'me' }, signal);
    expect(postAgentApi).toHaveBeenCalledWith(
      '/api/agent/pyre',
      {
        email: 'sam@pyresauna.com',
        sessionId: null,
        op: 'schedule_requests',
        input: { status: 'decided', person: 'me' },
      },
      signal
    );
  });

  it('need no manage grant for the reads', async () => {
    await getTimesheet(EMPLOYEE, {});
    expect(postAgentApi).toHaveBeenCalledTimes(1);
  });

  it('keep the change log to its own grant', async () => {
    expect(await getScheduleChanges(EMPLOYEE, {})).toHaveProperty('error');
    expect(postAgentApi).not.toHaveBeenCalled();
    await getScheduleChanges({ ...EMPLOYEE, scheduleChanges: true }, { entityType: 'shift' });
    expect(postAgentApi).toHaveBeenCalledTimes(1);
  });
});

describe('scheduleAccessLine', () => {
  it('tells the model what an employee, a manager, and timesheet access see', () => {
    expect(scheduleAccessLine(EMPLOYEE)).toContain(
      'only their own requests, time off, and preferences'
    );
    expect(scheduleAccessLine(EMPLOYEE)).toContain('Timesheet: only their own hours and pay.');
    expect(scheduleAccessLine({ ...EMPLOYEE, scheduleManage: true })).toContain(
      "Timesheet: everyone's hours, but pay only for their own."
    );
    expect(scheduleAccessLine({ ...EMPLOYEE, scheduleTimesheet: true })).toContain(
      "Timesheet: everyone's hours and pay."
    );
    expect(scheduleAccessLine({ ...EMPLOYEE, scheduleChanges: true })).toContain(
      'They can read the schedule change log.'
    );
    expect(scheduleAccessLine({ ...EMPLOYEE, schedule: false })).toContain(
      'does not hold the Schedule page'
    );
  });

  it('lands in the knowledge prompt', () => {
    const prompt = knowledgeInstructionsFor('2026-11-30', EMPLOYEE);
    expect(prompt).toContain(scheduleAccessLine(EMPLOYEE));
    const { schedule } = areaSkills(EMPLOYEE);
    expect(schedule.markdown).toContain('`get_schedule_requests`');
    expect(schedule.markdown).toContain('`get_timesheet`');
  });
});

describe('this chat', () => {
  it('says nothing for a chat that keeps the defaults', () => {
    expect(knowledgeInstructionsFor('2026-11-30', EMPLOYEE)).not.toContain('## This chat');
  });

  it('names what the person switched off and how proposals are approved here', () => {
    const prompt = knowledgeInstructionsFor('2026-11-30', {
      ...EMPLOYEE,
      schedule: false,
      toolsOff: ['schedule', 'web'],
      approval: 'ask',
    });
    expect(prompt).toContain('## This chat');
    expect(prompt).toContain('In this chat they switched off: Schedule, Web search.');
    expect(prompt).toContain('nothing you propose applies until they press Apply');
  });
});
