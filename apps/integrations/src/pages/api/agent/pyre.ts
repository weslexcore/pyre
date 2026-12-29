// Pyre Agent's window onto the goals, boards, inventory and schedule: the pyre-agents
// knowledge role calls this for every goal, board, card and inventory read,
// and for every change it proposes, on behalf of the person in the
// conversation. Their access is resolved here, fresh, from their email (the
// same lookup the dashboard's own gate makes), so a read never shows a board
// or a list they could not open and a proposal they could never apply is
// refused while the agent can still fix it. Proposals are stored pending
// (lib/pyre-agent/actions) and the person applies them from the chat, unless
// they turned on auto-approve for that kind of change.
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
//                      (the body may carry approval: 'settings' | 'ask' | 'auto',
//                      the chat's own approval mode; lib/pyre-agent/chat-capabilities,
//                      and routineRunId: in a routine's run, the kinds chosen for
//                      that routine apply too; lib/pyre-agent/routines)
//                      When the person has auto-approve on for that kind
//                      (lib/pyre-agent/preferences), or the chat turned it on,
//                      and the chat did not say ask first, it is applied at once, as
//                      them, through the routes Apply replays (lib/auth/act-as):
//                      → { proposal (status applied, or pending with the
//                      route's error), autoApprove: true }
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
//   What the agent remembers about the person is a proposal too (kinds
//   memory.create, memory.update, memory.delete; lib/pyre-agent/memories),
//   needing only the Pyre Agent page: the memories are their own.
//   The schedule ops need the schedule's manage grant. Confirming parts of a
//   draft is a proposal (op 'propose', kind schedule.review), applied only
//   when the person presses Apply — the agent never makes a draft live.
//
//   Artifacts (lib/pyre-agent/artifacts): pages the agent builds for the
//   person out of HTML, drawn in the chat in a sandboxed frame.
//     op 'artifact_create' → { title, kind?, html, save? } → { artifact }
//     op 'artifact_update' → { id, html? | edits?: [{ find, replace }], title?, kind?, save? }
//                            → { artifact } (their own only)
//     op 'artifact_get'    → { id } → { artifact: { …, html, canChange } }
//     op 'artifacts'       → the ones they own, and the ones shared with them
//   op 'routines' → their own routines: { id, title, schedule, paused, nextRunAt, url },
//                   the url opening that routine on /admin/ask/routines
//     op 'artifact_data'   → { source, input? } one of the reads a page may make
//                            (pyre.read), as this person: what the page will get
//
//   op 'email' → { to: string[], subject, bodyMd, plain?, routineRunId? } an internal email
//                (plain: true sends the body alone as text, no branded template),
//                written by the agent for this person and sent now: every
//                recipient must be an active person on the staff roster
//                ("me", "admins", "shift leads", "everyone", a display name,
//                or their staff email), or nothing is sent (lib/pyre-agent/email)
//                → { subject, sentTo, alreadySent, notSent } | 4xx { error }
//
//   op 'push'  → { title, body?, url? } a Pyre Agent alert to this person only: a row in
//                their inbox and, on the devices they turned push on for, a push
//                notification, as their own switches allow (lib/pyre-agent/push)
//                → { sent, inbox, push, devices?, delivered?, note } | 4xx { error }
//   op 'social_design_save' → { slug?, baseRevision?, title?, kind?, sizes?, files?: { html?, css? },
//                fromSlug?, description?, note? } a design on /admin/social, as this person:
//                a new one (from its html, or started from fromSlug) or a change against the
//                revision read, sending only the file that changes
//                → { design, previewPath, removed? } | 4xx { error, issues?, revision? }
//   op 'social_design_archive' → { slug, baseRevision, restore? } set a design aside, or back
//   Both need the Social & Print page and a sessionId (lib/pyre-agent/social).
//   The designs, one design and the brand guide are area reads (social_*).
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
import { actAs, sessionUserFor } from '@/lib/auth/act-as';
import { canViewBoardsTool } from '@/lib/boards/access';
import { getDb } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { json } from '@/lib/http/route';
import { INVENTORY_HREF } from '@/lib/inventory/types';
import { proposeAction } from '@/lib/pyre-agent/actions';
import { runArtifactRead } from '@/lib/pyre-agent/artifact-data';
import {
  artifactReceipt,
  artifactsForAgent,
  createArtifact,
  loadArtifact,
  updateArtifact,
} from '@/lib/pyre-agent/artifacts';
import { describeCadence } from '@/lib/pyre-agent/cadence';
import { appliesWithoutAskingIn, parseApprovalMode } from '@/lib/pyre-agent/chat-capabilities';
import { parseEmailInput, resolveRecipients, sendAgentEmail } from '@/lib/pyre-agent/email';
import { pagesForAgent, resolvePage } from '@/lib/pyre-agent/pages';
import { loadPreferences } from '@/lib/pyre-agent/preferences';
import { parsePushInput, sendAgentPush } from '@/lib/pyre-agent/push';
import { isPyreReadOp, runPyreRead } from '@/lib/pyre-agent/read-ops';
import { isAgentReadOp, runAgentRead } from '@/lib/pyre-agent/reads';
import { canUseSocial, NO_SOCIAL } from '@/lib/pyre-agent/reads/social';
import { cadenceOf, type RoutineRow, routineAutoApproves } from '@/lib/pyre-agent/routines';
import { loadScheduleDraft } from '@/lib/pyre-agent/schedule';
import { archiveDesignForAgent, saveDesignForAgent } from '@/lib/pyre-agent/social';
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
  JOURNEY_ACTION_KINDS,
  MEMORY_ACTION_KINDS,
  NEWSLETTER_ACTION_KINDS,
  PYRE_AGENT_HREF,
  SCHEDULE_ACTION_KINDS,
  SCHEDULE_SELF_ACTION_KINDS,
  SUBSCRIBER_ACTION_KINDS,
  TEMPLATE_ACTION_KINDS,
} from '@/lib/pyre-agent/types';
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
import { applyAction, runAsCaller } from '../admin/agent-actions';

