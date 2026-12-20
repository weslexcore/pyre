// Pyre Agent's window onto the goals, boards, inventory and schedule: the pyre-agents
// knowledge role calls this for every goal, board, card and inventory read,
// and for every change it proposes, on behalf of the person in the
// conversation. Their access is resolved here, fresh, from their email (the
// same lookup the dashboard's own gate makes), so a read never shows a board
// or a list they could not open and a proposal they could never apply is
// refused while the agent can still fix it. Nothing here changes a board or
// the inventory: proposals are stored pending (lib/pyre-agent/actions) and
// the person applies them from the chat.
//
//   POST { email, sessionId, turnId?, op, input }
//     op 'goals'     → every goal they can see, where it stands, and their boards
//     op 'board'     → { slug } one board: goal, KPIs, columns, cards
//     op 'cards'     → { query?, board?, assignee?, state?, dueBy?, overdue?, limit? }
//     op 'inventory' → { query?, filter?, category?, limit? } the inventory list
//     op 'inventory_orders' → { status?: open | delivered | cancelled | all, query?,
//                        orderId?, itemId?, limit? } orders, their lines and deliveries
//     op 'pages'     → every dashboard page this person may be shown, and the views some take
//     op 'open_page' → { url, highlight? } an address under /admin, and words on the page to
//                      scroll to and mark → { open: { url, title } } | 4xx { error }
//                      (checked here, opened by the chat the person is in; lib/pyre-agent/pages)
//     op 'propose'   → { kind, ...the change, rationale } → { proposal } | 422 { error }
//     op 'messages'  → { query?, limit?, includeArchived? } the admin messages they can open
//     op 'message'   → { id } one message in full
//     op 'suggest'   → { kind: sop.edit | sop.create | message.create | message.edit,
//                        payload, rationale }
//                      → { suggestion, reviewer } | 4xx { error }
//     op 'suggest_inventory' → { changes: [{ kind: inventory.count | inventory.create |
//                                inventory_order.receive,
//                                ...payload, shiftNoteId?, rationale }] }
//                      → { suggestions, reviewer } | 4xx { error, index? }
//                      (one batch, read out of shift notes, approved together)
//     op 'revise_suggestion' → { id, changes: { field: new value, … } }
//                      → { suggestion } | 4xx { error }
//                      (a pending suggestion's top-level fields replaced, saved as the
//                      person's working copy; only for someone who decides it)
//     op 'schedule_draft'  → { weekStart } the week's open draft, item by item, and
//                            whether a draft or revision is still being worked on
//     op 'schedule_start'  → { weekStart, note? } start a fresh draft (the board's
//                            Draft button, as the person) → { started, weekStart }
//     op 'schedule_revise' → { weekStart, note } ask for changes to the open draft
//                            → { started, weekStart }
//     op 'schedule_opening_hours' → { from?, to? } the core hours and one-off open
//                            days/closures the shifts are planned from, with ids
//   Changing the opening hours (kind opening_hours.change) and adding shifts
//   (kind schedule_shift.create) are proposals too, and so is changing who
//   is on a live shift, their hours and duties (kind schedule_crew.change).
//   Deciding requests (kind schedule_request.decide: approve, deny, claim,
//   cancel, withdraw) and entering time off and preferences (kind
//   schedule_availability.change) are proposals anyone with the Schedule
//   page may make, for what the board lets them do themselves.
//   The schedule ops need the schedule's manage grant. Confirming parts of a
//   draft is a proposal (op 'propose', kind schedule.review), applied only
//   when the person presses Apply — the agent never makes a draft live.
//
//   op 'email' → { to: string[], subject, bodyMd, plain?, routineRunId? } an internal email
//                (plain: true sends the body alone as text, no branded template),
//                written by the agent for this person and sent now: every
//                recipient must be an active person on the staff roster
//                ("me", "admins", "shift leads", "everyone", a display name,
//                or their staff email), or nothing is sent (lib/pyre-agent/email)
//                → { subject, sentTo, alreadySent, notSent } | 4xx { error }
//
//   The schedule reads need only the Schedule page, and each applies the
//   dashboard's own visibility (lib/pyre-agent/schedule-reads): what an
//   employee sees of other people is what the board shows them.
//     op 'schedule_requests'     → { type?, status?, person?, from?, to?, limit? }
//                                  shift requests, sub requests, swap offers, hours changes
//     op 'schedule_availability' → { person?, from?, to? } time off and shift preferences
//     op 'schedule_duties'       → { person?, from?, to? } the duty catalog, who is trained,
//                                  and who does each off-shift duty
//     op 'schedule_timesheet'    → { person?, from?, to? } hours by week, stipends, pay
//     op 'schedule_changes'      → { entityType?, query?, from?, to?, limit? } the change
//                                  log (schedule:changes)
//
// A suggestion is not a proposal: it goes through the shift-note suggestion
// pipeline (lib/pyre-agent/suggestions) and is decided by whoever decides
// suggestions — the asker in the chat when they can, the admins otherwise.
//
// Auth: Bearer AGENT_API_SECRET (server-to-server; never cookies). The email
// comes from the session's scope on the agent side — stamped there by
// /api/admin/knowledge-ask from the asker's own login — not from the model.

