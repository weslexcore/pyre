// Pyre Agent's goals-and-boards tools: reads (every goal and where it stands,
// one board, a card search) and proposals (a new board, a new card, a change
// to a card, a comment, a KPI reading). All of it goes through the
// integrations app's /api/agent/pyre as the person in the conversation —
// their email from the session's scope, never from the model — which
// resolves their board grants on every call and owns the progress math, so
// nothing here re-implements either. A proposal is stored pending and shown
// to the person in the chat with Apply and Dismiss; nothing here changes a
// board. The inventory tools (./inventory) share the same call.

import { postAgentApi } from '../api';
import { groupOfRead, type KnowledgeScope, switchedOffError, type ToolGroup } from '../role';

export type ProposalKind =
  | 'board.create'
  | 'board_card.create'
  | 'board_card.update'
  | 'board_card.comment'
  | 'goal_kpi.measure'
  | 'board_section.change'
  | 'inventory.update'
  | 'inventory.create'
  | 'inventory_order.create'
  | 'inventory_order.update'
  | 'inventory_order.receive'
  | 'schedule.review'
  | 'opening_hours.change'
  | 'schedule_shift.create'
  | 'schedule_crew.change'
  | 'schedule_request.decide'
  | 'schedule_availability.change'
  | 'newsletter_section.change'
  | 'journey_section.change'
  | 'email_template_section.change'
  | 'email_template.create'
  | 'email_template.change'
  | 'subscriber.add'
  | 'subscriber.change'
  | 'subscriber.unsubscribe'
  | 'segment.create'
  | 'segment.change'
  | 'segment.remove'
  | MemoryKind;

/** What the agent remembers about the person (./memories). */
export type MemoryKind = 'memory.create' | 'memory.update' | 'memory.delete';

/** The memory kinds: the person's own, so Pyre Agent itself is all they need. */
export const MEMORY_KINDS: readonly ProposalKind[] = [
  'memory.create',
  'memory.update',
  'memory.delete',
];

export type PyreOp =
  | 'goals'
  | 'board'
  | 'cards'
  | 'pages'
  | 'open_page'
  | 'inventory'
  | 'inventory_orders'
  | 'propose'
  | 'messages'
  | 'message'
  | 'suggest'
  | 'suggest_inventory'
  | 'email'
  | 'push'
  | 'schedule_draft'
  | 'schedule_start'
  | 'schedule_revise'
  | 'schedule_opening_hours'
  | 'schedule_requests'
  | 'schedule_availability'
  | 'schedule_duties'
  | 'schedule_timesheet'
  | 'schedule_changes'
  | 'artifact_create'
  | 'artifact_update'
  | 'artifact_get'
  | 'artifacts'
  | 'artifact_data'
  | 'routines';

/** The schedule reads: anyone with the Schedule page, each showing what the board would show them. */
export const SCHEDULE_READ_OPS: readonly PyreOp[] = [
  'schedule_requests',
  'schedule_availability',
  'schedule_duties',
  'schedule_timesheet',
  'schedule_changes',
];

/** The email pages it can arrange or change, by the read that says the person holds each. */
const EMAIL_AREAS = {
  newsletters: 'Newsletters',
  journeys: 'Journeys',
  email_templates: 'Email Templates',
  subscribers: 'Subscribers',
} as const;
type EmailArea = keyof typeof EMAIL_AREAS;
const isEmailArea = (area: string): area is EmailArea => area in EMAIL_AREAS;

/**
 * Which page an op or proposal needs the person to hold. Messages,
 * suggestions and email need none beyond Pyre Agent itself: everyone reads
 * the messages addressed to them, anyone may suggest (someone else decides),
 * and anyone may email the team (only the team: the integrations app
 * refuses any recipient not on the staff roster).
 */
export function areaOf(
  op: PyreOp,
  kind?: ProposalKind
): 'boards' | 'inventory' | 'schedule' | 'schedule_read' | 'schedule_changes' | EmailArea | 'any' {
  if (op === 'messages' || op === 'message' || op === 'suggest' || op === 'email' || op === 'push') {
    return 'any';
  }
  // The directory of pages, and opening one: the integrations app answers
  // from the pages the person holds, whichever those are.
  if (op === 'pages' || op === 'open_page') return 'any';
  // Artifacts are the person's own pages; each read one makes is checked by
  // the integrations app against the page that read needs.
  if (op.startsWith('artifact')) return 'any';
  // Their own routines and memories: nothing beyond Pyre Agent itself.
  if (op === 'routines') return 'any';
  if (op === 'propose' && kind && MEMORY_KINDS.includes(kind)) return 'any';
  if (kind === 'newsletter_section.change') return 'newsletters';
  if (kind === 'journey_section.change') return 'journeys';
  if (kind?.startsWith('email_template')) return 'email_templates';
  if (kind?.startsWith('subscriber.') || kind?.startsWith('segment.')) return 'subscribers';
  if (op === 'schedule_changes') return 'schedule_changes';
  if (SCHEDULE_READ_OPS.includes(op)) return 'schedule_read';
  // Deciding requests and entering time off or preferences need only the
  // Schedule page: the integrations app checks each part against what the
  // board lets the person do (their own asks for an employee, anyone's for
  // a manager).
  if (kind === 'schedule_request.decide' || kind === 'schedule_availability.change') {
    return 'schedule_read';
  }
  if (
    op.startsWith('schedule_') ||
    kind === 'schedule.review' ||
    kind === 'opening_hours.change' ||
    kind === 'schedule_shift.create' ||
    kind === 'schedule_crew.change'
  ) {
    return 'schedule';
  }
  if (op === 'inventory' || op === 'inventory_orders' || op === 'suggest_inventory') {
    return 'inventory';
  }
  if (op === 'propose' && kind?.startsWith('inventory')) return 'inventory';
  return 'boards';
}

