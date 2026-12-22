// What Pyre Agent reads of the suggestions queue (/admin/suggestions), on
// behalf of the person in the conversation: the follow-ups the shift-note
// suggester and Pyre Agent proposed — new tasks and comments on tasks, SOP
// edits and new SOPs, hours corrections, inventory counts and new items,
// messages — and where each stands: waiting, approved (and what it made),
// or dismissed, by whom.
//
// Visibility is the dashboard's, rule for rule:
//   - Whoever decides suggestions — an admin, or anyone granted the
//     Suggestions page (api/admin/suggestions.ts requireAdminOrPage, the same
//     test as lib/pyre-agent/suggestions canDecideSuggestions) — reads the
//     whole queue, with each source's label, link and excerpt, as the inbox
//     shows it.
//   - Anyone else on Pyre Agent reads only the suggestions they asked for: the
//     runs filed in their name (agent_suggestion_runs.requested_by), which
//     is what api/admin/agent-actions.ts draws under their own chat — status,
//     who decided it and what it made, but no source excerpts.
//   - Some kinds only an admin can approve (a new SOP, a new message: the
//     apply step refuses anyone else); those rows say so, so the model does
//     not tell a non-admin decider to approve one.
// Superseded suggestions (replaced by a newer read of the same note) are
// never shown, as on the page. Emails never leave: people are named from the
// roster, and any address in a payload or free text becomes a name or is
// removed. Server-only; the shaping is pure so suggestions.test.ts pins it
// down without a database.

import { addDays, easternToUtc, todayEastern, utcToEastern } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, type PageAccess, SUGGESTIONS_HREF } from '@/components/admin/adminTools';
import type { AgentSuggestionRow, AgentSuggestionRunRow } from '@/lib/db';
import { isUuid } from '@/lib/http/json';
import { PYRE_AGENT_HREF } from '@/lib/pyre-agent/types';
import type { PeopleNames } from '@/lib/sops/names';
import { getPeopleNames } from '@/lib/sops/people';
import { type SourceRecord, SUGGESTION_SOURCES } from '@/lib/suggestions/sources';
import { resolveLinks } from '@/lib/suggestions/store';
import {
  currentPayload,
  describeSuggestion,
  isSuggestionKind,
  KIND_LABELS,
  SOURCE_LABELS,
  type SuggestionKind,
  type SuggestionLinks,
  type SuggestionSourceType,
  sourceHref,
} from '@/lib/suggestions/types';
import type { AgentRead, AgentReader, ReadError } from './types';

export const DEFAULT_LIMIT = 25;
export const MAX_LIMIT = 100;
/** Rows read before the in-memory filters (visibility, mine, words). */
export const SCAN_LIMIT = 400;
/** Runs read to find one person's own suggestions. */
const RUN_LIMIT = 200;
const MAX_WINDOW_DAYS = 366;
const MAX_QUERY = 100;
const EXCERPT = 280;

// --- Who is asking ---

export interface SuggestionViewer {
  email: string;
  /** Decides suggestions: sees the whole queue. */
  canDecide: boolean;
  isAdmin: boolean;
}

/** Admins and the Suggestions page decide; the API's requireAdminOrPage. */
export function canDecide(access: PageAccess): boolean {
  return access.isAdmin || canViewPage(access, SUGGESTIONS_HREF);
}

export function viewerOf(reader: AgentReader): SuggestionViewer {
  return {
    email: reader.email.trim().toLowerCase(),
    canDecide: canDecide(reader.access),
    isAdmin: reader.access.isAdmin,
  };
}

/** Kinds whose approval only an admin can apply (lib/suggestions/kinds). */
export const ADMIN_ONLY_KINDS: readonly SuggestionKind[] = ['sop.create', 'message.create'];

// --- Input ---