import type { APIRoute } from 'astro';
import { canViewPage, hasScheduleManage } from '@/components/admin/adminTools';
import { agentUnauthorizedResponse, isAgentAuthorized } from '@/lib/agent/auth';
import { getAccess, listStaff } from '@/lib/auth/access';
import { canViewBoardsTool } from '@/lib/boards/access';
import { getDb } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { json } from '@/lib/http/route';
import { INVENTORY_HREF } from '@/lib/inventory/types';
import { proposeAction } from '@/lib/pyre-agent/actions';
import { parseEmailInput, resolveRecipients, sendAgentEmail } from '@/lib/pyre-agent/email';
import { inventoryForAgent } from '@/lib/pyre-agent/inventory';
import { messageForAgent, messagesForAgent } from '@/lib/pyre-agent/messages';
import { openingHoursForAgent } from '@/lib/pyre-agent/opening-hours';
import { ordersForAgent } from '@/lib/pyre-agent/orders';
import { pagesForAgent, resolvePage } from '@/lib/pyre-agent/pages';
import { isAgentReadOp, runAgentRead } from '@/lib/pyre-agent/reads';
import { loadScheduleDraft } from '@/lib/pyre-agent/schedule';
import {
  REQUEST_TYPES,
  type RequestType,
  scheduleAvailabilityForAgent,
  scheduleChangesForAgent,
  scheduleDutiesForAgent,
  scheduleRequestsForAgent,
  scheduleTimesheetForAgent,
} from '@/lib/pyre-agent/schedule-reads';
import {
  isPyreAgentSuggestionKind,
  PYRE_AGENT_SUGGESTION_KINDS,
  parseInventoryChanges,
  reviseFromConversation,
  suggestFromConversation,
  suggestInventoryFromConversation,
} from '@/lib/pyre-agent/suggestions';
import {
  ACTION_KINDS,
  type ActionKind,
  INVENTORY_ACTION_KINDS,
  PYRE_AGENT_HREF,
  SCHEDULE_ACTION_KINDS,
  SCHEDULE_SELF_ACTION_KINDS,
} from '@/lib/pyre-agent/types';
import { boardForAgent, findCardsForAgent, goalsForAgent } from '@/lib/pyre-agent/workspace';
import {
  type DraftRequester,
  isWeekStart,
  parseDraftNote,
  refineDraft,
  startDraftRuns,
} from '@/lib/schedule/draft-run';
import type { SopViewer } from '@/lib/sops/levels';
import { getPeopleNames } from '@/lib/sops/people';
import { getSopRole } from '@/lib/sops/role';
import { isUuid } from '@/lib/suggestions/types';

const NO_BOARDS = 'This person has no boards; there are no goals or tasks to show them';
const NO_INVENTORY = 'This person does not hold the Inventory page; the list is not theirs to see';
const NO_SCHEDULE =
  'This person cannot manage the schedule, so they cannot draft or confirm one; a schedule manager or an admin can';
const NO_SCHEDULE_MANAGE =
  'This person cannot manage the schedule, so this change is not theirs to make; a schedule manager or an admin can';
const SCHEDULE_OPS = [
  'schedule_draft',
  'schedule_start',
  'schedule_revise',
  'schedule_opening_hours',
];
const NO_SCHEDULE_PAGE =
  'This person does not hold the Schedule page, so the staff schedule is not theirs to see';
