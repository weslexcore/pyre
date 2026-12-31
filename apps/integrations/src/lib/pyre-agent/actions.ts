// Board and inventory changes Pyre Agent proposes, from the agent's tool call
// to the row the chat shows with Apply and Dismiss (public.pyre_agent_actions).
//
// Proposing checks the change against the live boards (or the live inventory)
// and the asker's own access, turns the agent's names into ids (a board by
// slug, a column by key or label, a person by name or email), and stores the
// exact request the dashboard's own API takes — so a proposal the person
// could never apply is refused while the agent can still fix it, and what
// they see on the card is what will happen. Nothing here writes to a board or
// the inventory: applying replays the stored request through the routes as
// the person (/api/admin/agent-actions), so their grants, the routes' rules,
// the trails, and the notifications all work exactly as if they had clicked
// it through themselves. Server-only.

import { todayEastern } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  hasInventoryManage,
  hasScheduleManage,
  type PageAccess,
} from '@/components/admin/adminTools';
import { canManageBoards, canViewBoard } from '@/lib/boards/access';
import { columnKeyOf } from '@/lib/boards/columns';
import { listAssignable } from '@/lib/boards/people';
import {
  describeRepeat,
  isRepeatUnit,
  REPEAT_EVERY_MAX,
  type RepeatRule,
  repeatRuleOf,
} from '@/lib/boards/recurrence';
import {
  describeChannels,
  formatReminderAt,
  hasPendingReminder,
  parseReminder,
  type ReminderSpec,
} from '@/lib/boards/reminder';
import { reminderAccessProblem } from '@/lib/boards/reminders';
import { canReachGoal, loadBoardBySlug, loadCard, loadColumns } from '@/lib/boards/store';
import { BOARD_LIMITS } from '@/lib/boards/types';
import { parseBoardCreate, parseCardCreate, parseCardPatch } from '@/lib/boards/validate';
import type {
  BoardCardRow,
  BoardColumnRow,
  BoardRow,
  GoalKpiRow,
  PyreAgentActionRow,
} from '@/lib/db';
import { isUuid } from '@/lib/http/json';
import { FIELD_LABELS, formatFieldValue } from '@/lib/inventory/changes';
import {
  INVENTORY_ORDERS_API,
  INVENTORY_RECEIPTS_API,
  orderHref,
  orderLabel,
} from '@/lib/inventory/orders';
import { formatQuantity, normalizeFields } from '@/lib/inventory/rules';
import {
  INVENTORY_API,
  type InventoryFields,
  type InventoryRow,
  inventoryItemHref,
} from '@/lib/inventory/types';
import { OPENING_HOURS_API } from '@/lib/schedule/core-hours';
import { type PeopleNames, personName } from '@/lib/sops/names';
import { getPeopleNames } from '@/lib/sops/people';
import { cardHref } from '@/lib/suggestions/types';
import { checkSectionChange, replaySectionChange, SECTION_STEPS } from './board-sections';
import {
  ARRANGED_PAGES,
  type ArrangedPage,
  checkEmailSectionChange,
  JOURNEYS,
  NEWSLETTERS,
  replayEmailSectionChange,
  sectionSteps,
  TEMPLATES,
} from './email-sections';
import {
  checkTemplateChange,
  checkTemplateCreate,
  TEMPLATE_CHANGE_STEPS,
  TEMPLATE_CREATE_STEPS,
  templateCardHref,
} from './email-templates';
import {
  checkMemoryCreate,
  checkMemoryDelete,
  checkMemoryUpdate,
  MEMORY_STEPS,
  memoryHref,
} from './memories';
import {
  checkOpeningHoursChange,
  checkShiftCreate,
  replayAll,
  SHIFT_SYNC_API,
  SHIFTS_API,
} from './opening-hours';
import { proposeOrderCreate, proposeOrderReceive, proposeOrderUpdate } from './orders';
import { checkScheduleReview, replayScheduleReview, SCHEDULE_REVIEW_API } from './schedule';
import {
  AVAILABILITY_STEPS,
  CREW_STEPS,
  checkAvailabilityChange,
  checkCrewChange,
  checkRequestDecisions,
  REQUEST_STEPS,
} from './schedule-edits';
import {
  checkSubscriberAction,
  SUBSCRIBER_STEPS,
  type SubscriberKind,
  segmentHref,
} from './subscribers';
import type { ActionKind, ActionRequest, ActionView, ApplyStep } from './types';
import { boardHref } from './workspace';

export type ProposeResult = { ok: true; action: ActionView } | { ok: false; error: string };

interface Proposal {
  kind: ActionKind;
  summary: string;
  details: string[];
  steps: ApplyStep[];
  /** What the change lands on, when it already exists: the card's link after applying. */
  target?: { label: string; href: string };
}

type Checked = { ok: true; proposal: Proposal } | { ok: false; error: string };

const MAX_RATIONALE = 2000;
const MAX_INITIAL_CARDS = 15;
const DEFAULT_COLUMNS = [
  { label: 'To do', kind: 'open' },
  { label: 'Doing', kind: 'open' },
  { label: 'Done', kind: 'done' },
  { label: 'Dropped', kind: 'dropped' },
] as const;

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

function clip(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;
}

/** A column by key or label (either case), live and on this board. */
function findColumn(columns: BoardColumnRow[], name: string): BoardColumnRow | null {
  const wanted = name.trim().toLowerCase();
  return (
    columns.find((c) => !c.archived && c.key === wanted) ??
    columns.find((c) => !c.archived && c.label.toLowerCase() === wanted) ??
    null
  );
}

function columnNames(columns: BoardColumnRow[]): string {
  return columns
    .filter((c) => !c.archived)
    .map((c) => `${c.label} (${c.key})`)
    .join(', ');
}

/**
 * People named by email, full name, or a first name only one person on the
 * roster has. Returns the emails, or the names it could not place.
 */
async function resolvePeople(
  names: unknown
): Promise<{ ok: true; emails: string[]; labels: string[] } | { ok: false; error: string }> {
  if (!Array.isArray(names)) return fail('assignees must be a list of names or emails');
  const roster = await listAssignable();
  const emails: string[] = [];
  const labels: string[] = [];
  for (const raw of names) {
    const name = str(raw).toLowerCase();
    if (!name) continue;
    const exact =
      roster.find((p) => p.email.toLowerCase() === name) ??
      roster.find((p) => p.name.toLowerCase() === name);
    const byFirst = roster.filter((p) => p.name.toLowerCase().split(/\s+/)[0] === name);
    const person = exact ?? (byFirst.length === 1 ? byFirst[0] : null);
    if (!person) {
      return fail(
        byFirst.length > 1
          ? `"${raw}" could be ${byFirst.map((p) => p.name).join(' or ')}; use the full name`
          : `Nobody on the roster is called "${raw}"`
      );
    }
    if (!emails.includes(person.email)) {
      emails.push(person.email);
      labels.push(person.name);
    }
  }
  if (emails.length > BOARD_LIMITS.assignees) {
    return fail(`A card can be on ${BOARD_LIMITS.assignees} people at most`);
  }
  return { ok: true, emails, labels };
}

