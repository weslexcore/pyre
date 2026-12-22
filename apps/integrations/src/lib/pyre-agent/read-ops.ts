// The reads of /api/agent/pyre that answer from the person's own access and
// change nothing: goals, boards and cards, the inventory and its orders, the
// admin messages, and the schedule reads. They live here, apart from the
// route, because two callers make them: the agent in a conversation
// (/api/agent/pyre), and an artifact's page asking for its live data as
// whoever is looking at it (./artifact-data). Each checks the page it reads
// against the reader's grants, so neither caller has to. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, hasScheduleManage } from '@/components/admin/adminTools';
import { canViewBoardsTool } from '@/lib/boards/access';
import { INVENTORY_HREF } from '@/lib/inventory/types';
import type { SopViewer } from '@/lib/sops/levels';
import { getSopRole } from '@/lib/sops/role';
import { isUuid } from '@/lib/suggestions/types';
import { inventoryForAgent } from './inventory';
import { messageForAgent, messagesForAgent } from './messages';
import { openingHoursForAgent } from './opening-hours';
import { ordersForAgent } from './orders';
import type { AgentReader } from './reads/types';
import {
  REQUEST_TYPES,
  type RequestType,
  scheduleAvailabilityForAgent,
  scheduleChangesForAgent,
  scheduleDutiesForAgent,
  scheduleRequestsForAgent,
  scheduleTimesheetForAgent,
} from './schedule-reads';
import { boardForAgent, findCardsForAgent, goalsForAgent } from './workspace';

export const NO_BOARDS = 'This person has no boards; there are no goals or tasks to show them';
export const NO_INVENTORY =
  'This person does not hold the Inventory page; the list is not theirs to see';
export const NO_SCHEDULE =
  'This person cannot manage the schedule, so they cannot draft or confirm one; a schedule manager or an admin can';
export const NO_SCHEDULE_PAGE =
  'This person does not hold the Schedule page, so the staff schedule is not theirs to see';

const BOARD_OPS = ['goals', 'board', 'cards'];
const INVENTORY_OPS = ['inventory', 'inventory_orders'];
const SCHEDULE_PAGE_OPS = [
  'schedule_requests',
  'schedule_availability',
  'schedule_duties',
  'schedule_timesheet',
  'schedule_changes',
];

export const PYRE_READ_OPS = [
  ...BOARD_OPS,
  ...INVENTORY_OPS,
  'messages',
  'message',
  'schedule_opening_hours',
  ...SCHEDULE_PAGE_OPS,
] as const;

const READ_OPS = new Set<string>(PYRE_READ_OPS);

export function isPyreReadOp(op: unknown): op is string {
  return typeof op === 'string' && READ_OPS.has(op);
}

/** A string input, trimmed and capped, or undefined. */
function text(value: unknown, max = 100): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

/** The window and person every schedule read takes. */
function windowInput(input: Record<string, unknown>) {
  return { person: text(input.person), from: text(input.from, 10), to: text(input.to, 10) };
}

type ReadResult = { status: number; body: Record<string, unknown> };

function answer(body: object, errorStatus = 404): ReadResult {
  return { status: 'error' in body ? errorStatus : 200, body: body as Record<string, unknown> };
}

