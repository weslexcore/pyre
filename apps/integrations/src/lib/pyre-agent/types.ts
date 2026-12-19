// What a Pyre Agent action is, as the server stores it and the chat shows it:
// a change to the boards, the inventory (its items and orders), or a schedule draft the agent proposed in a
// conversation, applied only when the person in the conversation presses
// Apply. Pure and client-bundle-safe; the checks against live data are in
// ./actions.

export const PYRE_AGENT_HREF = '/admin/ask';

export const ACTION_KINDS = [
  'board.create',
  'board_card.create',
  'board_card.update',
  'board_card.comment',
  'goal_kpi.measure',
  'inventory.update',
  'inventory.create',
  'inventory_order.create',
  'inventory_order.update',
  'inventory_order.receive',
  'schedule.review',
  'opening_hours.change',
  'schedule_shift.create',
  'schedule_crew.change',
  'schedule_request.decide',
  'schedule_availability.change',
] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

/** The kinds that act on the boards, and the ones that act on the inventory. */
export const BOARD_ACTION_KINDS: readonly ActionKind[] = [
  'board.create',
  'board_card.create',
  'board_card.update',
  'board_card.comment',
  'goal_kpi.measure',
];
export const INVENTORY_ACTION_KINDS: readonly ActionKind[] = [
  'inventory.update',
  'inventory.create',
  'inventory_order.create',
  'inventory_order.update',
  'inventory_order.receive',
];
/** The schedule changes that need the schedule's manage grant: drafts, opening hours, shifts and their crews. */
export const SCHEDULE_ACTION_KINDS: readonly ActionKind[] = [
  'schedule.review',
  'opening_hours.change',
  'schedule_shift.create',
  'schedule_crew.change',
];
/**
 * The schedule changes anyone with the Schedule page may propose, each part
 * checked against what the board lets that person do (lib/pyre-agent/
 * schedule-edits): a manager decides requests and enters anyone's time off,
 * everyone else acts on their own.
 */
export const SCHEDULE_SELF_ACTION_KINDS: readonly ActionKind[] = [
  'schedule_request.decide',
  'schedule_availability.change',
];

export type ActionStatus = 'pending' | 'applying' | 'applied' | 'dismissed';

export const ACTION_KIND_LABELS: Record<ActionKind, string> = {
  'board.create': 'New board',
  'board_card.create': 'New task',
  'board_card.update': 'Task change',
  'board_card.comment': 'Comment',
  'goal_kpi.measure': 'KPI measurement',
  'inventory.update': 'Inventory change',
  'inventory.create': 'New inventory item',
  'inventory_order.create': 'New order',
  'inventory_order.update': 'Order change',
  'inventory_order.receive': 'Delivery',
  'schedule.review': 'Schedule draft',
  'opening_hours.change': 'Opening hours',
  'schedule_shift.create': 'New shifts',
  'schedule_crew.change': 'Shift crew',
  'schedule_request.decide': 'Schedule requests',
  'schedule_availability.change': 'Time off and preferences',
};

/**
 * One dashboard API call applying replays, as the person. `query` is the
 * call's query string (the inventory routes take the item as ?id=).
 * `columnKey` names a column on `board` to resolve into the body's columnId
 * at apply time — a card proposed onto a board the same action creates has
 * no column id yet. `after` is the index of an earlier call in the same
 * action that must have gone for this one to run (taking someone off a shift
 * only once their replacement is on).
 */
export interface ApplyStep {
  method: 'POST' | 'PATCH' | 'DELETE';
  path: string;
  query?: Record<string, string>;
  body: Record<string, unknown>;
  resolveColumn?: { board: string; key: string };
  after?: number;
}

/** The `request` column: the calls in order; the first one's result is the link. */
export interface ActionRequest {
  steps: ApplyStep[];
}

/** An action as the chat reads it. */
export interface ActionView {
  id: string;
  kind: ActionKind;
  summary: string;
  details: string[];
  rationale: string;
  status: ActionStatus;
  resultLabel: string | null;
  resultHref: string | null;
  error: string | null;
  createdAt: string;
}

/** The tools whose results carry a proposal for the chat to render. */
export function isProposeTool(tool: string): boolean {
  return tool.startsWith('propose_');
}

/** The proposal ids in a propose tool's output (JSON with { proposal: { id } }). */
export function proposalIdOf(output: string | undefined): string | null {
  if (!output) return null;
  try {
    const parsed = JSON.parse(output) as { proposal?: { id?: unknown } };
    return typeof parsed.proposal?.id === 'string' ? parsed.proposal.id : null;
  } catch {
    return null;
  }
}

/**
 * The tools whose results carry an SOP or message suggestion — filed in the
 * shift-note suggestion pipeline rather than as a proposal, and decided
 * through /api/admin/suggestions.
 */
export function isSuggestTool(tool: string): boolean {
  // revise_suggestion changes one that already exists; its result names it the same way.
  return tool.startsWith('suggest_') || tool === 'revise_suggestion';
}

/** The suggestion id in a suggest tool's output (JSON with { suggestion: { id } }). */
export function suggestionIdOf(output: string | undefined): string | null {
  return suggestionIdsIn(output)[0] ?? null;
}

/**
 * Every suggestion id in a suggest tool's output: { suggestion: { id } } for
 * one, { suggestions: [{ id }] } for a batch (inventory changes).
 */
export function suggestionIdsIn(output: string | undefined): string[] {
  if (!output) return [];
  try {
    const parsed = JSON.parse(output) as {
      suggestion?: { id?: unknown };
      suggestions?: { id?: unknown }[];
    };
    if (typeof parsed.suggestion?.id === 'string') return [parsed.suggestion.id];
    if (Array.isArray(parsed.suggestions)) {
      return parsed.suggestions
        .map((s) => s?.id)
        .filter((id): id is string => typeof id === 'string');
    }
    return [];
  } catch {
    return [];
  }
}
