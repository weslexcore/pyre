// The shape of an area (see ./index) and what its tools are written with.

import type { ToolContext } from 'eve/tools';
import { z } from 'zod';
import { type KnowledgeScope, resolveRole } from '../../role';

/** One tool of an area: what defineTool takes, without eve's hold on it. */
export interface AreaTool {
  description: string;
  inputSchema: z.ZodType;
  execute(input: unknown, ctx: ToolContext): unknown;
}

export interface Area {
  /** What the area is for, as the skill list shows it; its tools' names are added after it. */
  description: string;
  /** Whether this person can use any of it. Each tool still checks its own access. */
  available: (scope: KnowledgeScope) => boolean;
  /** How to do the work: the instructions that come with the tools. */
  guide: string;
  tools: Record<string, AreaTool>;
}

/** Types a tool's input from its schema; use_tool parses with that schema before it calls execute. */
export function areaTool<S extends z.ZodType>(tool: {
  description: string;
  inputSchema: S;
  execute(input: z.output<S>, ctx: ToolContext): unknown;
}): AreaTool {
  return tool as AreaTool;
}

export const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

/**
 * A recurring task: finishing the card brings it back to the board's first
 * open column, due one interval after its due date.
 */
export const repeatRule = z
  .object({
    every: z.number().int().min(1).max(365).describe('How many units between rounds (1 = every).'),
    unit: z.enum(['day', 'week', 'month', 'year']),
  })
  .describe(
    'Makes it a recurring task: when it is finished it comes back, due one interval after its due date. Give dueDate as the first round; without one it starts due today.'
  );

/** Whether the person may use any of these area reads (../area-reads). */
export function has(scope: KnowledgeScope, ...reads: string[]): boolean {
  return reads.some((read) => scope.reads.includes(read));
}

/** The asker's access. Throws outside a knowledge session, so no other role can use these tools. */
export function scopeOf(ctx: {
  session?: { auth?: Parameters<typeof resolveRole>[0] };
}): KnowledgeScope {
  const { role, scope } = resolveRole(ctx.session?.auth);
  if (role !== 'knowledge') {
    throw new Error('Knowledge tools are only available in knowledge sessions.');
  }
  return scope;
}
