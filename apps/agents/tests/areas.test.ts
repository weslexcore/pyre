// The tools Pyre Agent loads on demand: every one can be found, described and
// run, and none is both here and in the list sent with every request.

import { describe, expect, it, vi } from 'vitest';

const postAgentApi = vi.fn(async () => ({ ok: true, status: 200, json: { ok: true } }));
vi.mock('../agent/lib/api', async (original) => ({
  ...(await original<object>()),
  postAgentApi,
}));
vi.mock('../agent/lib/db', () => ({
  getDb: () => {
    throw new Error('no database in tests');
  },
}));

const { AREAS, areaSkills, definitionOf, useTool } = await import('../agent/lib/knowledge/areas');
const { AREA_READS } = await import('../agent/lib/knowledge/area-reads');
const { calledTool } = await import('../agent/lib/knowledge/audit');
const { ARTIFACT_SKILL_DESCRIPTION } = await import('../agent/lib/prompts/artifacts');
const { KNOWLEDGE_INSTRUCTIONS } = await import('../agent/lib/prompts/knowledge');
const { DEFAULT_KNOWLEDGE_SCOPE } = await import('../agent/lib/role');
const { default: roleTools } = await import('../agent/tools/role_tools');

const EVERYTHING = {
  ...DEFAULT_KNOWLEDGE_SCOPE,
  role: 'admin' as const,
  email: 'admin@example.com',
  shiftNotes: 'all' as const,
  incidents: 'all' as const,
  water: true,
  schedule: true,
  scheduleManage: true,
  scheduleTimesheet: true,
  scheduleChanges: true,
  boards: true,
  inventory: true,
  web: true,
  reads: Object.keys(AREA_READS),
};

function context(agent: string, scope: object = EVERYTHING) {
  const caller = { attributes: { agent, scope: JSON.stringify(scope) } };
  return {
    session: { id: 'session-1', auth: { initiator: caller, current: caller } },
    abortSignal: new AbortController().signal,
    callId: 'call-1',
  };
}
// The parts of eve's context the tools read.
const asked = (agent = 'knowledge', scope?: object) =>
  context(agent, scope) as unknown as Parameters<typeof useTool>[1];

const areaTools = Object.values(AREAS).flatMap((area) => Object.keys(area.tools));
const held = Object.keys(
  (
    roleTools as unknown as {
      events: Record<string, (event: unknown, ctx: unknown) => Record<string, unknown>>;
    }
  ).events['turn.started']({}, context('knowledge'))
);

