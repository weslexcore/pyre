// What one Pyre Agent conversation may do, chosen from the composer's options
// menu (components/admin/ChatCapabilities): how the changes it proposes are
// approved, and which groups of tools it has. The choice is the chat's own,
// kept with the conversation in this browser, and goes with every question
// from the next one sent (knowledge-ask), inside the knowledge scope:
//
// - approval rides to pyre-agents as scope.approval and comes back on each
//   propose call (/api/agent/pyre), which decides with it and the person's
//   own preferences whether the change applies at once.
// - tools switched off narrow the scope (narrowScope): the agent's tools and
//   prompt resolve from it every turn, so a group switched off is neither
//   offered nor callable. It only ever narrows: a group the person does not
//   hold stays off whatever the chat asks for.
//
// A saved routine makes the same choices for its runs (lib/pyre-agent/routines),
// kept on the routine: any group of tools, not only the ones a chat offers, and
// the exact kinds of change that apply without Apply.
//
// Client-bundle-safe.

import {
  type ActionKind,
  type AgentPreferences,
  appliesWithoutAsking,
  BOARD_ACTION_KINDS,
  INVENTORY_ACTION_KINDS,
  MEMORY_ACTION_KINDS,
  SCHEDULE_ACTION_KINDS,
  SCHEDULE_SELF_ACTION_KINDS,
} from './types';

/**
 * How this chat's proposals are approved:
 * - settings: the person's own preferences (/admin/ask/settings)
 * - ask: nothing applies until they press Apply, auto-approve or not
 * - auto: applied at once, except the kinds their preferences always ask for
 */
export const APPROVAL_MODES = ['settings', 'ask', 'auto'] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];
export const DEFAULT_APPROVAL_MODE: ApprovalMode = 'settings';

export const APPROVAL_CHOICES: Record<ApprovalMode, { label: string; hint: string }> = {
  settings: { label: 'Your settings', hint: 'As set in Pyre Agent settings' },
  ask: { label: 'Ask first', hint: 'Nothing changes until you press Apply' },
  auto: { label: 'Auto-approve', hint: 'Applies changes at once, except those set to always ask' },
};

export function parseApprovalMode(raw: unknown): ApprovalMode {
  return APPROVAL_MODES.find((mode) => mode === raw) ?? DEFAULT_APPROVAL_MODE;
}

/** Whether a change of this kind goes through without Apply, in a chat set to `mode`. */
export function appliesWithoutAskingIn(
  prefs: AgentPreferences,
  mode: ApprovalMode,
  kind: ActionKind
): boolean {
  if (mode === 'ask') return false;
  if (mode === 'auto') return appliesWithoutAsking({ ...prefs, autoApprove: true }, kind);
  return appliesWithoutAsking(prefs, kind);
}

/**
 * How the changes a routine proposes are approved: by its owner's settings,
 * never without Apply, or at once for exactly the kinds chosen for it (which
 * stand whatever the settings always ask for).
 */
export const ROUTINE_APPROVALS = ['settings', 'ask', 'chosen'] as const;
export type RoutineApproval = (typeof ROUTINE_APPROVALS)[number];

export const ROUTINE_APPROVAL_CHOICES: Record<RoutineApproval, { label: string; hint: string }> = {
  settings: APPROVAL_CHOICES.settings,
  ask: APPROVAL_CHOICES.ask,
  chosen: {
    label: 'Choose for this routine',
    hint: 'The changes you tick apply at once; the rest wait for Apply',
  },
};

export function parseRoutineApproval(raw: unknown): RoutineApproval {
  return ROUTINE_APPROVALS.find((approval) => approval === raw) ?? 'settings';
}

/**
 * The groups of tools that can be switched off, as the scope names them. Must
 * match TOOL_GROUPS and TOOL_GROUP_READS in apps/agents/agent/lib/role.ts.
 */
export const TOOL_GROUPS = [
  'web',
  'boards',
  'inventory',
  'schedule',
  'shift_notes',
  'incidents',
  'water',
  'lost_found',
  'guests',
  'emails',
  'business',
  'send',
] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

/** The ones a chat's options menu offers; a routine's form offers them all. */
export const CHAT_TOOL_GROUPS: readonly ToolGroup[] = ['web', 'boards', 'inventory', 'schedule'];

export const TOOL_GROUP_CHOICES: Record<ToolGroup, { label: string; hint: string }> = {
  web: { label: 'Web search', hint: 'Search the web and read pages' },
  boards: { label: 'Goals & boards', hint: 'Goals, boards and tasks' },
  inventory: { label: 'Inventory', hint: 'Stock, counts and orders' },
  schedule: { label: 'Schedule', hint: 'Shifts, requests, time off and drafts' },
  shift_notes: { label: 'Shift notes', hint: 'What staff wrote on shift' },
  incidents: { label: 'Incidents', hint: 'Incident reports' },
  water: { label: 'Water log', hint: 'Cold tub tests, doses and refills' },
  lost_found: { label: 'Lost & found', hint: 'Items found and claimed' },
  guests: { label: 'Guests', hint: 'Sessions, check-ins and guest profiles' },
  emails: {
    label: 'Email marketing',
    hint: 'Newsletters, journeys, templates, subscribers and campaigns',
  },
  business: { label: 'Business numbers', hint: 'Revenue and costs, Momence and Stripe' },
  send: { label: 'Send emails & alerts', hint: 'Email the team, and send you alerts' },
};