/** YYYY-MM-DD, null to clear, or undefined when absent. */
function dateInput(
  value: unknown,
  field: string
): { ok: true; value: string | null | undefined } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null || value === '') return { ok: true, value: null };
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return { ok: true, value };
  return fail(`${field} must be a YYYY-MM-DD date, or null to clear it`);
}

/**
 * A reminder from the agent: { in: { amount, unit } } or { at, …time on the
 * bathhouse's clock }, optional channels and people (by name, default the
 * person asking), null to clear it, or undefined when absent. Returns the
 * body the card route takes and the line the person sees. `in` stays relative
 * in the stored request, so "in an hour" counts from when it is applied.
 */
export async function reminderInput(
  value: unknown,
  { now = new Date(), boardSlug }: { now?: Date; boardSlug: string }
): Promise<
  | { ok: true; value: { body: Record<string, unknown> | null; line: string } | undefined }
  | { ok: false; error: string }
> {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null) return { ok: true, value: { body: null, line: 'Clear the reminder' } };
  if (typeof value !== 'object' || Array.isArray(value)) {
    return fail('reminder must be { in } or { at }, with optional channels and to, or null');
  }
  const input = value as Record<string, unknown>;
  const body: Record<string, unknown> = {};
  if (input.in !== undefined) body.in = input.in;
  if (input.at !== undefined) body.at = input.at;
  if (input.channels !== undefined) body.channels = input.channels;
  let labels: string[] = [];
  if (input.to !== undefined) {
    if (!Array.isArray(input.to)) return fail('reminder.to must be a list of names');
    // "me" is the default: whoever applies it (the person asking).
    const isMe = (name: unknown) => ['me', 'myself'].includes(str(name).toLowerCase());
    const others = input.to.filter((name) => !isMe(name));
    if (others.length > 0 && others.length < input.to.length) {
      return fail(
        'reminder.to: to remind the person asking along with others, name them by their own name too, or leave to out to remind only them'
      );
    }
    const people = await resolvePeople(others);
    if (!people.ok) return people;
    const problem = await reminderAccessProblem(people.emails, boardSlug);
    if (problem) return fail(problem.error);
    if (people.emails.length > 0) body.emails = people.emails;
    labels = people.labels;
  }
  const parsed = parseReminder(body, now);
  if (!parsed.ok) return fail(parsed.error);
  const spec = parsed.value as ReminderSpec;
  const offset = body.in as { amount: number; unit: string } | undefined;
  const when = offset
    ? `in ${offset.amount} ${offset.unit}${Number(offset.amount) === 1 ? '' : 's'} (from when it is applied; about ${formatReminderAt(spec.remind_at)})`
    : formatReminderAt(spec.remind_at);
  const line = `Reminder ${when}, by ${describeChannels(spec.remind_channels)}${labels.length > 0 ? `, to ${labels.join(', ')}` : ', to you'}`;
  return { ok: true, value: { body, line } };
}

/**
 * What a change to a card's reminder does to one still waiting. A card holds
 * one, so a new one takes its place, and whoever is applying it should see
 * whose that was. Null when there is none.
 */
export function replacedReminder(
  card: Pick<BoardCardRow, 'remind_at' | 'reminded_at' | 'remind_emails'>,
  people: PeopleNames
): string | null {
  if (!hasPendingReminder(card)) return null;
  const who = card.remind_emails.map((email) => personName(email, people)).join(', ');
  return `was ${formatReminderAt(card.remind_at)}, to ${who || 'nobody'}`;
}

/**
 * A repeat rule from the agent: { every, unit }, null to stop repeating, or
 * undefined when absent. The board API takes the same shape as `repeat`.
 */
export function repeatInput(
  value: unknown,
  field: string
): { ok: true; value: RepeatRule | null | undefined } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null) return { ok: true, value: null };
  const rule = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const every = typeof rule.every === 'number' ? rule.every : Number(rule.every ?? 1);
  if (
    !Number.isInteger(every) ||
    every < 1 ||
    every > REPEAT_EVERY_MAX ||
    !isRepeatUnit(rule.unit)
  ) {
    return fail(
      `${field} must be { every: 1–${REPEAT_EVERY_MAX}, unit: day, week, month, or year }, or null`
    );
  }
  return { ok: true, value: { every, unit: rule.unit } };
}

/**
 * A repeating card's next round is dated from its due date, so a new
 * repeating card with none starts due today rather than drifting from
 * whenever it happens to be finished.
 */
export function firstDueDate(
  due: string | null | undefined,
  repeat: RepeatRule | null | undefined
) {
  return due ?? (repeat ? todayEastern() : null);
}

async function liveBoard(
  db: SupabaseClient,
  access: PageAccess,
  slug: string
): Promise<
  { ok: true; board: BoardRow; columns: BoardColumnRow[] } | { ok: false; error: string }
> {
  if (!slug) return fail('board is required (a board slug from get_goals_and_boards)');
  const board = canViewBoard(access, slug) ? await loadBoardBySlug(db, slug) : null;
  if (!board || board.archived) return fail(`No active board "${slug}" this person can open`);
  return { ok: true, board, columns: await loadColumns(db, board.id) };
}

/** A new card on an existing board. */
async function proposeCardCreate(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  const found = await liveBoard(db, access, str(input.board));
  if (!found.ok) return found;
  const { board, columns } = found;

  let column: BoardColumnRow | null = null;
  if (str(input.column)) {
    column = findColumn(columns, str(input.column));
    if (!column)
      return fail(
        `No column "${str(input.column)}" on ${board.name}; it has ${columnNames(columns)}`
      );
    if (column.kind === 'dropped') return fail(`"${column.label}" is for dropped work`);
  }
  const due = dateInput(input.dueDate, 'dueDate');
  if (!due.ok) return due;
  const repeat = repeatInput(input.repeat, 'repeat');
  if (!repeat.ok) return repeat;
  const dueDate = firstDueDate(due.value, repeat.value);
  const people = input.assignees === undefined ? null : await resolvePeople(input.assignees);
  if (people && !people.ok) return people;
  const reminder = await reminderInput(input.reminder, { boardSlug: board.slug });
  if (!reminder.ok) return reminder;

  const body: Record<string, unknown> = {
    board: board.slug,
    title: str(input.title),
    notesMd: str(input.notes),
    ...(column ? { columnId: column.id } : {}),
    ...(dueDate ? { dueDate } : {}),
    ...(repeat.value ? { repeat: repeat.value } : {}),
    ...(people && people.emails.length > 0 ? { assigneeEmails: people.emails } : {}),
    ...(reminder.value?.body ? { reminder: reminder.value.body } : {}),
  };
  const parsed = parseCardCreate(body);
  if (!parsed.ok) return fail(parsed.error);

  const details = [
    column ? `In ${column.label}` : null,
    dueDate ? `${repeat.value ? 'First due' : 'Due'} ${dueDate}` : null,
    repeat.value
      ? `Repeats ${describeRepeat(repeat.value).toLowerCase()}: finishing it brings it back, due on the next date`
      : null,
    people && people.labels.length > 0
      ? `On ${people.labels.join(', ')}`
      : board.default_assignee_emails.length > 0
        ? "On the board's default people"
        : null,
    reminder.value?.body ? reminder.value.line : null,
    str(input.notes) ? clip(str(input.notes), 400) : null,
  ].filter((line): line is string => Boolean(line));

  return {
    ok: true,
    proposal: {
      kind: 'board_card.create',
      summary: clip(`New ${board.card_noun} on ${board.name}: ${parsed.value.title}`, 300),
      details,
      steps: [{ method: 'POST', path: '/api/admin/board-cards', body }],
    },
  };
}

