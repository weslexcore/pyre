// Goals and boards set-up: an area of Pyre Agent's work, loaded as the `boards` skill (see ./index).

import { z } from 'zod';
import { propose } from '../boards';
import { type Area, areaTool, dateString, repeatRule, scopeOf } from './area';

const GUIDE = `- Only propose a new board when \`get_goals_and_boards\` says
  \`canManageBoards\`; otherwise suggest they ask someone who holds the
  Boards tool. A new board usually serves a goal: an existing goal with no
  board, or a new goal with a title and target date. The index groups
  boards under sections (\`sections\` in get_goals_and_boards, and each
  board's \`section\`): to add, rename or rearrange them ("put the rental
  boards under a Revenue section"), call \`propose_board_sections\` once
  with every change, also only with \`canManageBoards\`.
- Never propose a KPI value you were not told. Measurements come from the
  person ("we're at 140 members"), not from you.
`;

export const boards: Area = {
  description:
    'Set up goals and boards: make a new board or goal, add, rename or rearrange the sections of the boards index, record a KPI reading.',
  available: (scope) => scope.boards,
  guide: GUIDE,
  tools: {
    propose_board: areaTool({
      description:
        "Propose a new board: its name, columns (default To do, Doing, Done, Dropped), the goal it serves (an existing goal's id that has no board yet, or a new goal with a title and target date), and up to 15 starting cards. Only for people whose get_goals_and_boards says canManageBoards. Applied only when the person presses Apply.",
      inputSchema: z.object({
        name: z.string().min(1).max(80),
        description: z.string().max(500).optional(),
        cardNoun: z
          .string()
          .max(30)
          .optional()
          .describe('What one card is called: "task" (default), "lead", "event".'),
        columns: z
          .array(
            z.object({
              label: z.string().min(1).max(40),
              kind: z.enum(['open', 'done', 'dropped']),
            })
          )
          .min(2)
          .max(12)
          .optional(),
        goalId: z.string().uuid().optional(),
        goal: z
          .object({
            title: z.string().min(1).max(200),
            description: z.string().max(2000).optional(),
            targetDate: dateString.optional(),
            status: z.enum(['planned', 'active']).optional(),
          })
          .optional(),
        cards: z
          .array(
            z.object({
              title: z.string().min(1).max(200),
              notes: z.string().max(2000).optional(),
              column: z.string().max(40).optional(),
              dueDate: dateString.optional(),
              repeat: repeatRule.optional(),
              assignees: z.array(z.string().max(120)).max(10).optional(),
            })
          )
          .max(15)
          .optional(),
        rationale: z.string().max(600),
      }),
      execute(input, ctx) {
        return propose(scopeOf(ctx), ctx.session?.id ?? null, 'board.create', input);
      },
    }),
    propose_board_sections: areaTool({
      description:
        'Propose changes to the sections on the goals and boards index (/admin/boards): new sections, renamed sections, and boards moved into a section or out of every section. Moves name the section by name, so a move can go into a section created in the same proposal. get_goals_and_boards lists the sections and each board\'s section. Only for people whose get_goals_and_boards says canManageBoards. Applied only when the person presses Apply (or at once with their auto-approve).',
      inputSchema: z.object({
        createSections: z
          .array(z.string().min(1).max(60))
          .max(20)
          .optional()
          .describe('Names of new sections, added after the existing ones.'),
        renameSections: z
          .array(
            z.object({
              section: z.string().min(1).max(60).describe('The section as it is named now.'),
              name: z.string().min(1).max(60).describe('Its new name.'),
            })
          )
          .max(20)
          .optional(),
        moves: z
          .array(
            z.object({
              board: z.string().min(1).max(60).describe('The board slug.'),
              section: z
                .string()
                .min(1)
                .max(60)
                .nullable()
                .describe('The section to file it under, by name; null takes it out of every section.'),
            })
          )
          .max(40)
          .optional(),
        rationale: z.string().max(600),
      }),
      execute(input, ctx) {
        return propose(scopeOf(ctx), ctx.session?.id ?? null, 'board_section.change', input);
      },
    }),
    propose_kpi_measurement: areaTool({
      description:
        'Propose a new current value for a goal\'s KPI, when the person tells you the number ("we\'re at 140 members"). Never guess a number. Applied only when they press Apply.',
      inputSchema: z.object({
        kpiId: z.string().uuid().describe('The KPI id from get_goals_and_boards.'),
        value: z.number(),
        rationale: z.string().max(600),
      }),
      execute(input, ctx) {
        return propose(scopeOf(ctx), ctx.session?.id ?? null, 'goal_kpi.measure', input);
      },
    }),
  },
};
