// Which agent a session is. One Eve deployment hosts three roles — the
// staff-scheduling drafter (the original, and the default), the knowledge
// assistant, and the suggester — and the role is decided when the session is
// created: the integrations app sends `x-pyre-agent: knowledge` plus the
// asking staff member's knowledge scope, or `x-pyre-agent: suggester` plus
// the suggestion run and the record it is about, and the channel
// (agent/channels/eve.ts) stamps them onto the session's auth attributes.
// Instructions, model and tools then resolve per session from those
// attributes (agent/instructions/role.ts, agent/agent.ts,
// agent/tools/role_tools.ts). Anything without the header — cron schedules,
// the schedule board's draft button, evals by default — is the scheduler.

import type { SessionAuth, SessionAuthContext } from 'eve/context';

export type AgentRole = 'scheduler' | 'knowledge' | 'suggester';

export const AGENT_HEADER = 'x-pyre-agent';
export const SCOPE_HEADER = 'x-pyre-knowledge-scope';
/** Suggester sessions: the suggestion run to save into, and the record it is about. */
export const SUGGEST_RUN_HEADER = 'x-pyre-suggest-run';
export const SUGGEST_SOURCE_HEADER = 'x-pyre-suggest-source';
/** Knowledge sessions a saved routine opened: the run to report back on when the turn ends. */
export const ROUTINE_RUN_HEADER = 'x-pyre-routine-run';
/** Knowledge sessions a task comment naming the agent opened: the mention to report back on. */
export const CARD_MENTION_HEADER = 'x-pyre-card-mention';
/** Knowledge sessions an email to the agent's address opened: the email run to report back on. */
export const EMAIL_RUN_HEADER = 'x-pyre-email-run';

/** Knowledge messages: which model answers this one (the chat's Intelligence choice). */
export const INTELLIGENCE_HEADER = 'x-pyre-intelligence';

/** The levels a person can choose, as the integrations app names them (lib/models.ts). */
export const INTELLIGENCES = ['low', 'medium', 'high'] as const;
export type Intelligence = (typeof INTELLIGENCES)[number];

/** What answers when nobody chose: Sonnet. The integrations app has the same default. */
export const DEFAULT_INTELLIGENCE: Intelligence = 'medium';

/** A level from a header or attribute; the default when it is not one. */
export function parseIntelligence(raw: unknown): Intelligence {
  return INTELLIGENCES.find((intelligence) => intelligence === raw) ?? DEFAULT_INTELLIGENCE;
}

/** The record types a suggester session can be about (the integrations app's sources). */
export const SUGGEST_SOURCE_TYPES = ['shift_note'] as const;
export type SuggestSourceType = (typeof SUGGEST_SOURCE_TYPES)[number];

/**
 * What a suggester session works on: the record it reads, and the run its
 * suggestions are saved into (null in evals, which only ever dry-run).
 */
