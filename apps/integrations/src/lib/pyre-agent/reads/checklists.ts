// What Pyre Agent reads of the checklist-run log (/admin/sops/runs), on
// behalf of the person in the conversation: who ran which SOP checklist and
// when, how far it got, what was skipped or left undone, and — when asked —
// the item-by-item record of one run. Answers "did anyone do the closing
// checklist last night?", "what was skipped on Saturday's opening?", "who ran
// the deep clean last?", "show me today's open runs".
//
// Visibility is the runs API's (pages/api/admin/sop-runs.ts), rule for rule:
//   - the grant is view access to /admin/sops (the log is a sub-page of it);
//   - a run is readable by exactly the people who may read the SOP it ran
//     (canViewSop with the person's SOP role from getSopRole): admins see
//     every run, archived documents included; everyone else only runs of the
//     documents their role or a named grant lets them read.
// A run that is still "in progress" from an earlier studio day is reported
// as left unfinished, the way the dashboard treats it (isStaleRun).
//
// People are named by roster display name — never by email; someone not on
// the roster reads as "someone not on the roster". SOP grant lists stay
// server-side. Pure shaping is split from the reads so checklists.test.ts
// pins it down without a database. Server-only.

import { addDays, easternToUtc, todayEastern, utcToEastern } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage } from '@/components/admin/adminTools';
import { listStaff } from '@/lib/auth/access';
import type { SopRunCheckRow, SopRunRow } from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { isUuid } from '@/lib/http/json';
import { parseChecklist } from '@/lib/sops/checklist';
import { canViewSop, type SopAccessFields, type SopViewer } from '@/lib/sops/levels';
import type { PeopleNames } from '@/lib/sops/names';
import { getPeopleNames } from '@/lib/sops/people';
import { getSopRole } from '@/lib/sops/role';
import { isStaleRun } from '@/lib/sops/run-day';
import { attachUncheckedItems, type Db, type UncheckedItem } from '@/lib/sops/runs';
import { isDate, resolveWindow, weekdayOf } from '../schedule-reads';
import type { AgentRead, AgentReader, ReadError } from './types';

export const SOPS_HREF = '/admin/sops';
export const RUNS_HREF = '/admin/sops/runs';

/** Runs one list read returns by default, and at most. */
export const DEFAULT_RUNS = 20;
export const MAX_RUNS = 100;
/** With item-level detail each run is long, so fewer of them. */
export const DEFAULT_DETAIL_RUNS = 3;
export const MAX_DETAIL_RUNS = 10;
/** The widest date window, in days. */
export const MAX_RUN_WINDOW_DAYS = 92;
/** Rows fetched before the in-memory filters (person, gaps) narrow them. */
export const FETCH_CAP = 400;
/** Item texts listed per run in the compact list (skipped, not done). */
const MAX_LISTED_ITEMS = 12;
const MAX_ITEM_TEXT = 160;
const MAX_QUERY = 80;
const NOT_ON_ROSTER = 'someone not on the roster';

// --- Input ---

export type RunStatusFilter = 'all' | 'open' | 'completed' | 'unfinished' | 'finished';

const STATUS_ALIASES: Record<string, RunStatusFilter> = {
  all: 'all',
  any: 'all',
  open: 'open',
  in_progress: 'open',
  'in progress': 'open',
  active: 'open',
  completed: 'completed',
  complete: 'completed',
  done: 'completed',
  unfinished: 'unfinished',
  abandoned: 'unfinished',
  incomplete: 'unfinished',
  'left unfinished': 'unfinished',
  finished: 'finished',
  ended: 'finished',
  closed: 'finished',
};

export interface ChecklistRunsQuery {
  id: string | null;
  from: string;
  to: string;
  sop: string;
  status: RunStatusFilter;
  person: string;
  gaps: boolean;
  detail: boolean;
  limit: number;
}

function text(value: unknown, max = MAX_QUERY): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function bool(value: unknown): boolean {
  return value === true || value === 'true';
}