/** A change to an existing card: move it, re-date it, re-assign it, rename it, re-note it. */
async function proposeCardUpdate(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!isUuid(input.cardId))
    return fail('cardId must be the id of a card from find_cards or read_board');
  const card = await loadCard(db, input.cardId);
  const { data } = card
    ? await db.from('boards').select('*').eq('id', card.board_id).maybeSingle()
    : { data: null };
  const board = data as BoardRow | null;
  if (!card || !board || !canViewBoard(access, board.slug)) {
    return fail('No card with that id on a board this person can open');
  }
  const columns = await loadColumns(db, board.id);
  const body: Record<string, unknown> = { id: card.id };
  const details: string[] = [];

  if (str(input.title) && str(input.title) !== card.title) {
    body.title = str(input.title);
    details.push(`Rename to "${body.title}"`);
  }
  if (str(input.column)) {
    const column = findColumn(columns, str(input.column));
    if (!column)
      return fail(
        `No column "${str(input.column)}" on ${board.name}; it has ${columnNames(columns)}`
      );
    if (column.id !== card.column_id) {
      const from = columns.find((c) => c.id === card.column_id)?.label ?? 'its column';
      body.columnId = column.id;
      details.push(`Move from ${from} to ${column.label}`);
    }
  }
  const due = dateInput(input.dueDate, 'dueDate');
  if (!due.ok) return due;
  if (due.value !== undefined && due.value !== card.due_date) {
    body.dueDate = due.value;
    details.push(
      due.value === null
        ? `Clear the due date (was ${card.due_date})`
        : `Due ${due.value}${card.due_date ? ` (was ${card.due_date})` : ''}`
    );
  }
  const repeat = repeatInput(input.repeat, 'repeat');
  if (!repeat.ok) return repeat;
  if (repeat.value !== undefined) {
    const current = repeatRuleOf(card);
    const same =
      repeat.value === null
        ? current === null
        : current?.every === repeat.value.every && current?.unit === repeat.value.unit;
    if (!same) {
      body.repeat = repeat.value;
      details.push(
        repeat.value === null
          ? `Stop repeating (was ${describeRepeat(current as RepeatRule).toLowerCase()})`
          : `Repeat ${describeRepeat(repeat.value).toLowerCase()}${current ? ` (was ${describeRepeat(current).toLowerCase()})` : ''}`
      );
      // Anchor a newly repeating card that has no date, as a new one is.
      if (repeat.value && !card.due_date && body.dueDate === undefined) {
        body.dueDate = todayEastern();
        details.push(`First due ${body.dueDate}`);
      }
    }
  }
  if (input.assignees !== undefined) {
    const people = await resolvePeople(input.assignees);
    if (!people.ok) return people;
    body.assigneeEmails = people.emails;
    details.push(
      people.labels.length > 0 ? `Put it on ${people.labels.join(', ')}` : 'Unassign everyone'
    );
  }
  if (input.reminder !== undefined) {
    const reminder = await reminderInput(input.reminder, { boardSlug: board.slug });
    if (!reminder.ok) return reminder;
    if (reminder.value && !(reminder.value.body === null && card.remind_at === null)) {
      body.reminder = reminder.value.body;
      const was = replacedReminder(card, await getPeopleNames(card.remind_emails));
      details.push(
        was
          ? `${reminder.value.line} (${reminder.value.body === null ? '' : 'replaces the one waiting: '}${was})`
          : reminder.value.line
      );
    }
  }
  if (input.waitingOn !== undefined) {
    const waiting = input.waitingOn === null ? null : str(input.waitingOn) || null;
    body.waitingOn = waiting;
    details.push(waiting ? `Waiting on: ${waiting}` : 'Clear what it is waiting on');
  }
  if (typeof input.notes === 'string' && input.notes.trim() !== card.notes_md) {
    body.notesMd = input.notes.trim();
    details.push(`Replace the notes: ${clip(input.notes.trim(), 300)}`);
  }
  if (Object.keys(body).length === 1) return fail('That would not change anything on the card');

  const parsed = parseCardPatch(body);
  if (!parsed.ok) return fail(parsed.error);

  return {
    ok: true,
    proposal: {
      kind: 'board_card.update',
      summary: clip(`Update "${card.title}" on ${board.name}`, 300),
      details,
      steps: [{ method: 'PATCH', path: '/api/admin/board-cards', body }],
      target: { label: card.title, href: cardHref(board.slug, card.id) },
    },
  };
}

async function proposeCardComment(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!isUuid(input.cardId))
    return fail('cardId must be the id of a card from find_cards or read_board');
  const card = await loadCard(db, input.cardId);
  const { data } = card
    ? await db.from('boards').select('slug, name').eq('id', card.board_id).maybeSingle()
    : { data: null };
  const board = data as Pick<BoardRow, 'slug' | 'name'> | null;
  if (!card || !board || !canViewBoard(access, board.slug)) {
    return fail('No card with that id on a board this person can open');
  }
  const note = str(input.note);
  if (!note || note.length > BOARD_LIMITS.comment) {
    return fail(`note must be 1–${BOARD_LIMITS.comment} characters`);
  }
  return {
    ok: true,
    proposal: {
      kind: 'board_card.comment',
      summary: clip(`Comment on "${card.title}"`, 300),
      details: [clip(note, 600)],
      steps: [{ method: 'POST', path: '/api/admin/board-events', body: { cardId: card.id, note } }],
      target: { label: card.title, href: cardHref(board.slug, card.id) },
    },
  };
}