/** The group an artifact's source reads from, or null for one that is always available. */
function groupOfSource(source: unknown): ToolGroup | null {
  if (typeof source !== 'string') return null;
  if (source === 'goals' || source === 'board' || source === 'cards') return 'boards';
  if (source.startsWith('inventory')) return 'inventory';
  if (source === 'shift_notes' || source === 'incidents') return source;
  if (source === 'water_log') return 'water';
  if (source === 'shifts' || source === 'staff') return 'schedule';
  return groupOfRead(source) ?? (source.startsWith('schedule_') ? 'schedule' : null);
}

/** The group of tools a call belongs to, or null for one that is always available. */
function groupOf(
  op: PyreOp,
  area: ReturnType<typeof areaOf>,
  input: Record<string, unknown>
): ToolGroup | null {
  if (op === 'email' || op === 'push') return 'send';
  if (op === 'artifact_data') return groupOfSource(input.source);
  if (area === 'any') return null;
  if (isEmailArea(area)) return 'emails';
  return area === 'boards' || area === 'inventory' ? area : 'schedule';
}

/**
 * One call to /api/agent/pyre as the person. Refused here, before the
 * network, when the scope says they do not hold the page the op reads; the
 * integrations app checks again with their live grants.
 */
export async function callPyre(
  scope: KnowledgeScope,
  sessionId: string | null,
  op: PyreOp,
  input: Record<string, unknown>,
  /** The tool's abort signal; read ops only (lib/api.ts). */
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const area = areaOf(op, input.kind as ProposalKind | undefined);
  const off = switchedOffError(scope, groupOf(op, area, input));
  if (off) return { error: off };
  if (area === 'boards' && !scope.boards) {
    return { error: 'This person has no boards, so there are no goals or tasks to show them.' };
  }
  if (isEmailArea(area) && !scope.reads.includes(area)) {
    return {
      error: `This person does not hold the ${EMAIL_AREAS[area]} page, so they cannot change it.`,
    };
  }
  if (area === 'inventory' && !scope.inventory) {
    return { error: 'This person does not hold the Inventory page, so the list is not available.' };
  }
  if ((area === 'schedule_read' || area === 'schedule_changes') && !scope.schedule) {
    return {
      error:
        'This person does not hold the Schedule page, so the staff schedule is not available to them.',
    };
  }
  if (area === 'schedule_changes' && !scope.scheduleChanges) {
    return {
      error:
        'The schedule change log is only for people with change-log access or admins; an admin can grant it on /admin/users.',
    };
  }
  if (area === 'schedule' && !scope.scheduleManage) {
    return {
      error:
        'This person cannot manage the schedule, so they cannot draft or confirm one, change the opening hours, or change who is on a shift. A schedule manager or an admin can.',
    };
  }
  if (!scope.email) return { error: 'This session has no asker email; this is unavailable.' };
  const { status, body } = await postAgentApi('/api/agent/pyre', {
    email: scope.email,
    sessionId,
    op,
    input,
    // The chat's approval mode: the route decides with it whether a proposal applies at once.
    // In a routine's run, which run: the kinds chosen for the routine apply too.
    ...(op === 'propose'
      ? {
          approval: scope.approval,
          ...(scope.routineRunId ? { routineRunId: scope.routineRunId } : {}),
        }
      : {}),
  }, signal);
  if (status >= 400) {
    return { error: typeof body.error === 'string' ? body.error : `Request failed (HTTP ${status})` };
  }
  return body;
}

export function getGoalsAndBoards(scope: KnowledgeScope, signal?: AbortSignal) {
  return callPyre(scope, null, 'goals', {}, signal);
}

export function readBoard(scope: KnowledgeScope, slug: string, signal?: AbortSignal) {
  return callPyre(scope, null, 'board', { slug }, signal);
}

export function findCards(
  scope: KnowledgeScope,
  input: Record<string, unknown>,
  signal?: AbortSignal
) {
  return callPyre(scope, null, 'cards', input, signal);
}

/**
 * Store one proposal for the person to apply. The result tells the model it
 * is waiting on them — so the answer says "proposed", never "done".
 */
export async function propose(
  scope: KnowledgeScope,
  sessionId: string | null,
  kind: ProposalKind,
  input: Record<string, unknown>
) {
  if (!sessionId) return { error: 'No session to attach the proposal to.' };
  const result = await callPyre(scope, sessionId, 'propose', { ...input, kind });
  if ('error' in result) return result;
  return { ...result, note: proposalNote(result) };
}

/**
 * What the model is told a propose call did. With auto-approve on (the
 * person's own setting, for that kind) it was applied at once, or it tried
 * and the route refused it, leaving it pending with the reason.
 */
export function proposalNote(result: Record<string, unknown>): string {
  const proposal = (result.proposal ?? {}) as { status?: unknown; error?: unknown };
  if (result.autoApprove === true && proposal.status === 'applied') {
    return 'Applied: this person lets this kind of change through without asking, so it is done, not waiting for them. Say what you changed in the past tense, and link resultHref when there is one.';
  }
  if (result.autoApprove === true) {
    return `Auto-approve tried to apply it and it was refused: ${String(proposal.error ?? 'no reason given')}. It waits in the chat with Apply and Dismiss; say why, and fix and propose again if you can.`;
  }
  return 'Proposed, not applied: it shows in the chat with Apply and Dismiss, and nothing changes until the person presses Apply.';
}