function limitOf(raw: unknown, fallback: number, max: number): number {
  const n = typeof raw === 'string' ? Number.parseInt(raw, 10) : raw;
  return typeof n === 'number' && Number.isFinite(n)
    ? Math.min(Math.max(Math.trunc(n), 1), max)
    : fallback;
}

/**
 * The model's input, cleaned. Unknown values fall back to defaults. The
 * default window is the last 7 days through today — today only for open
 * runs (an open run is always today's), and the last 90 days when a specific
 * checklist is named, so "who ran the deep clean last?" finds it.
 */
export function parseRunsInput(input: Record<string, unknown>, today: string): ChecklistRunsQuery {
  const rawId = text(input.id, 64);
  const id = rawId && isUuid(rawId) ? rawId : null;
  const status = STATUS_ALIASES[text(input.status).toLowerCase()] ?? 'all';
  const sop = text(input.sop);
  const detail = bool(input.detail) || id !== null;
  const defaults =
    status === 'open'
      ? { back: 0, ahead: 0 }
      : sop
        ? { back: 89, ahead: 0 }
        : { back: 6, ahead: 0 };
  const window = resolveWindow(
    {
      from: isDate(input.from) ? input.from : undefined,
      to: isDate(input.to) ? input.to : undefined,
    },
    today,
    defaults,
    MAX_RUN_WINDOW_DAYS
  );
  return {
    id,
    from: window.from,
    to: window.to,
    sop,
    status,
    person: text(input.person),
    gaps: bool(input.gaps),
    detail,
    limit: detail
      ? limitOf(input.limit, DEFAULT_DETAIL_RUNS, MAX_DETAIL_RUNS)
      : limitOf(input.limit, DEFAULT_RUNS, MAX_RUNS),
  };
}

// --- Which SOPs ---

export type SopRef = SopAccessFields & {
  id: string;
  slug: string;
  title: string;
  category: string;
};

const SOP_COLUMNS =
  'id, slug, title, category, archived, view_roles, edit_roles, view_emails, edit_emails';

/** Words that say "checklist" rather than which one. */
const FILLER = new Set([
  'the',
  'a',
  'an',
  'checklist',
  'checklists',
  'sop',
  'sops',
  'run',
  'runs',
  'list',
  'of',
]);

function words(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !FILLER.has(w));
}

/**
 * The SOPs this viewer may read that `query` names: an exact slug, else every
 * readable SOP whose title, slug or section holds all the query's words
 * (a word matches the start of a word there, so "clos" finds "Closing").
 * An empty query names every readable SOP.
 */
export function matchSops(sops: SopRef[], viewer: SopViewer, query: string): SopRef[] {
  const visible = sops.filter((sop) => canViewSop(viewer, sop));
  const q = query.trim().toLowerCase();
  if (!q) return visible;
  const bySlug = visible.filter((sop) => sop.slug === q);
  if (bySlug.length > 0) return bySlug;
  const wanted = words(q);
  if (wanted.length === 0) return visible;
  return visible.filter((sop) => {
    const have = words(`${sop.title} ${sop.slug} ${sop.category}`);
    return wanted.every((w) => have.some((h) => h.startsWith(w)));
  });
}

// --- Who ---

export interface RosterEntry {
  email: string | null;
  display_name: string;
}

/**
 * The emails a person filter covers: "me" is the asker; a name is matched
 * against the roster — exact, then a word starting with it, then anywhere.
 */