/** "Q4 Marketing!" → "q4-marketing", made unique among the boards. */
async function freeSlug(db: SupabaseClient, name: string): Promise<string> {
  let base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 34)
    .replace(/-+$/, '');
  if (!/^[a-z]/.test(base)) base = `board-${base}`.replace(/-+$/, '');
  if (base.length < 2) base = 'board';
  const { data } = await db.from('boards').select('slug').like('slug', `${base}%`);
  const taken = new Set(((data ?? []) as { slug: string }[]).map((b) => b.slug));
  let slug = base;
  for (
    let n = 2;
    taken.has(slug) || ['tasks', 'all-goals', 'calendar', 'new'].includes(slug);
    n += 1
  ) {
    slug = `${base}-${n}`;
  }
  return slug;
}

/** A new board — its columns, the goal it serves, and its first cards. */
async function proposeBoardCreate(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!canManageBoards(access)) {
    return fail(
      'This person can work in boards they were given but cannot create boards; suggest it to someone who holds the Boards tool'
    );
  }
  const name = str(input.name);
  const slug = str(input.slug) || (name ? await freeSlug(db, name) : '');

  const rawColumns =
    Array.isArray(input.columns) && input.columns.length > 0 ? input.columns : DEFAULT_COLUMNS;
  const taken: string[] = [];
  const columns = rawColumns.map((raw, index) => {
    const column = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const label = str(column.label);
    const key = columnKeyOf(label || `column ${index + 1}`, taken);
    taken.push(key);
    return { key, label, kind: str(column.kind) || 'open', sortOrder: (index + 1) * 10 };
  });
  if (!columns.some((c) => c.kind === 'open'))
    return fail('A board needs at least one open column');
  if (!columns.some((c) => c.kind === 'done')) return fail('A board needs a done column');

  const body: Record<string, unknown> = {
    slug,
    name,
    description: str(input.description),
    cardNoun: str(input.cardNoun) || 'task',
    columns,
  };

  // The goal it serves: an existing one by id, a new one, or none.
  let goalLine: string | null = null;
  if (input.goalId !== undefined && input.goalId !== null && input.goalId !== '') {
    if (!isUuid(input.goalId)) return fail('goalId must be a goal id from get_goals_and_boards');
    const { data } = await db
      .from('goals')
      .select('id, title')
      .eq('id', input.goalId)
      .maybeSingle();
    const goal = data as { id: string; title: string } | null;
    if (!goal) return fail('No goal with that id');
    const { data: serving } = await db
      .from('boards')
      .select('name')
      .eq('goal_id', goal.id)
      .eq('archived', false);
    if ((serving ?? []).length > 0) {
      return fail(
        `"${goal.title}" already has a board (${(serving as { name: string }[])[0].name}); propose cards there instead`
      );
    }
    body.goalId = goal.id;
    goalLine = `Serves the goal "${goal.title}"`;
  } else if (input.goal && typeof input.goal === 'object') {
    const goal = input.goal as Record<string, unknown>;
    const target = dateInput(goal.targetDate, 'goal.targetDate');
    if (!target.ok) return target;
    body.goal = {
      title: str(goal.title),
      descriptionMd: str(goal.description),
      status: str(goal.status) || 'active',
      ...(target.value ? { targetDate: target.value } : {}),
    };
    goalLine = `New goal: "${str(goal.title)}"${target.value ? `, by ${target.value}` : ''}`;
  }

  const parsed = parseBoardCreate(body);
  if (!parsed.ok) return fail(parsed.error);
  if (await loadBoardBySlug(db, parsed.value.slug)) {
    return fail(`A board already uses the slug "${parsed.value.slug}"`);
  }

  // Its first cards, made in the new board's columns once it exists.
  const rawCards = Array.isArray(input.cards) ? input.cards : [];
  if (rawCards.length > MAX_INITIAL_CARDS)
    return fail(`At most ${MAX_INITIAL_CARDS} starting cards`);
  const cardSteps: ApplyStep[] = [];
  const cardLines: string[] = [];
  for (const [index, raw] of rawCards.entries()) {
    const card = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const due = dateInput(card.dueDate, `cards[${index}].dueDate`);
    if (!due.ok) return due;
    const repeat = repeatInput(card.repeat, `cards[${index}].repeat`);
    if (!repeat.ok) return repeat;
    const dueDate = firstDueDate(due.value, repeat.value);
    const people = card.assignees === undefined ? null : await resolvePeople(card.assignees);
    if (people && !people.ok) return people;
    let key: string | null = null;
    if (str(card.column)) {
      const wanted = str(card.column).toLowerCase();
      const column = columns.find((c) => c.key === wanted || c.label.toLowerCase() === wanted);
      if (!column) return fail(`cards[${index}]: no column "${str(card.column)}" on the new board`);
      key = column.key;
    }
    const cardBody: Record<string, unknown> = {
      board: parsed.value.slug,
      title: str(card.title),
      notesMd: str(card.notes),
      ...(dueDate ? { dueDate } : {}),
      ...(repeat.value ? { repeat: repeat.value } : {}),
      ...(people && people.emails.length > 0 ? { assigneeEmails: people.emails } : {}),
    };
    const checked = parseCardCreate(cardBody);
    if (!checked.ok) return fail(`cards[${index}]: ${checked.error}`);
    cardSteps.push({
      method: 'POST',
      path: '/api/admin/board-cards',
      body: cardBody,
      ...(key ? { resolveColumn: { board: parsed.value.slug, key } } : {}),
    });
    cardLines.push(
      `Card: ${checked.value.title}${dueDate ? ` (${repeat.value ? 'first due' : 'due'} ${dueDate})` : ''}${repeat.value ? `, repeats ${describeRepeat(repeat.value).toLowerCase()}` : ''}${people && people.labels.length > 0 ? ` — ${people.labels.join(', ')}` : ''}`
    );
  }

  return {
    ok: true,
    proposal: {
      kind: 'board.create',
      summary: clip(`New board: ${parsed.value.name}`, 300),
      details: [
        `Columns: ${columns.map((c) => c.label).join(', ')}`,
        ...(goalLine ? [goalLine] : []),
        ...(parsed.value.description ? [clip(parsed.value.description, 300)] : []),
        ...cardLines,
      ],
      steps: [{ method: 'POST', path: '/api/admin/boards', body }, ...cardSteps],
    },
  };
}

