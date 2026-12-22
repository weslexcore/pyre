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
// Client-bundle-safe.

import { type ActionKind, type AgentPreferences, appliesWithoutAsking } from './types';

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

/** The groups of tools a chat can switch off, as the scope names them. */
export const TOOL_GROUPS = ['web', 'boards', 'inventory', 'schedule'] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

export const TOOL_GROUP_CHOICES: Record<ToolGroup, { label: string; hint: string }> = {
  web: { label: 'Web search', hint: 'Search the web and read pages' },
  boards: { label: 'Goals & boards', hint: 'Goals, boards and tasks' },
  inventory: { label: 'Inventory', hint: 'Stock, counts and orders' },
  schedule: { label: 'Schedule', hint: 'Shifts, requests, time off and drafts' },
};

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
}

/** The groups this scope holds: the only ones the menu offers. */
export function toolGroupsOf(scope: ToolScope): ToolGroup[] {
  return TOOL_GROUPS.filter((group) => scope[group]);
}

/**
 * The scope with the chat's switched-off groups taken away, and the ones it
 * took away named in `toolsOff`, so the agent can say they were switched off
 * for this chat rather than that the person lacks them.
 */
export function narrowScope<S extends ToolScope>(
  scope: S,
  off: readonly ToolGroup[]
): S & { toolsOff: ToolGroup[] } {
  const narrowed: S & { toolsOff: ToolGroup[] } = { ...scope, toolsOff: [] };
  for (const group of off) {
    if (!scope[group]) continue;
    narrowed.toolsOff.push(group);
    narrowed[group] = false as S[ToolGroup];
    if (group === 'schedule') {
      narrowed.scheduleManage = false;
      narrowed.scheduleTimesheet = false;
      narrowed.scheduleChanges = false;
    }
  }
  return narrowed;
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