describe('the areas', () => {
  it('hold each tool once, and none that every request already carries', () => {
    expect(new Set(areaTools).size).toBe(areaTools.length);
    expect(areaTools.filter((tool) => held.includes(tool))).toEqual([]);
    expect(held).toEqual(expect.arrayContaining(['load_skill', 'use_tool']));
  });

  it('describe every tool in the skill that has it, with a schema', () => {
    const skills = areaSkills(EVERYTHING);
    expect(Object.keys(skills)).toEqual(Object.keys(AREAS));
    for (const [name, area] of Object.entries(AREAS)) {
      for (const tool of Object.keys(area.tools)) {
        expect(skills[name].description).toContain(tool);
        expect(skills[name].markdown).toContain(definitionOf(tool));
        expect(definitionOf(tool)).toMatch(/Input: \{.*"type":"object"/);
      }
    }
  });

  // A name in the instructions that no list has would send the model looking
  // for a tool that is not there.
  it('and the instructions name only tools that exist', () => {
    const known = new Set([...areaTools, ...held]);
    const texts = [
      KNOWLEDGE_INSTRUCTIONS,
      ARTIFACT_SKILL_DESCRIPTION,
      ...Object.values(AREAS).map((area) => area.guide),
    ];
    const named = texts.flatMap((text) =>
      [
        ...text.matchAll(
          /`((?:get|read|find|list|propose|suggest|send|search|query|draft|revise|open|look|create|update|load|use)_[a-z_]+)`/g
        ),
      ].map((match) => match[1])
    );
    expect(named.length).toBeGreaterThan(50);
    expect(named.filter((name) => !known.has(name))).toEqual([]);
  });

  it('and the instructions name only skills that exist', () => {
    const skills = [KNOWLEDGE_INSTRUCTIONS, ...Object.values(AREAS).map((area) => area.guide)]
      .flatMap((text) => [...text.matchAll(/`?([a-z-]+)`?\s+skill\b/g)].map((match) => match[1]))
      .filter((name) => name.includes('-') || name in AREAS);
    expect(skills.length).toBeGreaterThan(4);
    expect(skills.filter((name) => !(name in AREAS))).toEqual([]);
  });

  it('leave out what a person has no access to', () => {
    expect(Object.keys(areaSkills({ ...DEFAULT_KNOWLEDGE_SCOPE, email: 'a@example.com' }))).toEqual([
      'email-and-push',
      'suggestions',
      'helpers',
    ]);
    const lead = areaSkills({ ...EVERYTHING, scheduleManage: false, reads: ['guest_checkins'] });
    expect(lead).toHaveProperty('schedule');
    expect(lead).toHaveProperty('studio');
    expect(lead).not.toHaveProperty('schedule-planning');
    expect(lead).not.toHaveProperty('business-numbers');
  });
});

describe('use_tool', () => {
  it("runs the tool with its input, as the person asking", async () => {
    postAgentApi.mockClear();
    await useTool({ tool: 'get_segments', input: {} }, asked());
    expect(postAgentApi).toHaveBeenCalledOnce();
    expect(JSON.stringify(postAgentApi.mock.calls[0])).toContain('admin@example.com');
  });

  it('answers input that does not fit with the definition, and does nothing', async () => {
    postAgentApi.mockClear();
    const result = await useTool({ tool: 'propose_unsubscribe', input: { who: 'Sam' } }, asked());
    expect(result).toMatchObject({
      error: expect.stringContaining('does not fit propose_unsubscribe'),
      definition: definitionOf('propose_unsubscribe'),
      skill: expect.stringContaining('mailing-list'),
    });
    expect(postAgentApi).not.toHaveBeenCalled();
  });

  it('says so when no skill has the tool', async () => {
    for (const tool of ['read_sop', 'delete_everything', 'constructor']) {
      expect(await useTool({ tool }, asked())).toMatchObject({
        error: expect.stringContaining(`No skill has a tool named "${tool}"`),
      });
    }
  });

  it("keeps each tool's own access check", async () => {
    postAgentApi.mockClear();
    const none = { ...DEFAULT_KNOWLEDGE_SCOPE, email: 'a@example.com' };
    const result = await useTool({ tool: 'get_segments', input: {} }, asked('knowledge', none));
    expect(result).toHaveProperty('error');
    expect(postAgentApi).not.toHaveBeenCalled();
    await expect(useTool({ tool: 'get_segments', input: {} }, asked('scheduler'))).rejects.toThrow(
      /only available in knowledge sessions/
    );
  });

  it('is logged as the tool it ran', () => {
    expect(calledTool('use_tool', { tool: 'send_push', input: { title: 'Hi' } })).toEqual({
      tool: 'send_push',
      input: { title: 'Hi' },
    });
    expect(calledTool('use_tool', { tool: 'get_segments' })).toEqual({
      tool: 'get_segments',
      input: {},
    });
    expect(calledTool('read_sop', { slug: 'a' })).toEqual({ tool: 'read_sop', input: { slug: 'a' } });
  });
});

// The point of the split. Raise this only for something most conversations need.
it('what every request carries stays small', () => {
  expect(KNOWLEDGE_INSTRUCTIONS.length).toBeLessThan(40_000);
  expect(held.length).toBeLessThan(40);
});