/** A new reading on a KPI. */
async function proposeKpiMeasure(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!isUuid(input.kpiId)) return fail('kpiId must be a KPI id from get_goals_and_boards');
  const { data } = await db.from('goal_kpis').select('*').eq('id', input.kpiId).maybeSingle();
  const kpi = data as GoalKpiRow | null;
  if (!kpi || !(canManageBoards(access) || (await canReachGoal(db, access, kpi.goal_id)))) {
    return fail('No KPI with that id on a goal this person can work');
  }
  const value = typeof input.value === 'number' ? input.value : Number(input.value);
  if (!Number.isFinite(value)) return fail('value must be a number');
  const { data: goal } = await db.from('goals').select('title').eq('id', kpi.goal_id).maybeSingle();
  const unit = kpi.unit ? ` ${kpi.unit}` : '';
  const { data: boardRow } = await db
    .from('boards')
    .select('slug')
    .eq('goal_id', kpi.goal_id)
    .eq('archived', false)
    .limit(1)
    .maybeSingle();
  const slug = (boardRow as { slug: string } | null)?.slug;
  return {
    ok: true,
    proposal: {
      kind: 'goal_kpi.measure',
      summary: clip(`Set ${kpi.name} to ${value}${unit}`, 300),
      details: [
        `Goal: ${(goal as { title: string } | null)?.title ?? 'unknown'}`,
        `Was ${kpi.current_value ?? 'not measured'}${kpi.current_value !== null ? unit : ''}; target ${kpi.target_value}${unit}`,
        `Measured as of ${todayEastern()}`,
      ],
      steps: [
        {
          method: 'PATCH',
          path: '/api/admin/goal-kpis',
          body: { id: kpi.id, currentValue: value },
        },
      ],
      ...(slug ? { target: { label: kpi.name, href: boardHref(slug) } } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

const NEEDS_INVENTORY_MANAGE =
  'This person can count items but not change anything else about them (that takes the inventory:manage permission); propose only inStock, or suggest they ask someone who manages inventory';

/**
 * The agent's camelCase field names, as the inventory API's columns. Only
 * the keys given come through, so a PATCH changes nothing it was not asked to.
 */
function inventoryColumns(input: Record<string, unknown>): Record<string, unknown> {
  const map: Record<string, keyof InventoryFields> = {
    name: 'name',
    category: 'category',
    location: 'location',
    inStock: 'in_stock',
    reorderAt: 'reorder_at',
    countEveryDays: 'count_every_days',
    countInstructions: 'count_instructions',
    unitCostCents: 'unit_cost_cents',
    vendor: 'vendor',
    howToOrder: 'how_to_order',
    active: 'active',
  };
  const out: Record<string, unknown> = {};
  for (const [key, column] of Object.entries(map)) {
    if (input[key] !== undefined) out[column] = input[key];
  }
  return out;
}

async function loadInventoryItem(db: SupabaseClient, id: string): Promise<InventoryRow | null> {
  const { data } = await db.from('inventory').select('*').eq('id', id).maybeSingle();
  const row = data as InventoryRow | null;
  return row
    ? {
        ...row,
        in_stock: Number(row.in_stock),
        reorder_at: row.reorder_at == null ? null : Number(row.reorder_at),
      }
    : null;
}

/** "In stock: 12 → 3" for one changed field, as the change log words it. */
function fieldLine(key: keyof InventoryFields, from: unknown, to: unknown): string {
  const before = formatFieldValue(key, from) ?? 'none';
  const after = formatFieldValue(key, to) ?? 'none';
  return `${FIELD_LABELS[key]}: ${before} → ${after}`;
}

/**
 * A change to an existing item: a count (anyone with the page), or any other
 * field (inventory:manage). Only the fields given change; ones already at the
 * given value are dropped, and a proposal that changes nothing is refused.
 */
async function proposeInventoryUpdate(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!isUuid(input.itemId)) return fail('itemId must be an item id from get_inventory');
  const item = await loadInventoryItem(db, input.itemId);
  if (!item) return fail('No inventory item with that id');

  const normalized = normalizeFields(inventoryColumns(input), { partial: true });
  if (!normalized.ok) return fail(normalized.error);
  const body: Record<string, unknown> = {};
  const details: string[] = [];
  for (const [key, value] of Object.entries(normalized.value) as [
    keyof InventoryFields,
    unknown,
  ][]) {
    const current = item[key] ?? null;
    if (JSON.stringify(current) === JSON.stringify(value ?? null)) continue;
    body[key] = value;
    details.push(fieldLine(key, current, value));
  }
  if (Object.keys(body).length === 0) return fail('That would not change anything on the item');
  if (!hasInventoryManage(access) && Object.keys(body).some((key) => key !== 'in_stock')) {
    return fail(NEEDS_INVENTORY_MANAGE);
  }

  const count = typeof body.in_stock === 'number' ? body.in_stock : null;
  const summary =
    count !== null && Object.keys(body).length === 1
      ? `Count ${item.name}: ${formatQuantity(count)} in stock (was ${formatQuantity(item.in_stock)})`
      : `Update ${item.name} in the inventory`;
  if (count !== null) {
    details.push('Recorded as your count of the item, as if you had typed it on the list');
  }
  return {
    ok: true,
    proposal: {
      kind: 'inventory.update',
      summary: clip(summary, 300),
      details,
      steps: [{ method: 'PATCH', path: INVENTORY_API, query: { id: item.id }, body }],
      target: { label: item.name, href: inventoryItemHref(item.id) },
    },
  };
}

/** A new item on the list (inventory:manage). */
async function proposeInventoryCreate(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!hasInventoryManage(access)) {
    return fail(
      'This person can count items but not add them (that takes the inventory:manage permission); suggest they ask someone who manages inventory'
    );
  }
  const normalized = normalizeFields(inventoryColumns(input));
  if (!normalized.ok) return fail(normalized.error);
  const fields = normalized.value as InventoryFields;
  const { data: taken } = await db
    .from('inventory')
    .select('id, name')
    .ilike('name', fields.name)
    .maybeSingle();
  if (taken) {
    const existing = taken as { id: string; name: string };
    return fail(
      `An item already has that name (${existing.name}, ${existing.id}); propose an update to it instead`
    );
  }
  const details = (Object.entries(fields) as [keyof InventoryFields, unknown][])
    .filter(([key, value]) => key !== 'name' && key !== 'active' && value != null && value !== 0)
    .map(([key, value]) => `${FIELD_LABELS[key]}: ${formatFieldValue(key, value) ?? 'none'}`);
  if (fields.in_stock) details.push('The starting number counts as your first count of it');
  return {
    ok: true,
    proposal: {
      kind: 'inventory.create',
      summary: clip(`New inventory item: ${fields.name}`, 300),
      details,
      steps: [{ method: 'POST', path: INVENTORY_API, body: inventoryColumns(input) }],
    },
  };
}

const PROPOSERS: Record<
  ActionKind,
  (
    db: SupabaseClient,
    access: PageAccess,
    input: Record<string, unknown>,
    /** The asker: the schedule changes are checked against their own staff row. */
    email: string
  ) => Promise<Checked>
> = {
  'board.create': proposeBoardCreate,
  'board_card.create': proposeCardCreate,
  'board_card.update': proposeCardUpdate,
  'board_card.comment': proposeCardComment,
  'goal_kpi.measure': proposeKpiMeasure,
  'board_section.change': proposeSectionChange,
  'inventory.update': proposeInventoryUpdate,
  'inventory.create': proposeInventoryCreate,
  'inventory_order.create': proposeOrderCreate,
  'inventory_order.update': proposeOrderUpdate,
  'inventory_order.receive': proposeOrderReceive,
  'schedule.review': proposeScheduleReview,
  'opening_hours.change': proposeOpeningHoursChange,
  'schedule_shift.create': proposeShiftCreate,
  'schedule_crew.change': proposeCrewChange,
  'schedule_request.decide': proposeRequestDecisions,
  'schedule_availability.change': proposeAvailabilityChange,
  'memory.create': proposeMemoryCreate,
  'memory.update': proposeMemoryUpdate,
  'memory.delete': proposeMemoryDelete,
  'newsletter_section.change': arranging('newsletter_section.change', NEWSLETTERS),
  'journey_section.change': arranging('journey_section.change', JOURNEYS),
  'email_template_section.change': arranging('email_template_section.change', TEMPLATES),
  'email_template.create': async (db, access, input) => {
    const checked = await checkTemplateCreate(db, access, input);
    return checked.ok
      ? { ok: true, proposal: { kind: 'email_template.create', ...checked.proposal } }
      : checked;
  },
  'email_template.change': async (db, access, input) => {
    const checked = await checkTemplateChange(db, access, input);
    return checked.ok
      ? { ok: true, proposal: { kind: 'email_template.change', ...checked.proposal } }
      : checked;
  },
  'subscriber.add': onSubscribers('subscriber.add'),
  'subscriber.change': onSubscribers('subscriber.change'),
  'subscriber.unsubscribe': onSubscribers('subscriber.unsubscribe'),
  'segment.create': onSubscribers('segment.create'),
  'segment.change': onSubscribers('segment.change'),
  'segment.remove': onSubscribers('segment.remove'),
};

/** Changes to the mailing list and its segments (./subscribers). */
function onSubscribers(kind: SubscriberKind): (typeof PROPOSERS)[ActionKind] {
  return async (db, access, input) => {
    const checked = await checkSubscriberAction(db, access, kind, input);
    return checked.ok ? { ok: true, proposal: { kind, ...checked.proposal } } : checked;
  };
}

/** Something new to remember about the asker (./memories); theirs alone, so no page beyond Pyre Agent. */
async function proposeMemoryCreate(
  db: SupabaseClient,
  _access: PageAccess,
  input: Record<string, unknown>,
  email: string
): Promise<Checked> {
  const checked = await checkMemoryCreate(db, email, input);
  if (!checked.ok) return checked;
  return { ok: true, proposal: { kind: 'memory.create', ...checked.proposal } };
}

/** One of the asker's memories, rewritten (./memories). */
async function proposeMemoryUpdate(
  db: SupabaseClient,
  _access: PageAccess,
  input: Record<string, unknown>,
  email: string
): Promise<Checked> {
  const checked = await checkMemoryUpdate(db, email, input);
  if (!checked.ok) return checked;
  return { ok: true, proposal: { kind: 'memory.update', ...checked.proposal } };
}

/** One of the asker's memories, forgotten (./memories). */
async function proposeMemoryDelete(
  db: SupabaseClient,
  _access: PageAccess,
  input: Record<string, unknown>,
  email: string
): Promise<Checked> {
  const checked = await checkMemoryDelete(db, email, input);
  if (!checked.ok) return checked;
  return { ok: true, proposal: { kind: 'memory.delete', ...checked.proposal } };
}

/** New sections on the boards index, renamed ones, boards moved between them (./board-sections). */
async function proposeSectionChange(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  const checked = await checkSectionChange(db, access, input);
  if (!checked.ok) return checked;
  return { ok: true, proposal: { kind: 'board_section.change', ...checked.proposal } };
}

/** The sections on the newsletters, journeys or templates page, and what sits where (./email-sections). */
function arranging(kind: ActionKind, page: ArrangedPage) {
  return async (
    db: SupabaseClient,
    access: PageAccess,
    input: Record<string, unknown>
  ): Promise<Checked> => {
    const checked = await checkEmailSectionChange(db, page, access, input);
    return checked.ok ? { ok: true, proposal: { kind, ...checked.proposal } } : checked;
  };
}

/** Change who is on live shifts, their hours and duties (lib/pyre-agent/schedule-edits). */
async function proposeCrewChange(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>,
  email: string
): Promise<Checked> {
  const checked = await checkCrewChange(db, access, email, input);
  if (!checked.ok) return checked;
  return { ok: true, proposal: { kind: 'schedule_crew.change', ...checked.proposal } };
}

/** Approve, deny, claim, cancel or withdraw requests on the schedule (lib/pyre-agent/schedule-edits). */
async function proposeRequestDecisions(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>,
  email: string
): Promise<Checked> {
  const checked = await checkRequestDecisions(db, access, email, input);
  if (!checked.ok) return checked;
  return { ok: true, proposal: { kind: 'schedule_request.decide', ...checked.proposal } };
}

/** Enter time off and shift preferences (lib/pyre-agent/schedule-edits). */
async function proposeAvailabilityChange(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>,
  email: string
): Promise<Checked> {
  const checked = await checkAvailabilityChange(db, access, email, input);
  if (!checked.ok) return checked;
  return { ok: true, proposal: { kind: 'schedule_availability.change', ...checked.proposal } };
}

/** Change the core hours or one-off days the shifts are planned from (lib/pyre-agent/opening-hours). */
async function proposeOpeningHoursChange(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!hasScheduleManage(access)) {
    return fail('This person cannot manage the schedule, so they cannot change the opening hours');
  }
  const checked = await checkOpeningHoursChange(db, input);
  if (!checked.ok) return checked;
  return { ok: true, proposal: { kind: 'opening_hours.change', ...checked.proposal } };
}