export function resolvePersonEmails(
  roster: RosterEntry[],
  person: string,
  selfEmail: string
): { emails: Set<string> | null; label: string | null } | ReadError {
  const q = person.trim().toLowerCase();
  if (!q || q === 'anyone' || q === 'everyone') return { emails: null, label: null };
  if (q === 'me' || q === 'myself' || q === 'i') {
    return { emails: new Set(selfEmail ? [selfEmail] : []), label: 'you' };
  }
  const named = roster.filter((r) => r.email && r.display_name.trim());
  const lower = (r: RosterEntry) => r.display_name.trim().toLowerCase();
  let matches = named.filter((r) => lower(r) === q);
  if (matches.length === 0) {
    matches = named.filter((r) =>
      lower(r)
        .split(/\s+/)
        .some((w) => w.startsWith(q))
    );
  }
  if (matches.length === 0) matches = named.filter((r) => lower(r).includes(q));
  if (matches.length === 0) return { error: `No one on the roster is called "${person}".` };
  if (matches.length > 1) {
    return {
      error: `"${person}" matches ${matches.map((m) => m.display_name).join(', ')}; say which one.`,
    };
  }
  return {
    emails: new Set([normalizeEmail(matches[0].email)]),
    label: matches[0].display_name.trim(),
  };
}

// --- Shaping ---

type CheckRef = Pick<
  SopRunCheckRow,
  'item_index' | 'item_text' | 'checked_by' | 'checked_at' | 'skipped'
>;

/** A run as the log query returns it. */
export type RunRow = Pick<
  SopRunRow,
  | 'id'
  | 'sop_id'
  | 'sop_version'
  | 'task_count'
  | 'status'
  | 'started_by'
  | 'started_at'
  | 'ended_by'
  | 'ended_at'
> & {
  sop_run_checks: CheckRef[] | null;
  unchecked?: UncheckedItem[];
};

export type RunState = 'open' | 'completed' | 'left unfinished';

/** What the dashboard calls the run: an open run from an earlier day was left unfinished. */
export function runState(run: Pick<SopRunRow, 'status' | 'started_at'>, now: Date): RunState {
  if (run.status === 'completed') return 'completed';
  if (run.status === 'abandoned' || isStaleRun(run, now)) return 'left unfinished';
  return 'open';
}

export function statusMatches(state: RunState, filter: RunStatusFilter): boolean {
  switch (filter) {
    case 'open':
      return state === 'open';
    case 'completed':
      return state === 'completed';
    case 'unfinished':
      return state === 'left unfinished';
    case 'finished':
      return state !== 'open';
    default:
      return true;
  }
}

/** Everyone a run names: who started it, ended it, or resolved an item. */
function participants(run: RunRow): string[] {
  return [
    run.started_by,
    run.ended_by ?? '',
    ...(run.sop_run_checks ?? []).map((check) => check.checked_by),
  ]
    .map((email) => normalizeEmail(email))
    .filter(Boolean);
}

/** Inline markdown → plain text, capped. */
export function plainItem(markdown: string): string {
  const plain = markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > MAX_ITEM_TEXT ? `${plain.slice(0, MAX_ITEM_TEXT - 1)}…` : plain;
}

function nameOf(email: string | null | undefined, people: PeopleNames): string | null {
  if (!email) return null;
  return people[normalizeEmail(email)] ?? NOT_ON_ROSTER;
}

/** An instant as the studio's wall clock: date, weekday and a 12-hour time. */
export function easternStamp(iso: string): { date: string; weekday: string; time: string } {
  const { date, minutes } = utcToEastern(iso);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return {
    date,
    weekday: weekdayOf(date),
    time: `${hour12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`,
  };
}

function capList(items: string[]): { items: string[]; more: number } {
  return {
    items: items.slice(0, MAX_LISTED_ITEMS),
    more: Math.max(items.length - MAX_LISTED_ITEMS, 0),
  };
}

export interface ShapeContext {
  sops: Map<string, SopRef>;
  people: PeopleNames;
  selfEmail: string;
  now: Date;
}