const SCHEDULE_READ_OPS = [
  'schedule_requests',
  'schedule_availability',
  'schedule_duties',
  'schedule_timesheet',
  'schedule_changes',
];

/** A string input, trimmed and capped, or undefined. */
function text(value: unknown, max = 100): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

/** The window and person every schedule read takes. */
function windowInput(input: Record<string, unknown>) {
  return { person: text(input.person), from: text(input.from, 10), to: text(input.to, 10) };
}

/** The person as the schedule change log and the draft request name them. */
async function requesterFor(email: string, sessionId: string): Promise<DraftRequester> {
  const names = await getPeopleNames([email]);
  return {
    actor: { kind: 'user', email, label: names[email] || email },
    origin: 'pyre_agent',
    pyreSessionId: sessionId || null,
  };
}

export const prerender = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export const POST: APIRoute = async ({ request }) => {
  if (!isAgentAuthorized(request)) return agentUnauthorizedResponse();

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const email = normalizeEmail(typeof body.email === 'string' ? body.email : '');
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
  const input = isRecord(body.input) ? body.input : {};
  if (!email) return json({ error: 'email is required' }, 400);

  // The asker must still hold the agent page, and the page each op reads
  // (some board, or the inventory) — access can be taken away
  // mid-conversation.
  const access = await getAccess(email);
  if (!access || !canViewPage(access, PYRE_AGENT_HREF)) {
    return json({ error: 'This person no longer has access to Pyre Agent' }, 403);
  }
  const boards = canViewBoardsTool(access);
  const inventory = canViewPage(access, INVENTORY_HREF);
  const boardOps = ['goals', 'board', 'cards'];
  if (boardOps.includes(String(body.op)) && !boards) return json({ error: NO_BOARDS }, 403);
  if (
    (body.op === 'inventory' ||
      body.op === 'inventory_orders' ||
      body.op === 'suggest_inventory') &&
    !inventory
  ) {
    return json({ error: NO_INVENTORY }, 403);
  }
  const scheduleManage = hasScheduleManage(access);
  if (SCHEDULE_OPS.includes(String(body.op)) && !scheduleManage) {
    return json({ error: NO_SCHEDULE }, 403);
  }
  if (SCHEDULE_READ_OPS.includes(String(body.op)) && !canViewPage(access, '/admin/schedule')) {
    return json({ error: NO_SCHEDULE_PAGE }, 403);
  }

  // The area reads (checklist runs, guests, lost & found, notifications,
  // suggestions, schedule lint, find a time, campaigns, email stats) each
  // check their own page's grant; see lib/pyre-agent/reads.
  if (isAgentReadOp(body.op)) {
    try {
      const result = await runAgentRead(db, { email, access }, body.op, input);
      return json(result.body, result.status);
    } catch (error) {
      console.error('[pyre-agent] read failed:', error);
      return json({ error: error instanceof Error ? error.message : 'The read failed' }, 500);
    }
  }

  try {
    switch (body.op) {
      case 'goals':
        return json(await goalsForAgent(db, access));
      case 'board': {
        const slug = typeof input.slug === 'string' ? input.slug.trim() : '';
        const result = await boardForAgent(db, access, slug);
        return json(result, 'error' in result ? 404 : 200);
      }
      case 'pages':
        return json(pagesForAgent(access));
      case 'open_page': {
        const page = resolvePage(access, input.url, input.highlight);
        if (!page.ok) return json({ error: page.error }, page.status);
        return json({ open: { url: page.url, title: page.title } });
      }
      case 'inventory': {
        const filter = input.filter;
        return json(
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
          })
        );
      }
      case 'inventory_orders': {
        const status = input.status;
        const result = await ordersForAgent(db, access, {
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
        });
        return json(result, 'error' in result ? 404 : 200);
      }
      case 'cards': {
        const result = await findCardsForAgent(db, access, email, {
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
        });
        return json(result, 'error' in result ? 404 : 200);
      }
      case 'propose': {
        if (!sessionId) return json({ error: 'sessionId is required to propose' }, 400);
        const kind = input.kind;
        if (typeof kind !== 'string' || !(ACTION_KINDS as readonly string[]).includes(kind)) {
          return json({ error: `kind must be one of ${ACTION_KINDS.join(', ')}` }, 400);
        }
        const onInventory = (INVENTORY_ACTION_KINDS as readonly string[]).includes(kind);
        const onSchedule = (SCHEDULE_ACTION_KINDS as readonly string[]).includes(kind);
        // Request decisions, time off and preferences: the Schedule page is
        // enough to propose; each part is checked against what the board
        // lets this person do (lib/pyre-agent/schedule-edits).
        const onOwnSchedule = (SCHEDULE_SELF_ACTION_KINDS as readonly string[]).includes(kind);
        if (onInventory && !inventory) return json({ error: NO_INVENTORY }, 403);
        if (onSchedule && !scheduleManage) return json({ error: NO_SCHEDULE_MANAGE }, 403);
        if (onOwnSchedule && !canViewPage(access, '/admin/schedule')) {
          return json({ error: NO_SCHEDULE_PAGE }, 403);
        }
        if (!onInventory && !onSchedule && !onOwnSchedule && !boards) {
          return json({ error: NO_BOARDS }, 403);
        }
        const result = await proposeAction(
          db,
          access,
          {
            email,
            sessionId,
            turnId: typeof body.turnId === 'string' ? body.turnId : null,
          },
          kind as ActionKind,
          input
        );
        if (!result.ok) return json({ error: result.error }, 422);
        return json({ proposal: result.action });
      }
      case 'messages': {
        const viewer: SopViewer = { role: await getSopRole(email, access), email };
        return json(
          await messagesForAgent(db, viewer, {
            query: typeof input.query === 'string' ? input.query : undefined,
            limit: typeof input.limit === 'number' ? input.limit : undefined,
            includeArchived: input.includeArchived === true,
          })
        );
      }
      case 'message': {
        if (!isUuid(input.id))
          return json({ error: 'id must be a message id from get_messages' }, 400);
        const viewer: SopViewer = { role: await getSopRole(email, access), email };
        const result = await messageForAgent(db, viewer, input.id);
        return json(result, 'error' in result ? 404 : 200);
      }
      case 'suggest': {
        if (!sessionId) return json({ error: 'sessionId is required to suggest' }, 400);
        if (!isPyreAgentSuggestionKind(input.kind)) {
          return json(
            { error: `kind must be one of ${PYRE_AGENT_SUGGESTION_KINDS.join(', ')}` },
            400
          );
        }
        const viewer: SopViewer = { role: await getSopRole(email, access), email };
        const result = await suggestFromConversation(
          db,
          access,
          { email, viewer, sessionId },
          input.kind,
          {
            payload: isRecord(input.payload) ? input.payload : {},
            rationale: typeof input.rationale === 'string' ? input.rationale : '',
          }
        );
        if (!result.ok) return json({ error: result.error }, result.status);
        return json({ suggestion: result.suggestion, reviewer: result.reviewer });
      }
      case 'revise_suggestion': {
        if (!sessionId) return json({ error: 'sessionId is required to revise' }, 400);
        if (!isUuid(input.id)) {
          return json({ error: 'id must be a suggestion id from get_suggestions' }, 400);
        }
        const result = await reviseFromConversation(db, access, {
          id: input.id,
          changes: isRecord(input.changes) ? input.changes : {},
          by: email,
        });
        if (!result.ok) return json({ error: result.error }, result.status);
        return json({ suggestion: result.suggestion });
      }
      case 'suggest_inventory': {
        if (!sessionId) return json({ error: 'sessionId is required to suggest' }, 400);
        const parsed = parseInventoryChanges(input.changes);
        if (!parsed.ok) {
          return json(
            { error: parsed.error, ...(parsed.index !== undefined ? { index: parsed.index } : {}) },
            400
          );
        }
        const result = await suggestInventoryFromConversation(
          db,
          access,
          { email, sessionId },
          parsed.changes
        );
        if (!result.ok) {
          return json(
            { error: result.error, ...(result.index !== undefined ? { index: result.index } : {}) },
            result.status
          );
        }
        return json({ suggestions: result.suggestions, reviewer: result.reviewer });
      }
      case 'email': {
        if (!sessionId) return json({ error: 'sessionId is required to send an email' }, 400);
        const parsed = parseEmailInput(input);
        if (!parsed.ok) return json({ error: parsed.error }, 400);
        const roster = await listStaff();
        if (!roster)
          return json({ error: 'The staff roster is unavailable; nothing was sent' }, 503);
        const resolved = resolveRecipients(roster, email, parsed.email.to);
        if (!resolved.ok) return json({ error: resolved.error, unknown: resolved.unknown }, 422);
        const result = await sendAgentEmail(db, roster, {
          senderEmail: email,
          sessionId,
          routineRunId: isUuid(input.routineRunId) ? input.routineRunId : null,
          origin: new URL(request.url).origin,
          email: parsed.email,
          recipients: resolved.recipients,
        });
        if (!result.ok) return json({ error: result.error }, result.status);
        return json(result.result);
      }
      case 'schedule_draft': {
        if (!isWeekStart(input.weekStart)) {
          return json({ error: 'weekStart must be a Monday as YYYY-MM-DD' }, 400);
        }
        return json(await loadScheduleDraft(db, input.weekStart));
      }
      case 'schedule_start': {
        if (!isWeekStart(input.weekStart)) {
          return json({ error: 'weekStart must be a Monday as YYYY-MM-DD' }, 400);
        }
        const note = parseDraftNote(input.note, false);
        if (!note.ok) return json({ error: note.error }, 400);
        const current = await loadScheduleDraft(db, input.weekStart);
        if (current.inProgress) {
          return json(
            { error: 'A draft for this week is already being worked on; wait for it to land' },
            409
          );
        }
        const result = await startDraftRuns(
          db,
          [input.weekStart],
          note.note,
          await requesterFor(email, sessionId)
        );
        if (!result.ok) return json({ error: result.error }, result.status);
        return json({
          started: true,
          weekStart: input.weekStart,
          replacesOpenDraft: !!current.draft,
          syncError: 'error' in result.sync ? result.sync.error : null,
        });
      }
      case 'schedule_revise': {
        if (!isWeekStart(input.weekStart)) {
          return json({ error: 'weekStart must be a Monday as YYYY-MM-DD' }, 400);
        }
        const note = parseDraftNote(input.note, true);
        if (!note.ok) return json({ error: note.error }, 400);
        const result = await refineDraft(
          db,
          input.weekStart,
          note.note,
          await requesterFor(email, sessionId)
        );
        if (!result.ok) return json({ error: result.error }, result.status);
        return json({ started: true, weekStart: input.weekStart });
      }
      case 'schedule_opening_hours':
        return json(
          await openingHoursForAgent(db, { from: text(input.from, 10), to: text(input.to, 10) })
        );
      case 'schedule_requests': {
        const type = input.type;
        const status = input.status;
        const result = await scheduleRequestsForAgent(db, access, email, {
          ...windowInput(input),
          type:
            typeof type === 'string' && (REQUEST_TYPES as readonly string[]).includes(type)
              ? (type as RequestType)
              : 'all',
          status: status === 'decided' || status === 'all' ? status : 'open',
          limit: typeof input.limit === 'number' ? input.limit : undefined,
        });
        return json(result, 'error' in result ? 404 : 200);
      }
      case 'schedule_availability': {
        const result = await scheduleAvailabilityForAgent(db, access, email, windowInput(input));
        return json(result, 'error' in result ? 403 : 200);
      }
      case 'schedule_duties': {
        const result = await scheduleDutiesForAgent(db, access, email, windowInput(input));
        return json(result, 'error' in result ? 404 : 200);
      }
      case 'schedule_timesheet': {
        const result = await scheduleTimesheetForAgent(db, access, email, windowInput(input));
        return json(result, 'error' in result ? 403 : 200);
      }
      case 'schedule_changes': {
        const result = await scheduleChangesForAgent(db, access, {
          entityType: text(input.entityType, 40),
          query: text(input.query),
          from: text(input.from, 10),
          to: text(input.to, 10),
          limit: typeof input.limit === 'number' ? input.limit : undefined,
        });
        return json(result, 'error' in result ? 403 : 200);
      }
      default:
        return json(
          {
            error:
              'op must be goals, board, cards, pages, open_page, inventory, inventory_orders, propose, messages, message, suggest, suggest_inventory, revise_suggestion, email, schedule_draft, schedule_start, schedule_revise, schedule_opening_hours, schedule_requests, schedule_availability, schedule_duties, schedule_timesheet, or schedule_changes',
          },
          400
        );
    }
  } catch (error) {
    console.error('[pyre-agent] op failed:', error);
    return json({ error: error instanceof Error ? error.message : 'The read failed' }, 500);
  }
};