export interface SuggestTarget {
  runId: string | null;
  source: { type: SuggestSourceType; id: string } | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A run id from a header, or null. */
export function parseSuggestRun(raw: unknown): string | null {
  return typeof raw === 'string' && UUID_RE.test(raw.trim()) ? raw.trim().toLowerCase() : null;
}

/** `shift_note:<uuid>` from a header, or null when it is not one. */
export function parseSuggestSource(raw: unknown): SuggestTarget['source'] {
  if (typeof raw !== 'string') return null;
  const [type, id, ...rest] = raw.trim().split(':');
  if (rest.length > 0 || !id || !UUID_RE.test(id)) return null;
  if (!(SUGGEST_SOURCE_TYPES as readonly string[]).includes(type)) return null;
  return { type: type as SuggestSourceType, id: id.toLowerCase() };
}

export const SOP_ROLES = ['staff', 'shift_lead', 'admin'] as const;
export type SopRole = (typeof SOP_ROLES)[number];

/** How much of a log source the asker may read. */
export type LogScope = 'all' | 'mine' | null;

/**
 * The asking staff member's dashboard access, as resolved by the
 * integrations app (which owns the staff table and the SOP grant rules).
 * Every knowledge tool filters by it.
 */
export interface KnowledgeScope {
  /** Their SOP role — admins read everything, others read what their grants allow. */
  role: SopRole;
  /** Their session email, lowercased; empty when the session has none. */
  email: string;
  /** Shift notes: admins read all, 'mine' = the shared notes plus their own, null = no page grant. */
  shiftNotes: LogScope;
  /** Incident reports: incidents:manage reads all, reporters their own, null = no page grant. */
  incidents: LogScope;
  /** Whether they hold the /admin/water page (the cold tub water log). */
  water: boolean;
  /**
   * Whether they hold the /admin/schedule page (the staff schedule: shifts,
   * who is working them, hours). The board shows every shift and its crew to
   * anyone with the grant, so this is all-or-nothing; the tools find the
   * asker's own shifts through the staff row matching `email`.
   */
  schedule: boolean;
  /**
   * Whether they manage the schedule (schedule:manage, or admin): the
   * schedule-draft tools — read the week's draft, start or revise one, and
   * propose confirming parts of it — are offered only then, and the
   * integrations app checks the live grant again on every call.
   */
  scheduleManage: boolean;
  /**
   * Whether they see everyone's hours and pay on the timesheet
   * (schedule:timesheet, or an admin with the schedule page). Without it the
   * timesheet shows everyone's hours to schedule managers and only their own
   * to everyone else; the integrations app applies the grant on every call.
   */
  scheduleTimesheet: boolean;
  /**
   * Whether they read the schedule change log (schedule:changes, or an admin
   * with the schedule page): get_schedule_changes is offered only then.
   */
  scheduleChanges: boolean;
  /**
   * Whether they hold the Boards tool or any single board (goals, boards,
   * and their cards). Which boards, and whether they may create one, the
   * integrations app resolves from `email` on every call (/api/agent/pyre),
   * so this only decides whether the board tools are offered.
   */
  boards: boolean;
  /**
   * Whether they hold the Inventory page (the supplies list: stock, counts,
   * re-order levels). Everyone with the page reads the whole list and may
   * count; whether they may change anything else the integrations app
   * resolves per call, so this only decides whether the tools are offered.
   */
  inventory: boolean;
  /**
   * Whether the admins have web access switched on for Pyre Agent (the
   * pyre_agent.web setting in the integrations app): search_web and
   * read_web_page answer only then. Off when the caller sends nothing.
   */
  web: boolean;
  /**
   * The area reads this person may call, by op name (checklist_runs,
   * guest_checkins, lost_found, …): each read's own page grant, resolved by
   * the integrations app from lib/pyre-agent/reads there, and checked again
   * on every call. See agent/lib/knowledge/area-reads.ts.
   */
  reads: string[];
  /**
   * How this chat's proposals are approved, the chat's own choice (the
   * integrations app's lib/pyre-agent/chat-capabilities): 'settings' follows
   * the person's preferences, 'ask' never applies without Apply, 'auto'
   * applies at once except what they always ask for. Sent back on each
   * propose call, which decides; the agent only passes it on.
   */
  approval: ApprovalMode;
  /**
   * The groups of tools the person switched off, for this chat or on the
   * routine that opened it. The flags above are already off for them; this
   * only says why, so the agent does not tell them they lack a page they
   * hold. 'send' has no flag: callPyre refuses it by name.
   */
  toolsOff: ToolGroup[];
  /**
   * The routine run this message opened, sent back on each propose call, which
   * applies at once the kinds of change the routine's owner chose for it.
   */
  routineRunId?: string;
}

export const APPROVAL_MODES = ['settings', 'ask', 'auto'] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

/** The groups of tools a chat or a routine can switch off, as the integrations app names them. */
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

/** Each group as the person reads it in the chat's options menu and on a routine. */
export const TOOL_GROUP_NAMES: Record<ToolGroup, string> = {
  web: 'Web search',
  boards: 'Goals & boards',
  inventory: 'Inventory',
  schedule: 'Schedule',
  shift_notes: 'Shift notes',
  incidents: 'Incidents',
  water: 'Water log',
  lost_found: 'Lost & found',
  guests: 'Guests',
  emails: 'Email marketing',
  business: 'Business numbers',
  send: 'Send emails & alerts',
};

/** The area reads that go with a group; the integrations app takes them off `reads`. */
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

/** The group an area read belongs to, or null for one that is always available. */
export function groupOfRead(op: string): ToolGroup | null {
  return TOOL_GROUPS.find((group) => TOOL_GROUP_READS[group]?.includes(op)) ?? null;
}

/** The refusal for a group the person switched off, or null when it is on. */
export function switchedOffError(
  scope: { toolsOff?: readonly string[] },
  group: ToolGroup | null
): string | null {
  if (!group || !scope.toolsOff?.includes(group)) return null;
  return `${TOOL_GROUP_NAMES[group]} is switched off for this chat. The person can switch it back on where they switched it off: the options menu (+) beside the message box, or the routine's Edit form on /admin/ask/routines when a routine opened this chat.`;
}

/** The scope a knowledge session gets when the caller sends none: staff-level SOPs only. */
export const DEFAULT_KNOWLEDGE_SCOPE: KnowledgeScope = {
  role: 'staff',
  email: '',
  shiftNotes: null,
  incidents: null,
  water: false,
  schedule: false,
  scheduleManage: false,
  scheduleTimesheet: false,
  scheduleChanges: false,
  boards: false,
  inventory: false,
  web: false,
  reads: [],
  approval: 'settings',
  toolsOff: [],
};

function logScope(value: unknown): LogScope {
  return value === 'all' || value === 'mine' ? value : null;
}

/** Parse a scope from untrusted JSON, falling back field by field to the default. */
export function parseKnowledgeScope(raw: unknown): KnowledgeScope {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return { ...DEFAULT_KNOWLEDGE_SCOPE };
    }
  }
  if (typeof value !== 'object' || value === null) return { ...DEFAULT_KNOWLEDGE_SCOPE };
  const v = value as Record<string, unknown>;
  const role = (SOP_ROLES as readonly string[]).includes(String(v.role))
    ? (v.role as SopRole)
    : 'staff';
  const email = typeof v.email === 'string' ? v.email.trim().toLowerCase().slice(0, 320) : '';
  return {
    role,
    email,
    shiftNotes: logScope(v.shiftNotes),
    incidents: logScope(v.incidents),
    water: v.water === true,
    schedule: v.schedule === true,
    scheduleManage: v.scheduleManage === true,
    scheduleTimesheet: v.scheduleTimesheet === true,
    scheduleChanges: v.scheduleChanges === true,
    boards: v.boards === true,
    inventory: v.inventory === true,
    web: v.web === true,
    reads: parseReads(v.reads),
    approval: APPROVAL_MODES.find((mode) => mode === v.approval) ?? 'settings',
    toolsOff: Array.isArray(v.toolsOff)
      ? TOOL_GROUPS.filter((group) => (v.toolsOff as unknown[]).includes(group))
      : [],
    ...(typeof v.routineRunId === 'string' && UUID_RE.test(v.routineRunId)
      ? { routineRunId: v.routineRunId }
      : {}),
  };
}