/** One run in the compact list: who, when, how far, and what was skipped or never done. */
export function runSummary(run: RunRow, ctx: ShapeContext) {
  const sop = ctx.sops.get(run.sop_id);
  const checks = run.sop_run_checks ?? [];
  const state = runState(run, ctx.now);
  const skipped = checks
    .filter((c) => c.skipped)
    .sort((a, b) => a.item_index - b.item_index)
    .map((c) => plainItem(c.item_text));
  const done = checks.filter((c) => !c.skipped).length;
  const notDone = Math.max(run.task_count - checks.length, 0);
  const started = easternStamp(run.started_at);
  const ended = run.ended_at ? easternStamp(run.ended_at) : null;
  const checkedBy = [...new Set(checks.map((c) => nameOf(c.checked_by, ctx.people) as string))];
  const skippedList = capList(skipped);
  // Item texts never resolved are only known for finished runs whose pinned
  // snapshot was read (attachUncheckedItems).
  const notDoneList =
    state !== 'open' && run.unchecked
      ? capList(run.unchecked.map((u) => plainItem(u.item_text)))
      : null;
  return {
    id: run.id,
    checklist: sop?.title ?? 'Unknown checklist',
    section: sop?.category ?? null,
    status: state,
    startedBy: nameOf(run.started_by, ctx.people),
    startedByYou: normalizeEmail(run.started_by) === ctx.selfEmail && ctx.selfEmail !== '',
    date: started.date,
    weekday: started.weekday,
    startedAt: started.time,
    endedAt: ended
      ? ended.date === started.date
        ? ended.time
        : `${ended.date} ${ended.time}`
      : null,
    // Who finished it; null when the end of the studio day closed it.
    endedBy: run.ended_by ? nameOf(run.ended_by, ctx.people) : null,
    items: { total: run.task_count, done, skipped: skipped.length, notDone },
    checkedBy,
    ...(skippedList.items.length > 0
      ? {
          skippedItems: skippedList.items,
          ...(skippedList.more ? { moreSkipped: skippedList.more } : {}),
        }
      : {}),
    ...(notDoneList && notDoneList.items.length > 0
      ? {
          notDoneItems: notDoneList.items,
          ...(notDoneList.more ? { moreNotDone: notDoneList.more } : {}),
        }
      : {}),
    url: sop ? `${SOPS_HREF}/${sop.slug}` : RUNS_HREF,
  };
}

/**
 * One run item by item, in document order: each task from the snapshot the
 * run pinned, with whether it was done, skipped or never resolved, by whom
 * and when. Without a snapshot only the resolved items can be listed.
 */
export function runItems(run: RunRow, content: string | null, ctx: ShapeContext) {
  const byIndex = new Map((run.sop_run_checks ?? []).map((c) => [c.item_index, c]));
  const line = (index: number, textMd: string, required: boolean, depth: number) => {
    const check = byIndex.get(index);
    const at = check ? easternStamp(check.checked_at) : null;
    return {
      n: index + 1,
      text: plainItem(textMd),
      ...(depth > 0 ? { subItem: true } : {}),
      ...(required ? { required: true } : {}),
      state: check ? (check.skipped ? 'skipped' : 'done') : 'not done',
      ...(check
        ? {
            by: nameOf(check.checked_by, ctx.people),
            at:
              at && at.date !== easternStamp(run.started_at).date
                ? `${at.date} ${at.time}`
                : at?.time,
          }
        : {}),
    };
  };
  if (content !== null) {
    const tasks = parseChecklist(content).tasks;
    if (tasks.length > 0) return tasks.map((t) => line(t.index, t.text, t.required, t.depth));
  }
  return [...byIndex.values()]
    .sort((a, b) => a.item_index - b.item_index)
    .map((c) => line(c.item_index, c.item_text, false, 0));
}

/** Whether a run had anything skipped or left undone. */
export function hasGaps(run: RunRow, now: Date): boolean {
  const checks = run.sop_run_checks ?? [];
  if (checks.some((c) => c.skipped)) return true;
  return runState(run, now) !== 'open' && checks.length < run.task_count;
}

/**
 * The in-memory narrowing the database can't do: the status as the
 * dashboard reads it, the person (anyone who started, ended or checked an
 * item), and runs with gaps. Order is kept (newest first).
 */