/** Friendly names for groups of kinds, alongside the exact kind values. */
export const KIND_GROUPS: Record<string, SuggestionKind[]> = {
  task: ['board_card.create', 'board_card.comment'],
  comment: ['board_card.comment'],
  sop: ['sop.edit', 'sop.create'],
  hours: ['shift_assignment.update'],
  inventory: ['inventory.count', 'inventory.create'],
  message: ['message.create', 'message.edit'],
};

export const STATUS_FILTERS = ['pending', 'approved', 'dismissed', 'decided', 'all'] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

export interface SuggestionsInput {
  id: string | null;
  status: StatusFilter;
  /** null = every kind. */
  kinds: SuggestionKind[] | null;
  source: SuggestionSourceType | null;
  /** Suggested on or after / on or before these Eastern dates. */
  from: string | null;
  to: string | null;
  /** Only ones the asker asked for, decided, or edited. */
  mine: boolean;
  query: string[];
  limit: number;
  /** With id: the change uncut and with its ids, to revise it (revise_suggestion). */
  full: boolean;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isDate(value: unknown): value is string {
  return typeof value === 'string' && DATE_RE.test(value) && !Number.isNaN(Date.parse(value));
}

function str(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function bool(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === 'yes';
}

export function parseKinds(raw: unknown): SuggestionKind[] | null {
  const values = (Array.isArray(raw) ? raw : [raw])
    .map((v) => str(v, 40).toLowerCase())
    .filter(Boolean);
  const out = new Set<SuggestionKind>();
  for (const v of values) {
    if (isSuggestionKind(v)) out.add(v);
    else for (const k of KIND_GROUPS[v] ?? []) out.add(k);
  }
  return out.size > 0 ? [...out] : null;
}

/** The model's input, defensively: anything unknown falls back to the default. */
export function parseSuggestionsInput(input: Record<string, unknown>): SuggestionsInput {
  const id = isUuid(input.id) ? input.id : null;
  const rawStatus = str(input.status, 20).toLowerCase();
  const status = (STATUS_FILTERS as readonly string[]).includes(rawStatus)
    ? (rawStatus as StatusFilter)
    : 'pending';
  const rawSource = str(input.source, 20).toLowerCase();
  const source: SuggestionSourceType | null =
    rawSource === 'shift_note' || rawSource === 'pyre_agent' ? rawSource : null;
  let from = isDate(input.from) ? input.from : null;
  let to = isDate(input.to) ? input.to : null;
  if (from && to && from > to) [from, to] = [to, from];
  if (from && to && to > addDays(from, MAX_WINDOW_DAYS - 1))
    to = addDays(from, MAX_WINDOW_DAYS - 1);
  const n = typeof input.limit === 'string' ? Number(input.limit) : input.limit;
  const limit =
    typeof n === 'number' && Number.isFinite(n)
      ? Math.min(Math.max(Math.trunc(n), 1), MAX_LIMIT)
      : DEFAULT_LIMIT;
  const query = str(input.query, MAX_QUERY)
    .toLowerCase()
    .split(/[^\p{L}\p{N}.-]+/u)
    .filter(Boolean)
    .slice(0, 8);
  return {
    id,
    status,
    kinds: parseKinds(input.kind),
    source,
    from,
    to,
    mine: bool(input.mine),
    query,
    limit,
    full: bool(input.full),
  };
}

/** The stored statuses a filter covers; superseded is never one of them. */
export function statusesFor(filter: StatusFilter): AgentSuggestionRow['status'][] {
  switch (filter) {
    case 'pending':
      return ['pending', 'applying'];
    case 'approved':
      return ['approved'];
    case 'dismissed':
      return ['dismissed'];
    case 'decided':
      return ['approved', 'dismissed'];
    case 'all':
      return ['pending', 'applying', 'approved', 'dismissed'];
  }
}

// --- Visibility and filters (pure) ---

export type RunInfo = Pick<AgentSuggestionRunRow, 'id' | 'requested_by' | 'trigger'>;

function same(a: string | null | undefined, b: string): boolean {
  return !!a && a.trim().toLowerCase() === b;
}

/** Whether the asker asked for this one (the run was filed in their name). */
export function askedBy(run: RunInfo | undefined, viewer: SuggestionViewer): boolean {
  return same(run?.requested_by, viewer.email);
}

/** The dashboard's rule: deciders see every live suggestion, anyone else their own. */
export function canSee(
  row: Pick<AgentSuggestionRow, 'status'>,
  run: RunInfo | undefined,
  viewer: SuggestionViewer
): boolean {
  if (row.status === 'superseded') return false;
  return viewer.canDecide || askedBy(run, viewer);
}

/** "Mine": asked for by them, decided by them, or edited by them. */
export function isMine(
  row: Pick<AgentSuggestionRow, 'decided_by' | 'edited_by'>,
  run: RunInfo | undefined,
  viewer: SuggestionViewer
): boolean {
  return (
    askedBy(run, viewer) || same(row.decided_by, viewer.email) || same(row.edited_by, viewer.email)
  );
}

/** Every string in a payload, for the word search. */
function strings(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 4) return out;
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out, depth + 1);
  else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) strings(v, out, depth + 1);
  }
  return out;
}

