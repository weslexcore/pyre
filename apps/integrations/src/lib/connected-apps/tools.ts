// The tools a connected app gets (/mcp): a first, limited set of what Pyre
// Agent can do in its own chat. Reads answer with exactly what the dashboard
// would show the person (the same reads as /api/agent/pyre and artifacts);
// the propose tools store a pending change through the same proposeAction and
// answer with a link to a dashboard page where the person applies it.
//
// Nothing here applies a change, whatever the person's auto-approve says:
// that setting is about Pyre Agent, not about an app of their own. Applying
// is never offered as a tool, so an app cannot be talked into it.
//
// Left out on purpose: guests, incidents, business and payment data, the
// mailing list, sending email or alerts, and anything about pay.
//
// Adding a tool: an entry here, with the page grant it needs in `available`.
// Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { canViewPage, SHIFT_NOTES_HREF } from '@/components/admin/adminTools';
import type { DashboardAccess } from '@/lib/auth/access';
import { canViewBoardsTool } from '@/lib/boards/access';
import { INVENTORY_HREF } from '@/lib/inventory/types';
import { proposeAction } from '@/lib/pyre-agent/actions';
import { runPyreRead } from '@/lib/pyre-agent/read-ops';
import { FLOOR_READS } from '@/lib/pyre-agent/reads/floor';
import { isReadError } from '@/lib/pyre-agent/reads/types';
import type { ActionKind } from '@/lib/pyre-agent/types';
import { changeHref } from './links';
import { searchKnowledge } from './search';
import type { ConnectedAppRow } from './store';

export interface ToolContext {
  db: SupabaseClient;
  app: ConnectedAppRow;
  access: DashboardAccess;
  /** The dashboard's origin, for links an outside app can hand over. */
  origin: string;
}

export type ToolResult =
  | { ok: true; body: Record<string, unknown>; actionId?: string }
  | { ok: false; error: string };

export interface ConnectedTool {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject;
  /** What it opens up, as the connect page lists it. */
  area: string;
  /** Proposes a change, rather than only reading. */
  proposes: boolean;
  /** Whether this person holds what the tool needs; without it the app is not offered the tool. */
  available(access: DashboardAccess): boolean;
  run(context: ToolContext, input: Record<string, unknown>): Promise<ToolResult>;
}

const holds = (href: string) => (access: DashboardAccess) => canViewPage(access, href);
const boards = (access: DashboardAccess) => canViewBoardsTool(access);

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const rationale = z
  .string()
  .max(600)
  .describe('One or two sentences on why, for the person deciding.');
const people = z.array(z.string().max(120)).max(10);

function fromRead(result: { status: number; body: Record<string, unknown> }): ToolResult {
  return result.status < 400
    ? { ok: true, body: result.body }
    : { ok: false, error: String(result.body.error ?? 'The read failed') };
}

/** A read of the goals, boards or inventory (lib/pyre-agent/read-ops). */
function pyreRead(op: string): ConnectedTool['run'] {
  return async ({ db, app, access }, input) =>
    fromRead(await runPyreRead(db, { email: app.owner_email, access }, op, input));
}

/** A read of the floor's records (lib/pyre-agent/reads/floor). */
function floorRead(source: string): ConnectedTool['run'] {
  return async ({ db, app, access }, input) => {
    const read = FLOOR_READS[source];
    if (!read.canRead(access)) return { ok: false, error: 'This person does not hold that page' };
    const result = await read.read(db, { email: app.owner_email, access }, input);
    return isReadError(result) ? { ok: false, error: result.error } : { ok: true, body: result };
  };
}