export function filterRuns(
  runs: RunRow[],
  opts: { status: RunStatusFilter; people: Set<string> | null; gaps: boolean; now: Date }
): RunRow[] {
  return runs.filter(
    (run) =>
      statusMatches(runState(run, opts.now), opts.status) &&
      (!opts.people || participants(run).some((email) => opts.people?.has(email))) &&
      (!opts.gaps || hasGaps(run, opts.now))
  );
}

// --- Reads ---

const RUN_COLUMNS =
  'id, sop_id, sop_version, task_count, status, started_by, started_at, ended_by, ended_at, sop_run_checks(item_index, item_text, checked_by, checked_at, skipped)';

async function loadSops(db: SupabaseClient): Promise<SopRef[]> {
  const { data, error } = await db.from('sops').select(SOP_COLUMNS).order('title');
  if (error) throw new Error(error.message);
  return (data ?? []) as SopRef[];
}

/** The content each run pinned, keyed by run id; null where no snapshot exists. */
async function loadSnapshots(
  db: SupabaseClient,
  runs: RunRow[]
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (runs.length === 0) return out;
  const sopIds = [...new Set(runs.map((r) => r.sop_id))];
  const versions = [...new Set(runs.map((r) => r.sop_version))];
  const { data, error } = await db
    .from('sop_versions')
    .select('sop_id, version, content_md')
    .in('sop_id', sopIds)
    .in('version', versions);
  const snapshots = new Map<string, string>();
  if (!error) {
    for (const row of (data ?? []) as { sop_id: string; version: number; content_md: string }[]) {
      snapshots.set(`${row.sop_id}:${row.version}`, row.content_md);
    }
  }
  // A version with no snapshot row is the document's current text.
  const missing = runs.filter((r) => !snapshots.has(`${r.sop_id}:${r.sop_version}`));
  const current = new Map<string, { content_md: string; current_version: number }>();
  if (missing.length > 0) {
    const { data: docs } = await db
      .from('sops')
      .select('id, content_md, current_version')
      .in('id', [...new Set(missing.map((r) => r.sop_id))]);
    for (const doc of (docs ?? []) as {
      id: string;
      content_md: string;
      current_version: number;
    }[]) {
      current.set(doc.id, doc);
    }
  }
  for (const run of runs) {
    const snap = snapshots.get(`${run.sop_id}:${run.sop_version}`);
    const doc = current.get(run.sop_id);
    out.set(
      run.id,
      snap ?? (doc && doc.current_version === run.sop_version ? doc.content_md : null)
    );
  }
  return out;
}

/** Start of a studio day, as a UTC instant. */
function dayStartUtc(date: string): string {
  return new Date(easternToUtc(date, '00:00')).toISOString();
}