/** One read as the person: refused when they lack its page, otherwise the read's own result. */
export async function runPyreRead(
  db: SupabaseClient,
  reader: AgentReader,
  op: string,
  input: Record<string, unknown>
): Promise<ReadResult> {
  const { email, access } = reader;
  if (BOARD_OPS.includes(op) && !canViewBoardsTool(access)) {
    return { status: 403, body: { error: NO_BOARDS } };
  }
  if (INVENTORY_OPS.includes(op) && !canViewPage(access, INVENTORY_HREF)) {
    return { status: 403, body: { error: NO_INVENTORY } };
  }
  if (op === 'schedule_opening_hours' && !hasScheduleManage(access)) {
    return { status: 403, body: { error: NO_SCHEDULE } };
  }
  if (SCHEDULE_PAGE_OPS.includes(op) && !canViewPage(access, '/admin/schedule')) {
    return { status: 403, body: { error: NO_SCHEDULE_PAGE } };
  }

  switch (op) {
    case 'goals':
      return answer(await goalsForAgent(db, access), 200);
    case 'board': {
      const slug = typeof input.slug === 'string' ? input.slug.trim() : '';
      return answer(await boardForAgent(db, access, slug));
    }
    case 'cards':
      return answer(
        await findCardsForAgent(db, access, email, {
          query: typeof input.query === 'string' ? input.query : undefined,
          board: typeof input.board === 'string' ? input.board.trim() : undefined,
          assignee: typeof input.assignee === 'string' ? input.assignee : undefined,
          state:
            input.state === 'finished' || input.state === 'all' || input.state === 'open'
              ? input.state
              : undefined,
          dueBy:
            typeof input.dueBy === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.dueBy)
              ? input.dueBy
              : undefined,
          overdue: input.overdue === true,
          limit: typeof input.limit === 'number' ? input.limit : undefined,
        })
      );
    case 'inventory': {
      const filter = input.filter;
      return answer(
        await inventoryForAgent(db, access, {
          query: typeof input.query === 'string' ? input.query : undefined,
          filter:
            filter === 'low' || filter === 'reorder'
              ? 'reorder'
              : filter === 'due' || filter === 'inactive' || filter === 'all'
                ? filter
                : undefined,
          category: typeof input.category === 'string' ? input.category : undefined,
          limit: typeof input.limit === 'number' ? input.limit : undefined,
        }),
        200
      );
    }
    case 'inventory_orders': {
      const status = input.status;
      return answer(
        await ordersForAgent(db, access, {
          status:
            status === 'open' ||
            status === 'delivered' ||
            status === 'cancelled' ||
            status === 'all'
              ? status
              : undefined,
          query: typeof input.query === 'string' ? input.query : undefined,
          orderId: isUuid(input.orderId) ? input.orderId : undefined,
          itemId: isUuid(input.itemId) ? input.itemId : undefined,
          limit: typeof input.limit === 'number' ? input.limit : undefined,
        })
      );
    }
    case 'messages': {
      const viewer: SopViewer = { role: await getSopRole(email, access), email };
      return answer(
        await messagesForAgent(db, viewer, {
          query: typeof input.query === 'string' ? input.query : undefined,
          limit: typeof input.limit === 'number' ? input.limit : undefined,
          includeArchived: input.includeArchived === true,
        }),
        200
      );
    }
    case 'message': {
      if (!isUuid(input.id)) {
        return { status: 400, body: { error: 'id must be a message id from get_messages' } };
      }
      const viewer: SopViewer = { role: await getSopRole(email, access), email };
      return answer(await messageForAgent(db, viewer, input.id));
    }
    case 'schedule_opening_hours':
      return answer(
        await openingHoursForAgent(db, { from: text(input.from, 10), to: text(input.to, 10) }),
        200
      );
    case 'schedule_requests': {
      const type = input.type;
      const status = input.status;
      return answer(
        await scheduleRequestsForAgent(db, access, email, {
          ...windowInput(input),
          type:
            typeof type === 'string' && (REQUEST_TYPES as readonly string[]).includes(type)
              ? (type as RequestType)
              : 'all',
          status: status === 'decided' || status === 'all' ? status : 'open',
          limit: typeof input.limit === 'number' ? input.limit : undefined,
        })
      );
    }
    case 'schedule_availability':
      return answer(await scheduleAvailabilityForAgent(db, access, email, windowInput(input)), 403);
    case 'schedule_duties':
      return answer(await scheduleDutiesForAgent(db, access, email, windowInput(input)));
    case 'schedule_timesheet':
      return answer(await scheduleTimesheetForAgent(db, access, email, windowInput(input)), 403);
    case 'schedule_changes':
      return answer(
        await scheduleChangesForAgent(db, access, {
          entityType: text(input.entityType, 40),
          query: text(input.query),
          from: text(input.from, 10),
          to: text(input.to, 10),
          limit: typeof input.limit === 'number' ? input.limit : undefined,
        }),
        403
      );
    default:
      return { status: 400, body: { error: `Unknown read ${op}` } };
  }
}
