// What a Pyre Agent action is, as the server stores it and the chat shows it:
// a change to the boards, the inventory (its items and orders), a schedule
// draft, or what the agent remembers about the person, proposed in a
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
  'board_section.change',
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
  'memory.create',
  'memory.update',
  'memory.delete',
  'newsletter_section.change',
  'journey_section.change',
  'email_template_section.change',
  'email_template.create',
  'email_template.change',
  'subscriber.add',
  'subscriber.change',
  'subscriber.unsubscribe',
  'segment.create',
  'segment.change',
  'segment.remove',
] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

/** The kinds that act on the boards, and the ones that act on the inventory. */
export const BOARD_ACTION_KINDS: readonly ActionKind[] = [
  'board.create',
  'board_card.create',
  'board_card.update',
  'board_card.comment',
  'goal_kpi.measure',
  'board_section.change',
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

/**
 * What Pyre Agent remembers about the person (lib/pyre-agent/memories): their
 * own, so the Pyre Agent page is all it takes to propose one.
 */
export const MEMORY_ACTION_KINDS: readonly ActionKind[] = [
  'memory.create',
  'memory.update',
  'memory.delete',
];

/** Arranging /admin/newsletters and /admin/journeys (./email-sections), each for whoever holds the page. */
export const NEWSLETTER_ACTION_KINDS: readonly ActionKind[] = ['newsletter_section.change'];
export const JOURNEY_ACTION_KINDS: readonly ActionKind[] = ['journey_section.change'];
/** The same for /admin/email-templates, and the templates made there (./email-templates). */
export const TEMPLATE_ACTION_KINDS: readonly ActionKind[] = [
  'email_template_section.change',
  'email_template.create',
  'email_template.change',
];

/** The mailing list and its segments (./subscribers), for whoever holds /admin/subscribers. */
export const SUBSCRIBER_ACTION_KINDS: readonly ActionKind[] = [
  'subscriber.add',
  'subscriber.change',
  'subscriber.unsubscribe',
  'segment.create',
  'segment.change',
  'segment.remove',
];

export type ActionStatus = 'pending' | 'applying' | 'applied' | 'dismissed';

export function isActionKind(value: unknown): value is ActionKind {
  return typeof value === 'string' && (ACTION_KINDS as readonly string[]).includes(value);
}

/**
 * A person's Pyre Agent approvals (public.pyre_agent_preferences): whether a
 * change the agent proposes is applied at once (autoApprove), and the kinds
 * that always wait for Apply anyway. The same rule decides whether a change
 * made from an artifact's page asks first.
 */
export interface AgentPreferences {
  autoApprove: boolean;
  alwaysAsk: ActionKind[];
}

/**
 * What always asks until the person says otherwise: the changes that reach
 * other people or reshape a whole board or week (the table's default too).
 */
export const DEFAULT_ALWAYS_ASK: readonly ActionKind[] = [
  'board.create',
  'board_section.change',
  'schedule.review',
  'opening_hours.change',
  'schedule_shift.create',
  'schedule_crew.change',
  'schedule_request.decide',
  'subscriber.add',
  'subscriber.unsubscribe',
  'segment.remove',
];

export const DEFAULT_AGENT_PREFERENCES: AgentPreferences = {
  autoApprove: false,
  alwaysAsk: [...DEFAULT_ALWAYS_ASK],
};

/** Whether a change of this kind goes through without the person pressing Apply. */
export function appliesWithoutAsking(prefs: AgentPreferences, kind: ActionKind): boolean {
  return prefs.autoApprove && !prefs.alwaysAsk.includes(kind);
}

/** What each kind does, in a line, for the settings page. */
export const ACTION_KIND_DESCRIPTIONS: Record<ActionKind, string> = {
  'board.create': 'Make a new board, with its goal and first tasks',
  'board_card.create': 'Add a task to a board',
  'board_card.update': 'Move, re-date, re-assign, rename or re-note a task',
  'board_card.comment': 'Comment on a task as you',
  'goal_kpi.measure': "Record a goal's KPI value",
  'board_section.change': 'Add or rename sections, and move boards between them',
  'inventory.update': 'Record a count or change an inventory item',
  'inventory.create': 'Add an item to the inventory list',
  'inventory_order.create': 'Record a new order with a vendor',
  'inventory_order.update': 'Change or cancel an order',
  'inventory_order.receive': 'Mark a delivery in, adding to stock',
  'schedule.review': "Confirm or drop parts of a week's schedule draft",
  'opening_hours.change': 'Change the opening hours, which re-plans the shifts',
  'schedule_shift.create': 'Add one-off shifts',
  'schedule_crew.change': 'Change who is on a live shift; they are told',
  'schedule_request.decide': 'Approve, deny, claim or withdraw schedule requests',
  'schedule_availability.change': 'Enter time off and shift preferences',
  'memory.create': 'Remember something new about you',
  'memory.update': 'Rewrite something it remembers about you',
  'memory.delete': 'Forget something it remembers about you',
  'newsletter_section.change':
    'Add, rename, remove or reorder newsletter sections, and move issues between them',
  'journey_section.change':
    'Add, rename, remove or reorder journey sections, and move journeys between them',
  'email_template_section.change':
    'Add, rename, remove or reorder template sections, and move templates between them',
  'email_template.create': 'Make a template to start newsletters and journey emails from',
  'email_template.change':
    "Rename, rewrite or describe a template your team made, or describe one of the app's emails",
  'subscriber.add': 'Add people to the mailing list; they get the welcome email',
  'subscriber.change': "Tag people on the mailing list, or edit someone's name or phone number",
  'subscriber.unsubscribe': "Unsubscribe people from our email, which can't be undone",
  'segment.create': 'Make a segment of the mailing list',
  'segment.change': 'Rename a segment, or change who is in it',
  'segment.remove': 'Delete a segment',
};

export const ACTION_KIND_LABELS: Record<ActionKind, string> = {
  'board.create': 'New board',
  'board_card.create': 'New task',
  'board_card.update': 'Task change',
  'board_card.comment': 'Comment',
  'goal_kpi.measure': 'KPI measurement',
  'board_section.change': 'Board sections',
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
  'memory.create': 'New memory',
  'memory.update': 'Memory change',
  'memory.delete': 'Forget a memory',
  'newsletter_section.change': 'Newsletter sections',
  'journey_section.change': 'Journey sections',
  'email_template_section.change': 'Template sections',
  'email_template.create': 'New email template',
  'email_template.change': 'Email template change',
  'subscriber.add': 'New subscribers',
  'subscriber.change': 'Subscriber change',
  'subscriber.unsubscribe': 'Unsubscribe',
  'segment.create': 'New segment',
  'segment.change': 'Segment change',
  'segment.remove': 'Delete segment',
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
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  query?: Record<string, string>;
  body: Record<string, unknown>;
  resolveColumn?: { board: string; key: string };
  /** A board filed into a section by name: its board-order call is worked out at apply time (./board-sections). */
  resolveSectionMove?: { board: string; section: string | null };
  /** Newsletter, journey or template sections, or what is in one, put first in this order: worked out at apply time (./email-sections). */
  resolveShelfOrder?: { sections: string[] } | { section: string | null; items: string[] };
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
  /** Applied as soon as it was proposed: the person has auto-approve on for this kind. */
  autoApplied: boolean;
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