/** Add shifts to the board by hand (lib/pyre-agent/opening-hours). */
async function proposeShiftCreate(
  _db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!hasScheduleManage(access)) {
    return fail('This person cannot manage the schedule, so they cannot add shifts');
  }
  const checked = checkShiftCreate(input);
  if (!checked.ok) return checked;
  return { ok: true, proposal: { kind: 'schedule_shift.create', ...checked.proposal } };
}

/** Confirm or drop parts of a week's open schedule draft (lib/pyre-agent/schedule). */
async function proposeScheduleReview(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!hasScheduleManage(access)) {
    return fail('This person cannot manage the schedule, so they cannot confirm a draft');
  }
  const checked = await checkScheduleReview(db, input);
  if (!checked.ok) return checked;
  return { ok: true, proposal: { kind: 'schedule.review', ...checked.proposal } };
}

export function actionView(row: PyreAgentActionRow): ActionView {
  return {
    id: row.id,
    kind: row.kind,
    summary: row.summary,
    details: Array.isArray(row.details) ? row.details.filter((d) => typeof d === 'string') : [],
    rationale: row.rationale,
    status: row.status,
    resultLabel: row.result_label,
    resultHref: row.result_href,
    error: row.error,
    autoApplied: row.auto_applied === true,
    createdAt: row.created_at,
  };
}

/**
 * A change checked as `email` would make it, without storing anything: what
 * it would do (summary, details) and the calls applying it replays. For a
 * change made from an artifact's page, by the person looking at it.
 */