export function matchesQuery(row: AgentSuggestionRow, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const payload = currentPayload(row);
  const haystack = [
    KIND_LABELS[row.kind],
    describeSuggestion(row.kind, payload),
    row.rationale,
    ...strings(payload),
  ]
    .join(' ')
    .toLowerCase();
  return words.every((w) => haystack.includes(w));
}

/** Visibility, then the in-memory filters, newest first. Pure. */
export function filterSuggestions(
  rows: readonly AgentSuggestionRow[],
  runs: ReadonlyMap<string, RunInfo>,
  viewer: SuggestionViewer,
  input: SuggestionsInput
): AgentSuggestionRow[] {
  const statuses = statusesFor(input.status);
  const fromIso = input.from ? easternToUtc(input.from, '00:00') : null;
  const toIso = input.to ? easternToUtc(addDays(input.to, 1), '00:00') : null;
  return rows
    .filter((row) => {
      const run = runs.get(row.run_id);
      if (!canSee(row, run, viewer)) return false;
      if (!statuses.includes(row.status)) return false;
      if (input.kinds && !input.kinds.includes(row.kind)) return false;
      if (input.source && row.source_type !== input.source) return false;
      if (fromIso && Date.parse(row.created_at) < Date.parse(fromIso)) return false;
      if (toIso && Date.parse(row.created_at) >= Date.parse(toIso)) return false;
      if (input.mine && !isMine(row, run, viewer)) return false;
      return matchesQuery(row, input.query);
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

// --- Shaping (pure) ---

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

/** Every address a row mentions, for the name lookup. */
export function emailsIn(row: AgentSuggestionRow, run: RunInfo | undefined): string[] {
  const text = [
    row.decided_by,
    row.edited_by,
    run?.requested_by,
    row.rationale,
    row.decision_note,
    ...strings(row.applied_payload ?? currentPayload(row)),
  ]
    .filter((s): s is string => !!s)
    .join(' ');
  return [...new Set((text.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase()))];
}

function nameOf(email: string | null | undefined, people: PeopleNames): string | null {
  if (!email) return null;
  return people[email.trim().toLowerCase()] ?? 'someone not on the roster';
}

/** Free text with every address swapped for the person's name. */
export function scrub(text: string | null | undefined, people: PeopleNames, max = 600) {
  if (!text) return null;
  const clean = text.replace(EMAIL_RE, (m) => people[m.toLowerCase()] ?? '[email removed]').trim();
  if (!clean) return null;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** A payload for the model: names for addresses, long text cut, nothing deeper than it needs. */
export function cleanPayload(value: unknown, people: PeopleNames, depth = 0): unknown {
  if (typeof value === 'string') return scrub(value, people, 800);
  if (value === null || typeof value !== 'object') return value;
  if (depth > 3) return '…';
  if (Array.isArray(value)) {
    const items = value.slice(0, 20).map((v) => cleanPayload(v, people, depth + 1));
    return value.length > 20 ? [...items, `…${value.length - 20} more`] : items;
  }
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    // Ids the model has no use for are noise; keep the readable fields.
    if (/^(id|.*Id|.*_id)$/.test(key) && typeof v === 'string' && isUuid(v)) continue;
    out[key] = cleanPayload(v, people, depth + 1);
  }
  return out;
}

/**
 * A payload whole, to be revised: every field under its own name, text
 * uncut, lists entire and ids kept — a field the model sends back replaces
 * the stored one, so it must have seen all of it. Addresses still become
 * names; a field that holds people is one the model cannot rewrite.
 */
export function fullPayload(value: unknown, people: PeopleNames, depth = 0): unknown {
  if (typeof value === 'string') return scrub(value, people, Number.POSITIVE_INFINITY) ?? '';
  if (value === null || typeof value !== 'object') return value;
  if (depth > 12) return '…';
  if (Array.isArray(value)) return value.map((v) => fullPayload(v, people, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) out[key] = fullPayload(v, people, depth + 1);
  return out;
}

function easternDay(iso: string | null | undefined): string | null {
  return iso && !Number.isNaN(Date.parse(iso)) ? utcToEastern(iso).date : null;
}

function statusText(row: AgentSuggestionRow): string {
  return row.status === 'applying' ? 'pending (being applied now)' : row.status;
}

export interface ShapeContext {
  people: PeopleNames;
  runs: ReadonlyMap<string, RunInfo>;
  sources: ReadonlyMap<string, SourceRecord>;
  links: SuggestionLinks;
}

const sourceKey = (row: Pick<AgentSuggestionRow, 'source_type' | 'source_id'>) =>
  `${row.source_type}:${row.source_id}`;

/** One line per suggestion for a list. */
export function suggestionLine(
  row: AgentSuggestionRow,
  viewer: SuggestionViewer,
  ctx: ShapeContext
) {
  const run = ctx.runs.get(row.run_id);
  const source = ctx.sources.get(sourceKey(row));
  const payload = row.applied_payload ?? currentPayload(row);
  const result = ctx.links.results[row.id];
  const pending = row.status === 'pending' || row.status === 'applying';
  return {
    id: row.id,
    kind: KIND_LABELS[row.kind],
    summary: scrub(describeSuggestion(row.kind, payload), ctx.people, 200),
    status: statusText(row),
    from: scrub(source?.label, ctx.people, 120) ?? SOURCE_LABELS[row.source_type],
    suggested: easternDay(row.created_at),
    ...(run?.requested_by ? { askedFor: nameOf(run.requested_by, ctx.people) } : {}),
    ...(askedBy(run, viewer) ? { yours: true } : {}),
    ...(row.decided_at
      ? { decidedBy: nameOf(row.decided_by, ctx.people), decided: easternDay(row.decided_at) }
      : {}),
    ...(result ? { made: result.label, ...(result.href ? { madeUrl: result.href } : {}) } : {}),
    ...(pending && ADMIN_ONLY_KINDS.includes(row.kind) ? { adminApprovalOnly: true } : {}),
    url: sourceHref(row.source_type, row.source_id),
  };
}

/** One suggestion in full: the line plus why, what exactly, and where it came from. */
export function suggestionDetail(
  row: AgentSuggestionRow,
  viewer: SuggestionViewer,
  ctx: ShapeContext,
  full = false
) {
  const source = ctx.sources.get(sourceKey(row));
  const target = ctx.links.targets[row.id];
  const pending = row.status === 'pending' || row.status === 'applying';
  return {
    ...suggestionLine(row, viewer, ctx),
    rationale: scrub(row.rationale, ctx.people, 1000),
    ...(row.confidence != null ? { confidence: row.confidence } : {}),
    ...(row.decision_note ? { decisionNote: scrub(row.decision_note, ctx.people, 500) } : {}),
    ...(row.error && pending ? { lastError: scrub(row.error, ctx.people, 300) } : {}),
    ...(row.edited_at
      ? { editedBy: nameOf(row.edited_by, ctx.people), edited: easternDay(row.edited_at) }
      : {}),
    ...(target ? { actsOn: target.label, ...(target.href ? { actsOnUrl: target.href } : {}) } : {}),
    // The inbox shows deciders the source's text and whether it changed since;
    // the asker's own chat card does not.
    ...(viewer.canDecide && source
      ? {
          sourceExcerpt: scrub(source.text.slice(0, EXCERPT), ctx.people, EXCERPT + 20),
          sourceChangedSince: source.hash !== row.source_hash,
        }
      : {}),
    details: full
      ? fullPayload(row.applied_payload ?? currentPayload(row), ctx.people)
      : cleanPayload(row.applied_payload ?? currentPayload(row), ctx.people),
    ...(pending && ADMIN_ONLY_KINDS.includes(row.kind) && !viewer.isAdmin && viewer.canDecide
      ? { note: 'Only an admin can approve this kind; you can edit or dismiss it.' }
      : {}),
  };
}

/** The list's counts and lines. Pure. */
export function shapeList(
  matched: readonly AgentSuggestionRow[],
  viewer: SuggestionViewer,
  ctx: ShapeContext,
  limit: number,
  scanFull: boolean
) {
  const shown = matched.slice(0, limit);
  const byKind: Record<string, number> = {};
  for (const row of matched)
    byKind[KIND_LABELS[row.kind]] = (byKind[KIND_LABELS[row.kind]] ?? 0) + 1;
  return {
    count: matched.length,
    byKind,
    truncated: matched.length > shown.length || scanFull,
    suggestions: shown.map((row) => suggestionLine(row, viewer, ctx)),
  };
}

// --- Reads ---

async function loadRuns(
  db: SupabaseClient,
  query: { ids?: string[]; requestedBy?: string }
): Promise<Map<string, RunInfo>> {
  const out = new Map<string, RunInfo>();
  if (query.ids && query.ids.length === 0) return out;
  let q = db.from('agent_suggestion_runs').select('id, requested_by, trigger');
  if (query.ids) q = q.in('id', query.ids);
  if (query.requestedBy) {
    q = q.eq('requested_by', query.requestedBy).order('created_at', { ascending: false });
  }
  const { data, error } = await q.limit(RUN_LIMIT);
  if (error) throw new Error(error.message);
  for (const run of (data ?? []) as RunInfo[]) out.set(run.id, run);
  return out;
}

async function loadSources(
  db: SupabaseClient,
  rows: readonly AgentSuggestionRow[]
): Promise<Map<string, SourceRecord>> {
  const out = new Map<string, SourceRecord>();
  const byType = new Map<SuggestionSourceType, Set<string>>();
  for (const row of rows) {
    const set = byType.get(row.source_type) ?? new Set<string>();
    set.add(row.source_id);
    byType.set(row.source_type, set);
  }
  for (const [type, ids] of byType) {
    const records = await SUGGESTION_SOURCES[type]
      .loadMany(db, [...ids])
      .catch(() => new Map<string, SourceRecord>());
    for (const [id, record] of records) out.set(`${type}:${id}`, record);
  }
  return out;
}

async function contextFor(
  db: SupabaseClient,
  rows: readonly AgentSuggestionRow[],
  runs: ReadonlyMap<string, RunInfo>
): Promise<ShapeContext> {
  const [sources, links, people] = await Promise.all([
    loadSources(db, rows),
    resolveLinks(db, rows),
    getPeopleNames(rows.flatMap((row) => emailsIn(row, runs.get(row.run_id)))),
  ]);
  return { people, runs, sources, links };
}

export async function suggestionsForAgent(
  db: SupabaseClient,
  reader: AgentReader,
  raw: Record<string, unknown>
): Promise<Record<string, unknown> | ReadError> {
  const viewer = viewerOf(reader);
  const input = parseSuggestionsInput(raw);
  const header = {
    today: todayEastern(),
    url: viewer.canDecide ? SUGGESTIONS_HREF : PYRE_AGENT_HREF,
    scope: viewer.canDecide
      ? 'every suggestion (you decide suggestions)'
      : 'only suggestions you asked Pyre Agent for (the admins decide them)',
  };

  if (input.id) {
    const { data, error } = await db
      .from('agent_suggestions')
      .select('*')
      .eq('id', input.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const row = (data as AgentSuggestionRow | null) ?? null;
    const runs = row ? await loadRuns(db, { ids: [row.run_id] }) : new Map<string, RunInfo>();
    // Someone else's reads exactly like a missing one.
    if (!row || !canSee(row, runs.get(row.run_id), viewer)) {
      return { error: 'No suggestion with that id that this person can see', status: 404 };
    }
    const ctx = await contextFor(db, [row], runs);
    return { ...header, suggestion: suggestionDetail(row, viewer, ctx, input.full) };
  }

  // A non-decider's rows come only from their own runs; a decider's runs are
  // looked up for the rows found, to name who asked and to answer "mine".
  let ownRuns: Map<string, RunInfo> | null = null;
  if (!viewer.canDecide) {
    ownRuns = await loadRuns(db, { requestedBy: viewer.email });
    if (ownRuns.size === 0) {
      return { ...header, count: 0, byKind: {}, truncated: false, suggestions: [] };
    }
  }

  let query = db.from('agent_suggestions').select('*').in('status', statusesFor(input.status));
  if (ownRuns) query = query.in('run_id', [...ownRuns.keys()]);
  if (input.kinds) query = query.in('kind', input.kinds);
  if (input.source) query = query.eq('source_type', input.source);
  if (input.from) query = query.gte('created_at', easternToUtc(input.from, '00:00'));
  if (input.to) query = query.lt('created_at', easternToUtc(addDays(input.to, 1), '00:00'));
  const { data, error } = await query.order('created_at', { ascending: false }).limit(SCAN_LIMIT);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as AgentSuggestionRow[];

  const runs = ownRuns ?? (await loadRuns(db, { ids: [...new Set(rows.map((r) => r.run_id))] }));
  const matched = filterSuggestions(rows, runs, viewer, input);
  const shown = matched.slice(0, input.limit);
  const ctx = await contextFor(db, shown, runs);
  const list = shapeList(matched, viewer, ctx, input.limit, rows.length >= SCAN_LIMIT);
  return {
    ...header,
    filters: {
      status: input.status,
      ...(input.kinds ? { kind: input.kinds.map((k) => KIND_LABELS[k]) } : {}),
      ...(input.source ? { source: SOURCE_LABELS[input.source] } : {}),
      ...(input.from ? { from: input.from } : {}),
      ...(input.to ? { to: input.to } : {}),
      ...(input.mine ? { mine: true } : {}),
      ...(input.query.length ? { query: input.query.join(' ') } : {}),
    },
    ...list,
    ...(list.truncated
      ? { note: 'More suggestions match; narrow by kind, status, dates or words, or raise limit.' }
      : {}),
  };
}

export const SUGGESTIONS_READ: AgentRead = {
  // Deciders read the queue; anyone on Pyre Agent reads the ones they asked for.
  canRead: (access: PageAccess) => canDecide(access) || canViewPage(access, PYRE_AGENT_HREF),
  noAccess:
    'This person neither decides suggestions nor uses Pyre Agent, so the suggestions queue is not theirs to see',
  read: suggestionsForAgent,
};