export async function readChecklistRuns(
  db: SupabaseClient,
  reader: AgentReader,
  input: Record<string, unknown>,
  now: Date = new Date()
): Promise<Record<string, unknown> | ReadError> {
  const today = todayEastern();
  const q = parseRunsInput(input ?? {}, today);
  const selfEmail = normalizeEmail(reader.email);
  const role = await getSopRole(selfEmail || null, reader.access);
  const viewer: SopViewer = { role, email: selfEmail };

  const allSops = await loadSops(db);
  const sopById = new Map(allSops.map((s) => [s.id, s]));

  // One run by id: the whole record, if the document is readable.
  if (q.id) {
    const { data, error } = await db
      .from('sop_runs')
      .select(RUN_COLUMNS)
      .eq('id', q.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const run = data as RunRow | null;
    const sop = run ? sopById.get(run.sop_id) : undefined;
    if (!run || !sop || !canViewSop(viewer, sop)) return { error: 'Run not found', status: 404 };
    const [people, snapshots] = await Promise.all([
      getPeopleNames(participants(run)),
      loadSnapshots(db, [run]),
    ]);
    const ctx: ShapeContext = { sops: sopById, people, selfEmail, now };
    return {
      today,
      url: RUNS_HREF,
      run: {
        ...runSummary(run, ctx),
        itemRecord: runItems(run, snapshots.get(run.id) ?? null, ctx),
      },
    };
  }

  const matched = matchSops(allSops, viewer, q.sop);
  const base = {
    today,
    window: { from: q.from, to: q.to },
    filters: {
      ...(q.sop ? { sop: q.sop } : {}),
      status: q.status,
      ...(q.person ? { person: q.person } : {}),
      ...(q.gaps ? { gaps: true } : {}),
      ...(q.detail ? { detail: true } : {}),
    },
    scope: role === 'admin' ? 'every checklist' : 'the checklists you can read',
    url: RUNS_HREF,
  };
  if (matched.length === 0) {
    const readable = matchSops(allSops, viewer, '');
    return {
      ...base,
      count: 0,
      matched: 0,
      truncated: false,
      runs: [],
      note: q.sop
        ? `No checklist you can read matches "${q.sop}".`
        : 'You cannot read any checklists.',
      ...(q.sop ? { checklists: readable.slice(0, 40).map((s) => s.title) } : {}),
    };
  }

  let peopleFilter: Set<string> | null = null;
  if (q.person) {
    const roster = ((await listStaff()) ?? []) as RosterEntry[];
    const resolved = resolvePersonEmails(roster, q.person, selfEmail);
    if ('error' in resolved) return { error: resolved.error, status: 400 };
    peopleFilter = resolved.emails;
  }

  let query = db
    .from('sop_runs')
    .select(RUN_COLUMNS)
    .gte('started_at', dayStartUtc(q.from))
    .lt('started_at', dayStartUtc(addDays(q.to, 1)))
    .order('started_at', { ascending: false })
    .limit(FETCH_CAP);
  // Narrow on sop_id up front (as the API does) unless every SOP is in play.
  if (matched.length < allSops.length)
    query = query.in(
      'sop_id',
      matched.map((s) => s.id)
    );
  if (q.status === 'completed') query = query.eq('status', 'completed');
  else if (q.status === 'open') query = query.eq('status', 'in_progress');
  else if (q.status === 'unfinished') query = query.in('status', ['abandoned', 'in_progress']);

  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const fetched = (data ?? []) as RunRow[];
  const filtered = filterRuns(fetched, {
    status: q.status,
    people: peopleFilter,
    gaps: q.gaps,
    now,
  });
  // Stale open runs read as left unfinished, as on the dashboard — so they
  // count as finished when naming the items a run never resolved.
  const shown = filtered
    .slice(0, q.limit)
    .map(
      (run): RunRow =>
        run.status === 'in_progress' && runState(run, now) !== 'open'
          ? { ...run, status: 'abandoned' }
          : { ...run }
    );

  const [{ error: uncheckedError }, people, snapshots] = await Promise.all([
    attachUncheckedItems(db as Db, shown),
    getPeopleNames(shown.flatMap(participants)),
    q.detail ? loadSnapshots(db, shown) : Promise.resolve(new Map<string, string | null>()),
  ]);
  if (uncheckedError)
    console.error('pyre-agent checklists: unchecked items lookup failed', uncheckedError);

  const ctx: ShapeContext = { sops: sopById, people, selfEmail, now };
  return {
    ...base,
    count: shown.length,
    matched: filtered.length,
    // More runs exist than were returned: past the limit, or past the fetch cap.
    truncated: filtered.length > shown.length || fetched.length >= FETCH_CAP,
    ...(q.sop ? { checklists: matched.slice(0, 20).map((s) => s.title) } : {}),
    runs: shown.map((run) =>
      q.detail
        ? { ...runSummary(run, ctx), itemRecord: runItems(run, snapshots.get(run.id) ?? null, ctx) }
        : runSummary(run, ctx)
    ),
  };
}

export const checklistRunsRead: AgentRead = {
  canRead: (access) => canViewPage(access, SOPS_HREF),
  noAccess: 'You do not have access to SOPs, so you cannot see checklist runs.',
  read: (db, reader, input) => readChecklistRuns(db, reader, input),
};
