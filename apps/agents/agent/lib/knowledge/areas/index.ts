// Areas: the parts of Pyre Agent's work that most conversations never touch.
//
// Every tool definition and instruction the model holds is sent, and paid
// for, with each request. So a conversation starts with the tools most
// questions need (agent/tools/role_tools.ts) and a list of these areas. Each
// is a skill: load_skill returns how to do the work and the definitions of its
// tools, and use_tool runs them. The text arrives as a tool result, at the end
// of the conversation, so what came before it stays in the prompt cache;
// adding real tools part way through would write all of it to the cache again.
//
// A tool belongs here unless most conversations use it, or the model has to
// think of it unprompted.

import type { ToolContext } from 'eve/tools';
import { z } from 'zod';
import type { KnowledgeScope } from '../../role';
import type { Area } from './area';
import { boards } from './boards';
import { businessNumbers } from './business-numbers';
import { campaigns } from './campaigns';
import { customerEmail } from './customer-email';
import { emailAndPush } from './email-and-push';
import { helpers } from './helpers';
import { inventory } from './inventory';
import { mailingList } from './mailing-list';
import { schedule } from './schedule';
import { schedulePlanning } from './schedule-planning';
import { studio } from './studio';
import { suggestions } from './suggestions';

/** By skill name. */
export const AREAS: Record<string, Area> = {
  boards,
  inventory,
  schedule,
  'schedule-planning': schedulePlanning,
  'email-and-push': emailAndPush,
  suggestions,
  'customer-email': customerEmail,
  'mailing-list': mailingList,
  campaigns,
  'business-numbers': businessNumbers,
  studio,
  helpers,
};

/** The skills this person's session lists: an area they can use nothing of is left out. */
export function areaSkills(
  scope: KnowledgeScope
): Record<string, { description: string; markdown: string }> {
  return Object.fromEntries(
    Object.entries(AREAS)
      .filter(([, area]) => area.available(scope))
      .map(([name, area]) => [
        name,
        {
          description: `${area.description} Tools: ${Object.keys(area.tools).join(', ')}.`,
          markdown: areaMarkdown(area),
        },
      ])
  );
}

function areaMarkdown(area: Area): string {
  return `${area.guide}
## Tools

Run these with \`use_tool\`: the name as \`tool\`, and as \`input\` an object that
fits the schema. They are not in your own tool list.

${Object.keys(area.tools).map(definitionOf).join('\n\n')}
`;
}

/** One tool as the model reads it: its name, description and input schema. */
export function definitionOf(name: string): string {
  const tool = areaToolNamed(name);
  if (!tool) throw new Error(`No area has a tool named ${name}`);
  return `### ${name}\n\n${tool.description}\n\nInput: ${JSON.stringify(inputJsonSchema(tool.inputSchema))}`;
}

/** The schema of what the model writes, without what tells it nothing: the dialect, and a pattern beside the format it spells out. */
function inputJsonSchema(schema: z.ZodType): unknown {
  const { $schema: _dialect, ...json } = z.toJSONSchema(schema, {
    io: 'input',
    override: ({ jsonSchema }) => {
      if (jsonSchema.format) delete jsonSchema.pattern;
    },
  });
  return json;
}

function areaToolNamed(name: string) {
  for (const area of Object.values(AREAS)) {
    if (Object.hasOwn(area.tools, name)) return area.tools[name];
  }
  return undefined;
}

const areaNameOf = (tool: string) =>
  Object.keys(AREAS).find((name) => Object.hasOwn(AREAS[name].tools, tool));

/**
 * Run one of the areas' tools. A mistake comes back as an error the model can
 * act on: input that does not fit is answered with the tool's definition, so a
 * call made without loading the skill still finds its way.
 */
export async function useTool(
  call: { tool: string; input?: Record<string, unknown> },
  ctx: ToolContext
): Promise<unknown> {
  const tool = areaToolNamed(call.tool);
  if (!tool) {
    return {
      error: `No skill has a tool named "${call.tool}". If it is in your own tool list, call it directly; otherwise use a name from the Available skills list.`,
    };
  }
  const parsed = tool.inputSchema.safeParse(call.input ?? {});
  if (!parsed.success) {
    return {
      error: `That input does not fit ${call.tool}, so nothing was done: ${z.prettifyError(parsed.error)}`,
      definition: definitionOf(call.tool),
      skill: `How to use it is in the ${areaNameOf(call.tool)} skill: load it first if its text is not in this conversation.`,
    };
  }
  return tool.execute(parsed.data, ctx);
}