/** Op names only (lowercase words and underscores), deduplicated, at most 40. */
function parseReads(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ops = value.filter(
    (op): op is string => typeof op === 'string' && /^[a-z][a-z_]{0,39}$/.test(op)
  );
  return [...new Set(ops)].slice(0, 40);
}

function attribute(auth: SessionAuthContext | null, key: string): string | undefined {
  const value = auth?.attributes[key];
  return typeof value === 'string' ? value : undefined;
}

/**
 * The role and scope of a session. The initiator decides the role: a
 * follow-up in the same conversation must not flip an agent mid-session, so
 * `current` is only consulted for it when there is no initiator (which
 * should not happen, but the scheduler default keeps a stray session harmless
 * — its tools cannot read the knowledge base).
 *
 * In a knowledge session the scope is the person asking this turn. A
 * conversation can be shared (the dashboard's pyre_agent_conversation_shares),
 * and each person in it asks with their own access: a follow-up that carries
 * a knowledge scope of its own is answered within that scope, not the
 * scope of whoever opened the session. `owner` is the opener's email, whose
 * conversation it stays in the audit log.
 */
export function resolveRole(auth: SessionAuth | undefined): {
  role: AgentRole;
  scope: KnowledgeScope;
  suggest: SuggestTarget | null;
  /** Knowledge sessions: the email of the person who opened the session. */
  owner?: string;
} {
  const principal = auth?.initiator ?? auth?.current ?? null;
  switch (attribute(principal, 'agent')) {
    case 'knowledge': {
      const current = auth?.current ?? null;
      const asker =
        attribute(current, 'agent') === 'knowledge' && attribute(current, 'scope')
          ? current
          : principal;
      return {
        role: 'knowledge',
        scope: parseKnowledgeScope(attribute(asker, 'scope')),
        suggest: null,
        owner: parseKnowledgeScope(attribute(principal, 'scope')).email,
      };
    }
    case 'suggester':
      return {
        role: 'suggester',
        scope: { ...DEFAULT_KNOWLEDGE_SCOPE },
        suggest: {
          runId: parseSuggestRun(attribute(principal, 'run')),
          source: parseSuggestSource(attribute(principal, 'source')),
        },
      };
    default:
      return { role: 'scheduler', scope: { ...DEFAULT_KNOWLEDGE_SCOPE }, suggest: null };
  }
}