export async function checkAction(
  db: SupabaseClient,
  access: PageAccess,
  email: string,
  kind: ActionKind,
  input: Record<string, unknown>
): Promise<
  | {
      ok: true;
      summary: string;
      details: string[];
      request: ActionRequest & { target?: { label: string; href: string } };
    }
  | { ok: false; error: string }
> {
  const checked = await PROPOSERS[kind](db, access, input, email);
  if (!checked.ok) return checked;
  const { proposal } = checked;
  return {
    ok: true,
    summary: proposal.summary,
    details: proposal.details,
    request: { steps: proposal.steps, ...(proposal.target ? { target: proposal.target } : {}) },
  };
}

/** Check a proposal and store it pending; the chat shows it with Apply and Dismiss. */
export async function proposeAction(
  db: SupabaseClient,
  access: PageAccess,
  context: {
    email: string;
    sessionId: string;
    turnId: string | null;
    /** The person's own AI app that proposed it (lib/connected-apps), not Pyre Agent. */
    connectedAppId?: string;
  },
  kind: ActionKind,
  input: Record<string, unknown>
): Promise<ProposeResult> {
  const checked = await PROPOSERS[kind](db, access, input, context.email);
  if (!checked.ok) return checked;
  const { proposal } = checked;
  const request: ActionRequest & { target?: Proposal['target'] } = {
    steps: proposal.steps,
    ...(proposal.target ? { target: proposal.target } : {}),
  };
  const { data, error } = await db
    .from('pyre_agent_actions')
    .insert({
      session_id: context.sessionId,
      turn_id: context.turnId,
      asked_by: context.email,
      kind,
      summary: proposal.summary,
      details: proposal.details,
      rationale: str(input.rationale).slice(0, MAX_RATIONALE),
      request,
      ...(context.connectedAppId ? { connected_app_id: context.connectedAppId } : {}),
    })
    .select('*')
    .single();
  if (error) return fail(`Could not save the proposal: ${error.message}`);
  return { ok: true, action: actionView(data as PyreAgentActionRow) };
}

/** What one replayed call answered. */
export interface StepResponse {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Every call a stored proposal may hold. Each needs a handler in the apply
 * route's ROUTES (pages/api/admin/agent-actions.ts); a test keeps them in step.
 */
export const ALLOWED_STEPS: ReadonlySet<string> = new Set([
  'POST /api/admin/board-cards',
  'PATCH /api/admin/board-cards',
  'POST /api/admin/board-events',
  'POST /api/admin/boards',
  'PATCH /api/admin/goal-kpis',
  ...SECTION_STEPS,
  `POST ${INVENTORY_API}`,
  `PATCH ${INVENTORY_API}`,
  `POST ${INVENTORY_ORDERS_API}`,
  `PATCH ${INVENTORY_ORDERS_API}`,
  `POST ${INVENTORY_RECEIPTS_API}`,
  `POST ${SCHEDULE_REVIEW_API}`,
  `POST ${OPENING_HOURS_API}`,
  `POST ${SHIFTS_API}`,
  ...CREW_STEPS,
  ...REQUEST_STEPS,
  ...AVAILABILITY_STEPS,
  ...MEMORY_STEPS,
  ...sectionSteps(NEWSLETTERS.shelf),
  ...sectionSteps(JOURNEYS.shelf),
  ...sectionSteps(TEMPLATES.shelf),
  ...TEMPLATE_CREATE_STEPS,
  ...TEMPLATE_CHANGE_STEPS,
  ...Object.values(SUBSCRIBER_STEPS).flatMap((steps) => [...steps]),
]);

/**
 * The kinds whose calls all run, with a count of the ones that did not go,
 * and the only calls each may replay.
 */
const RUN_ALL_STEPS: Partial<Record<ActionKind, ReadonlySet<string>>> = {
  'opening_hours.change': new Set([`POST ${OPENING_HOURS_API}`]),
  'schedule_shift.create': new Set([`POST ${SHIFTS_API}`]),
  'schedule_crew.change': CREW_STEPS,
  'schedule_request.decide': REQUEST_STEPS,
  'schedule_availability.change': AVAILABILITY_STEPS,
  'email_template.change': TEMPLATE_CHANGE_STEPS,
  'subscriber.add': SUBSCRIBER_STEPS['subscriber.add'],
  'subscriber.change': SUBSCRIBER_STEPS['subscriber.change'],
  'subscriber.unsubscribe': SUBSCRIBER_STEPS['subscriber.unsubscribe'],
  'segment.change': SUBSCRIBER_STEPS['segment.change'],
};

function isQuery(value: unknown): value is Record<string, string> | undefined {
  if (value === undefined) return true;
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value as Record<string, unknown>).every((v) => typeof v === 'string')
  );
}

/** The stored request, re-checked: only the board, inventory and schedule routes, only as recorded. */
export function readRequest(
  row: Pick<PyreAgentActionRow, 'request'>
): (ActionRequest & { target?: { label: string; href: string } }) | null {
  const request = row.request as { steps?: unknown; target?: unknown };
  if (!Array.isArray(request.steps) || request.steps.length === 0) return null;
  const steps = request.steps as ApplyStep[];
  if (
    !steps.every(
      (s) =>
        s &&
        ALLOWED_STEPS.has(`${s.method} ${s.path}`) &&
        isQuery(s.query) &&
        s.body &&
        typeof s.body === 'object'
    )
  ) {
    return null;
  }
  const target = request.target as { label?: unknown; href?: unknown } | undefined;
  return {
    steps,
    ...(target && typeof target.label === 'string' && typeof target.href === 'string'
      ? { target: { label: target.label, href: target.href } }
      : {}),
  };
}

/** The calls of a multi-call proposal that already went on an earlier Apply. */
function doneSteps(row: Pick<PyreAgentActionRow, 'request'>, total: number): number[] {
  const done = (row.request as { done?: unknown }).done;
  if (!Array.isArray(done)) return [];
  return done.filter((i): i is number => Number.isInteger(i) && i >= 0 && i < total);
}

/**
 * Record which calls went. A failed write is only logged: the change itself
 * went, and the worst case is the old one, a repeat on a second Apply.
 */
async function saveDoneSteps(db: SupabaseClient, row: PyreAgentActionRow, done: number[]) {
  try {
    const { error } = await db
      .from('pyre_agent_actions')
      .update({ request: { ...row.request, done: done.sort((a, b) => a - b) } })
      .eq('id', row.id);
    if (error) console.error('[pyre-agent] could not record applied calls:', error.message);
  } catch (error) {
    console.error('[pyre-agent] could not record applied calls:', error);
  }
}

/**
 * Replay an action's calls in order through `run` (the route, as the
 * person). The first call is the change itself; for a new board, the rest
 * are its starting cards, and one of those failing leaves the board made
 * and says which cards did not land. Returns the link to what it made.
 */