const NO_BOARDS = 'This person has no boards; there are no goals or tasks to show them';
const NO_NEWSLETTERS =
  'This person does not hold the Newsletters page; its sections are not theirs to arrange';
const NO_JOURNEYS =
  'This person does not hold the Journeys page; its sections are not theirs to arrange';
const NO_TEMPLATES =
  'This person does not hold the Email Templates page; its templates are not theirs to change';
const NO_SUBSCRIBERS =
  'This person does not hold the Subscribers page; the mailing list is not theirs to change';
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

export const POST: APIRoute = async (context) => {
  const { request } = context;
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

  // The reads that answer from the person's own grants and change nothing
  // (goals, boards, cards, inventory, messages, the schedule reads) are
  // shared with artifacts; see lib/pyre-agent/read-ops.
  if (isPyreReadOp(body.op)) {
    try {
      const result = await runPyreRead(db, { email, access }, body.op, input);
      return json(result.body, result.status);
    } catch (error) {
      console.error('[pyre-agent] read failed:', error);
      return json({ error: error instanceof Error ? error.message : 'The read failed' }, 500);
    }
  }

  try {
    switch (body.op) {
      case 'artifact_create': {
        if (!sessionId) return json({ error: 'sessionId is required to make an artifact' }, 400);
        const result = await createArtifact(db, { email, sessionId }, input);
        if (!result.ok) return json({ error: result.error }, result.status);
        return json({ artifact: artifactReceipt(result.row, new URL(request.url).origin) });
      }
      case 'artifact_update': {
        if (!isUuid(input.id)) {
          return json({ error: 'id must be an artifact id from list_artifacts' }, 400);
        }
        const result = await updateArtifact(db, email, input.id, input);
        if (!result.ok) return json({ error: result.error }, result.status);
        return json({ artifact: artifactReceipt(result.row, new URL(request.url).origin) });
      }
      case 'artifact_get': {
        if (!isUuid(input.id)) {
          return json({ error: 'id must be an artifact id from list_artifacts' }, 400);
        }
        const found = await loadArtifact(db, email, input.id);
        if (!found) return json({ error: 'No artifact they can open has that id' }, 404);
        return json({
          artifact: {
            ...artifactReceipt(found.row, new URL(request.url).origin),
            canChange: found.role === 'owner',
            html: found.row.html,
          },
        });
      }
      case 'artifacts':
        return json(await artifactsForAgent(db, email, sessionId, new URL(request.url).origin));
      case 'routines': {
        const { data, error } = await db
          .from('pyre_agent_routines')
          .select('*')
          .eq('owner_email', email)
          .order('created_at', { ascending: true })
          .limit(50);
        if (error) return json({ error: error.message }, 500);
        return json({
          routines: ((data ?? []) as RoutineRow[]).map((row) => ({
            id: row.id,
            title: row.title,
            schedule: describeCadence(cadenceOf(row)),
            paused: !row.enabled,
            nextRunAt: row.next_run_at,
            url: `/admin/ask/routines#routine-${row.id}`,
          })),
          note: 'Their own routines, oldest first. Open one for them with open_page and its url; they run it or change it there.',
        });
      }
      case 'artifact_data': {
        const result = await runArtifactRead(
          db,
          { email, access },
          input.source,
          isRecord(input.input) ? input.input : {},
          access
        );
        return json(result.body, result.status);
      }
      case 'pages':
        return json(pagesForAgent(access));
      case 'open_page': {
        const page = resolvePage(access, input.url, input.highlight);
        if (!page.ok) return json({ error: page.error }, page.status);
        return json({ open: { url: page.url, title: page.title } });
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
        // A memory is the person's own: the Pyre Agent page is enough.
        const onMemory = (MEMORY_ACTION_KINDS as readonly string[]).includes(kind);
        const onNewsletters = (NEWSLETTER_ACTION_KINDS as readonly string[]).includes(kind);
        if (onNewsletters && !canViewPage(access, '/admin/newsletters')) {
          return json({ error: NO_NEWSLETTERS }, 403);
        }
        const onJourneys = (JOURNEY_ACTION_KINDS as readonly string[]).includes(kind);
        if (onJourneys && !canViewPage(access, '/admin/journeys')) {
          return json({ error: NO_JOURNEYS }, 403);
        }
        const onTemplates = (TEMPLATE_ACTION_KINDS as readonly string[]).includes(kind);
        if (onTemplates && !canViewPage(access, '/admin/email-templates')) {
          return json({ error: NO_TEMPLATES }, 403);
        }
        const onList = (SUBSCRIBER_ACTION_KINDS as readonly string[]).includes(kind);
        if (onList && !canViewPage(access, '/admin/subscribers')) {
          return json({ error: NO_SUBSCRIBERS }, 403);
        }
        const onEmails = onNewsletters || onJourneys || onTemplates || onList;
        const onBoards = !onInventory && !onSchedule && !onOwnSchedule && !onMemory && !onEmails;
        if (onBoards && !boards) {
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
        // Auto-approve (lib/pyre-agent/preferences): applied now, as the
        // person, through the routes Apply would replay; a refusal leaves it
        // pending with the route's reason, as a failed Apply does.
        // The chat may say otherwise for itself (lib/pyre-agent/chat-capabilities):
        // ask first, or auto-approve, still holding back what always asks.
        const prefs = await loadPreferences(db, email);
        const mode = parseApprovalMode(body.approval);
        if (
          appliesWithoutAskingIn(prefs, mode, kind as ActionKind) ||
          (isUuid(body.routineRunId) &&
            (await routineAutoApproves(db, body.routineRunId, email, kind as ActionKind)))
        ) {
          const user = await sessionUserFor(email);
          if (user) {
            const applied = await actAs(user, () =>
              applyAction(db, result.action.id, runAsCaller(context, false), { auto: true })
            );
            if ('action' in applied) return json({ proposal: applied.action, autoApprove: true });
            if ('dbError' in applied) {
              console.error('[pyre-agent] auto-apply failed:', applied.dbError.message);
            }
          }
        }
        return json({ proposal: result.action });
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
      case 'push': {
        if (!sessionId) return json({ error: 'sessionId is required to send an alert' }, 400);
        const parsed = parsePushInput(input);
        if (!parsed.ok) return json({ error: parsed.error }, 400);
        const result = await sendAgentPush(db, access, { email, sessionId, push: parsed.push });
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
      case 'social_design_save':
      case 'social_design_archive': {
        if (!sessionId) return json({ error: 'sessionId is required to save a design' }, 400);
        if (!canUseSocial(access)) return json({ error: NO_SOCIAL }, 403);
        const result =
          body.op === 'social_design_save'
            ? await saveDesignForAgent(access, email, input)
            : await archiveDesignForAgent(access, email, input);
        return json(result.body, result.status);
      }
      default:
        return json(
          {
            error:
              'op must be goals, board, cards, pages, open_page, inventory, inventory_orders, propose, messages, message, suggest, suggest_inventory, revise_suggestion, email, push, schedule_draft, schedule_start, schedule_revise, schedule_opening_hours, schedule_requests, schedule_availability, schedule_duties, schedule_timesheet, schedule_changes, artifact_create, artifact_update, artifact_get, artifacts, artifact_data, routines, social_design_save, or social_design_archive',
          },
          400
        );
    }
  } catch (error) {
    console.error('[pyre-agent] op failed:', error);
    return json({ error: error instanceof Error ? error.message : 'The read failed' }, 500);
  }
};