/**
 * The routine run a knowledge session was opened for, or null for a person's
 * own conversation. Read from the initiator only, like the role.
 */
export function routineRunOf(auth: SessionAuth | undefined): string | null {
  const principal = auth?.initiator ?? auth?.current ?? null;
  if (attribute(principal, 'agent') !== 'knowledge') return null;
  return parseSuggestRun(attribute(principal, 'routine'));
}

/**
 * Whether this turn is a routine's own run, and not a follow-up someone wrote
 * in the chat it opened. Read from the message itself: the initiator stays the
 * routine for as long as the session lives.
 */
export function isRoutineTurn(auth: SessionAuth | undefined): boolean {
  const message = auth?.current ?? null;
  return routineRunOf(auth) !== null && parseSuggestRun(attribute(message, 'routine')) !== null;
}

/**
 * The task-comment mention this turn answers (someone named the agent in a
 * comment on a card), or null for any other turn. A task's mentions all
 * continue one session, each message carrying its own mention id, and a
 * message sent into it from the Pyre Agent page carries none: so this is
 * read from the message being answered, like the scope, in a session whose
 * role (from the initiator) is knowledge.
 */
export function cardMentionOf(auth: SessionAuth | undefined): string | null {
  const principal = auth?.initiator ?? auth?.current ?? null;
  if (attribute(principal, 'agent') !== 'knowledge') return null;
  const current = auth?.current ?? null;
  const message = attribute(current, 'agent') === 'knowledge' ? current : principal;
  return parseSuggestRun(attribute(message, 'cardMention'));
}

/**
 * The email this turn answers (a staff member emailed the agent's address),
 * or null for any other turn. An email thread continues one session, each
 * email carrying its own run id, and a message sent into it from the Pyre
 * Agent page carries none: so, like the task-comment mention, this is read
 * from the message being answered, in a session whose role (from the
 * initiator) is knowledge.
 */
export function emailRunOf(auth: SessionAuth | undefined): string | null {
  const principal = auth?.initiator ?? auth?.current ?? null;
  if (attribute(principal, 'agent') !== 'knowledge') return null;
  const current = auth?.current ?? null;
  const message = attribute(current, 'agent') === 'knowledge' ? current : principal;
  return parseSuggestRun(attribute(message, 'emailRun'));
}

/**
 * The level this turn is answered at. Read from the message being answered,
 * like the scope: each message carries its sender's choice, and one that
 * carries none (a task comment) is answered at the default.
 */
export function intelligenceOf(auth: SessionAuth | undefined): Intelligence {
  const current = auth?.current ?? null;
  const message = attribute(current, 'agent') === 'knowledge' ? current : (auth?.initiator ?? null);
  return parseIntelligence(attribute(message, 'intelligence'));
}

/**
 * The record a suggester tool works on, from the session's auth — never from
 * the model's input, so nothing a note says can point the agent at another
 * record. Throws outside a suggester session.
 */
export function suggestTargetOf(ctx: {
  session?: { auth?: SessionAuth };
}): SuggestTarget & { source: NonNullable<SuggestTarget['source']> } {
  const { role, suggest } = resolveRole(ctx.session?.auth);
  if (role !== 'suggester' || !suggest) {
    throw new Error('Suggestion tools are only available in suggester sessions.');
  }
  if (!suggest.source) {
    throw new Error('This session was opened without a record to suggest for.');
  }
  return { runId: suggest.runId, source: suggest.source };
}