export async function replayAction(
  db: SupabaseClient,
  row: PyreAgentActionRow,
  run: (step: ApplyStep) => Promise<StepResponse>,
  /** False for a change that has no row (one made from an artifact): nothing is recorded. */
  record = true
): Promise<
  | { ok: true; label: string; href: string | null; warning: string | null }
  | { ok: false; error: string }
> {
  const request = readRequest(row);
  if (!request) return fail('This proposal is malformed and cannot be applied');

  // A schedule draft review runs every confirmation in it and says how many
  // did not go, instead of stopping at the first.
  if (row.kind === 'schedule.review') {
    if (!request.steps.every((s) => s.path === SCHEDULE_REVIEW_API)) {
      return fail('This proposal is malformed and cannot be applied');
    }
    const outcome = await replayScheduleReview(db, request.steps, run);
    if (!outcome.ok) return outcome;
    return {
      ok: true,
      label: request.target?.label ?? row.summary,
      href: request.target?.href ?? null,
      warning:
        outcome.failed > 0
          ? `${outcome.failed} of ${outcome.total} could not be applied (already decided on the board, or no longer in the draft)`
          : null,
    };
  }

  // Sections on the boards index: every call runs, each move worked out
  // against the index as it is now.
  if (row.kind === 'board_section.change') {
    if (!request.steps.every((s) => SECTION_STEPS.has(`${s.method} ${s.path}`))) {
      return fail('This proposal is malformed and cannot be applied');
    }
    const outcome = await replaySectionChange(db, request.steps, run);
    if (!outcome.ok) return outcome;
    return {
      ok: true,
      label: 'Goals and boards',
      href: '/admin/boards',
      warning:
        outcome.failed.length > 0
          ? `These could not be applied: ${outcome.failed.join(', ')}`
          : null,
    };
  }

  // The newsletters, journeys and templates pages: the same, each against its own sections.
  const arranged = ARRANGED_PAGES[row.kind];
  if (arranged) {
    const allowed = sectionSteps(arranged.shelf);
    if (!request.steps.every((s) => allowed.includes(`${s.method} ${s.path}`))) {
      return fail('This proposal is malformed and cannot be applied');
    }
    const outcome = await replayEmailSectionChange(db, arranged, request.steps, run);
    if (!outcome.ok) return outcome;
    return {
      ok: true,
      label: arranged.shelf.title,
      href: arranged.shelf.page,
      warning:
        outcome.failed.length > 0
          ? `These could not be applied: ${outcome.failed.join(', ')}`
          : null,
    };
  }

  // Opening hours, new shifts, and the changes to the live schedule (crews,
  // request decisions, time off): every call runs, and the result says how
  // many did not go. Each kind may only replay its own routes.
  const runAll = RUN_ALL_STEPS[row.kind];
  if (runAll) {
    if (!request.steps.every((s) => runAll.has(`${s.method} ${s.path}`))) {
      return fail('This proposal is malformed and cannot be applied');
    }
    // Each call that goes is recorded on the row, so pressing Apply again
    // after a crash or a partial apply does not make the same rows twice.
    const done = new Set(doneSteps(row, request.steps.length));
    const outcome = await replayAll(request.steps, run, {
      done,
      onDone: async (index) => {
        done.add(index);
        if (record) await saveDoneSteps(db, row, [...done]);
      },
    });
    if (!outcome.ok) return outcome;
    // Only the last opening hours call re-plans the shifts (the rest skip the
    // sync). When it failed but earlier ones went, re-plan once here; if that
    // fails too, the hourly sync catches up.
    if (row.kind === 'opening_hours.change' && outcome.lastFailed) {
      try {
        const synced = await run({ method: 'POST', path: SHIFT_SYNC_API, body: {} });
        if (synced.status >= 300) {
          console.error(
            `[pyre-agent] shift sync after a partial apply failed (HTTP ${synced.status}):`,
            synced.body.error
          );
        }
      } catch (error) {
        // The change is made; a failed re-plan must not put it back to pending.
        console.error('[pyre-agent] shift sync after a partial apply failed:', error);
      }
    }
    return {
      ok: true,
      label: request.target?.label ?? row.summary,
      href: request.target?.href ?? null,
      warning:
        outcome.failed > 0
          ? `${outcome.failed} of ${outcome.total} could not be applied (${outcome.firstError})`
          : null,
    };
  }

  const [first, ...rest] = request.steps;
  const head = await run(first);
  if (head.status >= 300) {
    return fail(
      typeof head.body.error === 'string'
        ? head.body.error
        : `The change failed (HTTP ${head.status})`
    );
  }

  let label = request.target?.label ?? row.summary;
  let href = request.target?.href ?? null;
  const board = head.body.board as { slug?: string; name?: string } | undefined;
  const card = head.body.card as { id?: string; title?: string } | undefined;
  const item = head.body.item as { id?: string; name?: string } | undefined;
  const memory = head.body.memory as { id?: string } | undefined;
  const starter = head.body.starter as { id?: string; name?: string } | undefined;
  if (row.kind === 'memory.create' && memory?.id) {
    href = memoryHref(memory.id);
  } else if (row.kind === 'board.create' && board?.slug) {
    label = board.name ?? board.slug;
    href = boardHref(board.slug);
  } else if (row.kind === 'board_card.create' && card?.id) {
    label = card.title ?? label;
    href = cardHref(String(first.body.board), card.id);
  } else if (row.kind === 'inventory.create' && item?.id) {
    label = item.name ?? label;
    href = inventoryItemHref(item.id);
  } else if (row.kind === 'email_template.create' && starter?.id) {
    label = starter.name ?? label;
    href = templateCardHref(starter.id);
  } else if (row.kind === 'segment.create' && typeof head.body.id === 'string') {
    href = segmentHref(head.body.id);
  } else if (row.kind === 'inventory_order.create') {
    const order = head.body.order as
      | { id?: string; vendor?: string | null; reference?: string | null; ordered_on?: string }
      | undefined;
    if (order?.id && order.ordered_on) {
      label = orderLabel({
        vendor: order.vendor ?? null,
        reference: order.reference ?? null,
        ordered_on: order.ordered_on,
      });
      href = orderHref(order.id);
    }
  }

  const failed: string[] = [];
  for (const step of rest) {
    let body = step.body;
    if (step.resolveColumn) {
      const target = await loadBoardBySlug(db, step.resolveColumn.board);
      const column = target
        ? (await loadColumns(db, target.id)).find((c) => c.key === step.resolveColumn?.key)
        : null;
      if (column) body = { ...body, columnId: column.id };
    }
    const response = await run({ ...step, body });
    if (response.status >= 300) failed.push(String(step.body.title ?? 'a card'));
  }
  return {
    ok: true,
    label,
    href,
    warning: failed.length > 0 ? `These cards could not be added: ${failed.join(', ')}` : null,
  };
}