/** The area reads (lib/pyre-agent/reads) that go with a group. */
const TOOL_GROUP_READS: Partial<Record<ToolGroup, readonly string[]>> = {
  schedule: ['schedule_lint', 'find_a_time'],
  lost_found: ['lost_found'],
  guests: ['guest_sessions', 'guest_checkins', 'guest_profile'],
  emails: [
    'campaigns',
    'campaign_performance',
    'email_stats',
    'journeys',
    'journey',
    'newsletters',
    'newsletter',
    'email_templates',
    'email_events',
    'subscribers',
    'segments',
  ],
  business: ['business_overview', 'momence', 'stripe'],
};

/** The group a kind of change needs, or null for one that needs none (its memories). */
export function toolGroupOfKind(kind: ActionKind): ToolGroup | null {
  if (MEMORY_ACTION_KINDS.includes(kind)) return null;
  if (BOARD_ACTION_KINDS.includes(kind)) return 'boards';
  if (INVENTORY_ACTION_KINDS.includes(kind)) return 'inventory';
  if (SCHEDULE_ACTION_KINDS.includes(kind) || SCHEDULE_SELF_ACTION_KINDS.includes(kind)) {
    return 'schedule';
  }
  return 'emails';
}

export function isToolGroup(value: unknown): value is ToolGroup {
  return typeof value === 'string' && (TOOL_GROUPS as readonly string[]).includes(value);
}

/** The groups named by untrusted input, known ones only, in order. */
export function parseToolsOff(raw: unknown): ToolGroup[] {
  if (!Array.isArray(raw)) return [];
  return TOOL_GROUPS.filter((group) => raw.includes(group));
}

/** The parts of a scope each group stands for. */
interface ToolScope {
  web: boolean;
  boards: boolean;
  inventory: boolean;
  schedule: boolean;
  scheduleManage: boolean;
  scheduleTimesheet: boolean;
  scheduleChanges: boolean;
  shiftNotes: 'all' | 'mine' | null;
  incidents: 'all' | 'mine' | null;
  water: boolean;
  reads: string[];
}

function holdsGroup(scope: ToolScope, group: ToolGroup): boolean {
  switch (group) {
    case 'web':
    case 'boards':
    case 'inventory':
    case 'schedule':
    case 'water':
      return scope[group];
    case 'shift_notes':
      return scope.shiftNotes !== null;
    case 'incidents':
      return scope.incidents !== null;
    // Everyone with Pyre Agent may write to the team.
    case 'send':
      return true;
    default:
      return (TOOL_GROUP_READS[group] ?? []).some((op) => scope.reads.includes(op));
  }
}

/** The groups this scope holds: the only ones worth offering. */
export function toolGroupsOf(scope: ToolScope): ToolGroup[] {
  return TOOL_GROUPS.filter((group) => holdsGroup(scope, group));
}

/**
 * The scope with the switched-off groups taken away, and the ones it took
 * away named in `toolsOff`, so the agent can say they were switched off
 * rather than that the person lacks them. 'send' has no flag of its own: the
 * agent refuses it by name.
 */
export function narrowScope<S extends ToolScope>(
  scope: S,
  off: readonly ToolGroup[]
): S & { toolsOff: ToolGroup[] } {
  const toolsOff = off.filter((group) => holdsGroup(scope, group));
  const isOff = (group: ToolGroup) => toolsOff.includes(group);
  const readsOff = new Set(toolsOff.flatMap((group) => TOOL_GROUP_READS[group] ?? []));
  const schedule = !isOff('schedule');
  return {
    ...scope,
    web: scope.web && !isOff('web'),
    boards: scope.boards && !isOff('boards'),
    inventory: scope.inventory && !isOff('inventory'),
    schedule: scope.schedule && schedule,
    scheduleManage: scope.scheduleManage && schedule,
    scheduleTimesheet: scope.scheduleTimesheet && schedule,
    scheduleChanges: scope.scheduleChanges && schedule,
    shiftNotes: isOff('shift_notes') ? null : scope.shiftNotes,
    incidents: isOff('incidents') ? null : scope.incidents,
    water: scope.water && !isOff('water'),
    reads: scope.reads.filter((op) => !readsOff.has(op)),
    toolsOff,
  };
}

/** One chat's choices. */
export interface ChatCapabilities {
  approval: ApprovalMode;
  toolsOff: ToolGroup[];
}

export const DEFAULT_CHAT_CAPABILITIES: ChatCapabilities = {
  approval: DEFAULT_APPROVAL_MODE,
  toolsOff: [],
};

export function parseChatCapabilities(raw: unknown): ChatCapabilities {
  const value = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  return { approval: parseApprovalMode(value.approval), toolsOff: parseToolsOff(value.toolsOff) };
}

export function isDefaultCapabilities(caps: ChatCapabilities): boolean {
  return caps.approval === DEFAULT_APPROVAL_MODE && caps.toolsOff.length === 0;
}