function propose(kind: ActionKind): ConnectedTool['run'] {
  return async ({ db, app, access, origin }, input) => {
    const result = await proposeAction(
      db,
      access,
      // One "conversation" per connection: the app's own chats stay with it.
      { email: app.owner_email, sessionId: `app:${app.id}`, turnId: null, connectedAppId: app.id },
      kind,
      input
    );
    if (!result.ok) return result;
    const { id, summary, details } = result.action;
    const applyUrl = `${origin}${changeHref(id)}`;
    return {
      ok: true,
      actionId: id,
      body: {
        status: 'waiting for the person to apply it',
        summary,
        details,
        applyUrl,
        note: `Nothing has changed yet. Give the person this link: they review the change there and press Apply or Dismiss. ${applyUrl}`,
      },
    };
  };
}

/** search_knowledge_base looks through the SOPs and logs, which have areas of their own. */
const SEARCH_AREA = 'search';

const PROPOSES =
  'Nothing changes until the person opens the link in the answer (applyUrl) and presses Apply, so always give them that link.';

export const CONNECTED_TOOLS: readonly ConnectedTool[] = [
  {
    name: 'search_knowledge_base',
    title: 'Search SOPs and logs',
    area: SEARCH_AREA,
    description:
      'Ranked full-text search across the staff knowledge base: the SOP library (procedures, policies, health guide, customer FAQ), shift notes and cold tub water log notes, limited to what the person may read. Returns snippets with [[matched words]] and a dashboard url per hit. Start here for any question about how Pyre does something, then read_sop on the best document.',
    input: z.object({
      query: z
        .string()
        .min(2)
        .max(200)
        .describe(
          'Key terms. Plain words must all match, "quoted phrases" match exactly, -word excludes.'
        ),
      limit: z.number().int().min(1).max(20).optional().describe('Max hits (default 8).'),
    }),
    proposes: false,
    available: (access) =>
      ['/admin/sops', SHIFT_NOTES_HREF, '/admin/water'].some((href) => canViewPage(access, href)),
    run: async ({ db, app, access }, input) => ({
      ok: true,
      body: await searchKnowledge(db, app.owner_email, access, {
        query: String(input.query),
        limit: input.limit as number | undefined,
      }),
    }),
  },
  {
    name: 'list_sops',
    title: 'List SOPs',
    area: 'SOPs',
    description:
      'The SOP library as the person may read it: every document with its slug, title, category and when it was last updated.',
    input: z.object({}),
    proposes: false,
    available: holds('/admin/sops'),
    run: floorRead('sops'),
  },
  {
    name: 'read_sop',
    title: 'Read an SOP',
    area: 'SOPs',
    description:
      'One SOP in full, as markdown. Read it before quoting a procedure, a number or a health claim, and cite its url.',
    input: z.object({
      slug: z
        .string()
        .min(1)
        .max(120)
        .describe('The document slug from search_knowledge_base (ref) or list_sops.'),
    }),
    proposes: false,
    available: holds('/admin/sops'),
    run: floorRead('sops'),
  },
  {
    name: 'get_schedule',
    title: 'Staff schedule',
    area: 'the staff schedule',
    description:
      'The confirmed staff schedule for a date window: each shift with its date, times, crew (names, duties, hours), open spots and who is on call, plus hours per person and open sub requests. Four weeks from today by default; pass an earlier window for past shifts. Times are Eastern.',
    input: z.object({
      from: date.optional().describe('Earliest shift date, inclusive (default today).'),
      to: date.optional().describe('Latest shift date, inclusive (default four weeks after from).'),
      limit: z.number().int().min(1).max(400).optional().describe('Max shifts (default 100).'),
    }),
    proposes: false,
    available: holds('/admin/schedule'),
    run: floorRead('shifts'),
  },
  {
    name: 'get_shift_notes',
    title: 'Shift notes',
    area: 'shift notes',
    description:
      'Shift notes in a date window, newest shift first: what staff wrote down on shift (feedback, issues, handoffs), limited to the notes the person may read.',
    input: z.object({
      from: date.optional().describe('Earliest shift date, inclusive.'),
      to: date.optional().describe('Latest shift date, inclusive.'),
      limit: z.number().int().min(1).max(100).optional().describe('Max notes (default 20).'),
    }),
    proposes: false,
    available: holds(SHIFT_NOTES_HREF),
    run: floorRead('shift_notes'),
  },
  {
    name: 'get_water_log',
    title: 'Cold tub water log',
    area: 'the water log',
    description:
      'Recent entries from the cold tub water log: test readings (TA, pH, chlorine, salt), shocks, refills, doses and notes, newest first.',
    input: z.object({
      tub: z.string().min(1).max(40).optional().describe('One plunge, by name; omit for all.'),
      days: z.number().int().min(1).max(365).optional().describe('How far back (default 30).'),
      limit: z.number().int().min(1).max(100).optional().describe('Max entries (default 50).'),
    }),
    proposes: false,
    available: holds('/admin/water'),
    run: floorRead('water_log'),
  },
  {
    name: 'get_goals_and_boards',
    title: 'Goals and boards',
    area: 'goals, boards and tasks',
    description:
      'Every goal the person can see, with its status, owner, target date, pace, task tally and KPIs, plus every board they can open with its slug and card counts. Start here for a status or planning question.',
    input: z.object({}),
    proposes: false,
    available: boards,
    run: pyreRead('goals'),
  },
  {
    name: 'read_board',
    title: 'Read a board',
    area: 'goals, boards and tasks',
    description:
      'One board in full: its goal and KPIs, its columns, and its cards (every open one, and what finished in the last 30 days) with id, column, assignees, due date and url.',
    input: z.object({
      slug: z.string().min(1).max(60).describe('The board slug from get_goals_and_boards.'),
    }),
    proposes: false,
    available: boards,
    run: pyreRead('board'),
  },
  {
    name: 'find_cards',
    title: 'Find tasks',
    area: 'goals, boards and tasks',
    description:
      'Search cards (tasks) across every board the person can open. Open ones by default, overdue and soonest due first. Use it for "what is on my plate" and "what is overdue", and to find a card before proposing a change to it.',
    input: z.object({
      query: z.string().max(200).optional().describe('Words that must all appear on the card.'),
      board: z.string().max(60).optional().describe('Only this board, by slug.'),
      assignee: z.string().max(120).optional().describe('"me", or part of someone\'s name.'),
      state: z.enum(['open', 'finished', 'all']).optional().describe('Default open.'),
      dueBy: date.optional().describe('Only cards due on or before this date.'),
      overdue: z.boolean().optional().describe('Only open cards past their due date.'),
      limit: z.number().int().min(1).max(80).optional().describe('Max cards (default 30).'),
    }),
    proposes: false,
    available: boards,
    run: pyreRead('cards'),
  },
  {
    name: 'get_inventory',
    title: 'Inventory',
    area: 'the inventory and its orders',
    description:
      'The supplies the studio tracks: id, category, location, stock on hand, re-order level, whether each is low or due for a count, how fast it goes, vendor and how to order. Also whether the person may change items beyond counting (canManage).',
    input: z.object({
      query: z.string().max(120).optional().describe('Words to match, e.g. "towels".'),
      filter: z
        .enum(['all', 'low', 'due', 'inactive'])
        .optional()
        .describe(
          'low = at or below its re-order level; due = due for a count. Default all active items.'
        ),
      category: z.string().max(60).optional(),
      limit: z.number().int().min(1).max(120).optional().describe('Max items (default 120).'),
    }),
    proposes: false,
    available: holds(INVENTORY_HREF),
    run: pyreRead('inventory'),
  },
  {
    name: 'get_inventory_orders',
    title: 'Inventory orders',
    area: 'the inventory and its orders',
    description:
      'Orders placed with vendors: vendor, order number, dates, status, total, and each line with what was ordered, what has come in and what is still to come. Open orders by default.',
    input: z.object({
      status: z
        .enum(['open', 'delivered', 'cancelled', 'all'])
        .optional()
        .describe('Default open.'),
      query: z.string().max(120).optional().describe('Words to match: vendor, order number, item.'),
      itemId: z.uuid().optional().describe('Only orders with this item on them.'),
      limit: z.number().int().min(1).max(40).optional().describe('Max orders (default 40).'),
    }),
    proposes: false,
    available: holds(INVENTORY_HREF),
    run: pyreRead('inventory_orders'),
  },
  {
    name: 'propose_card',
    title: 'Propose a new task',
    area: 'new tasks',
    description: `Propose a new card (task) on a board. Name the board by slug, the column by key or label (omit for the first open column), people by name. ${PROPOSES}`,
    input: z.object({
      board: z.string().min(1).max(60).describe('Board slug.'),
      title: z.string().min(1).max(200),
      notes: z
        .string()
        .max(4000)
        .optional()
        .describe('Markdown: what done looks like, context, links.'),
      column: z.string().max(60).optional(),
      dueDate: date.optional(),
      assignees: people.optional(),
      rationale,
    }),
    proposes: true,
    available: boards,
    run: propose('board_card.create'),
  },
  {
    name: 'propose_card_update',
    title: 'Propose a task change',
    area: 'changes to tasks',
    description: `Propose a change to an existing card: move it to another column (a done one finishes it), set or clear its due date, put it on different people, rename it, or replace its notes. Only the fields given change. ${PROPOSES}`,
    input: z.object({
      cardId: z.uuid().describe('The card id from find_cards or read_board.'),
      column: z.string().max(60).optional().describe('Column key or label on the same board.'),
      dueDate: date.nullable().optional().describe('null clears it.'),
      assignees: people.optional().describe('The full new list; [] unassigns everyone.'),
      title: z.string().min(1).max(200).optional(),
      notes: z.string().max(4000).optional().describe('Replaces the notes entirely.'),
      rationale,
    }),
    proposes: true,
    available: boards,
    run: propose('board_card.update'),
  },
  {
    name: 'propose_comment',
    title: 'Propose a comment',
    area: 'comments on tasks',
    description: `Propose a comment on a card, posted as the person once they apply it. ${PROPOSES}`,
    input: z.object({ cardId: z.uuid(), note: z.string().min(1).max(4000), rationale }),
    proposes: true,
    available: boards,
    run: propose('board_card.comment'),
  },
  {
    name: 'propose_inventory_update',
    title: 'Propose an inventory change',
    area: 'inventory counts and changes',
    description: `Propose a change to one inventory item: a new count (inStock, the number on hand the person gave you), or, for people get_inventory says canManage, its re-order level, location, vendor or how to order. Only the fields given change. ${PROPOSES}`,
    input: z.object({
      itemId: z.uuid().describe('The item id from get_inventory.'),
      inStock: z.number().min(0).max(100000).optional().describe('Stock on hand now.'),
      reorderAt: z
        .number()
        .min(0)
        .max(100000)
        .nullable()
        .optional()
        .describe('Flag for re-order at or below this; null for never.'),
      location: z.string().max(120).nullable().optional(),
      vendor: z.string().max(120).nullable().optional(),
      howToOrder: z.string().max(2000).nullable().optional().describe('A URL, or instructions.'),
      rationale,
    }),
    proposes: true,
    available: holds(INVENTORY_HREF),
    run: propose('inventory.update'),
  },
];

/** The tools this person's apps are offered, from what they hold right now. */
export function toolsFor(access: DashboardAccess): ConnectedTool[] {
  return CONNECTED_TOOLS.filter((tool) => tool.available(access));
}

/** The areas those tools open up, each once, in words. */
export function areasFor(access: DashboardAccess, proposes: boolean): string[] {
  const areas = toolsFor(access).filter((tool) => tool.proposes === proposes);
  // The search covers what the others already name, so it is not one of its own.
  return [...new Set(areas.map((tool) => tool.area))].filter((area) => area !== SEARCH_AREA);
}
