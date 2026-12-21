// Content half of the global search (cmd+K): the SOP documents, the matched
// lines inside them, the shift notes containing a term (in the note or in a
// comment on it the caller may read), and the cards on the
// boards whose title or notes contain it. Pages and boards match on the
// client from the lists it already holds. Anyone with dashboard access may
// call this; what comes back is filtered the way each tool filters its own
// reads — SOPs by the caller's page grant plus per-document access
// (lib/sops/levels), shift notes by the page grant plus the "admins read
// everything, everyone else their own" rule (lib/shift-notes/access), cards
// by the boards the caller may open (lib/boards/access — a single-board
// grant searches that board alone), inventory items by the /admin/inventory
// page grant. A snippet can therefore never show text from something the
// caller could not open on its own page.
//
// Pyre Agent's artifacts (the ones the caller may open, by title) and their
// own routines (by name or request) come back too, for whoever holds the
// Pyre Agent page.
//
//   GET ?q=<term> → { q, sops, notes, tasks, inventory, artifacts, routines }

import type { APIRoute } from 'astro';
import { canViewPage, type PageAccess, SHIFT_NOTES_HREF } from '@/components/admin/adminTools';
import type {
  ArtifactHit,
  InventoryHit,
  NoteHit,
  RoutineHit,
  SearchResponse,
  SopHit,
  TaskHit,
} from '@/lib/admin/globalSearch';
import { requireStaff } from '@/lib/auth/admin';
import { canViewBoardsTool, visibleBoards } from '@/lib/boards/access';
import { loadAllColumns, loadBoards } from '@/lib/boards/store';
import { isFinishedKind } from '@/lib/boards/types';
import {
  type BoardCardRow,
  getDb,
  type ShiftNoteReplyRow,
  type ShiftNoteRow,
  type SopRow,
} from '@/lib/db';
import { normalizeEmail } from '@/lib/email/address';
import { json } from '@/lib/http/route';
import { searchInventory } from '@/lib/inventory/search';
import { INVENTORY_HREF, type InventoryRow } from '@/lib/inventory/types';
import { ARTIFACT_KIND_LABELS } from '@/lib/pyre-agent/artifact-types';
import { listArtifacts } from '@/lib/pyre-agent/artifacts';
import { describeCadence } from '@/lib/pyre-agent/cadence';
import { cadenceOf, type RoutineRow } from '@/lib/pyre-agent/routines';
import { PYRE_AGENT_HREF } from '@/lib/pyre-agent/types';
import { canSeeNote, visibleNotesFilter } from '@/lib/shift-notes/access';
import { matchNote } from '@/lib/shift-notes/search';
import { canViewSop, type SopViewer } from '@/lib/sops/levels';
import { personName } from '@/lib/sops/names';
import { type CategoryRank, sortSops } from '@/lib/sops/order';
import { getPeopleNames } from '@/lib/sops/people';
import { getSopRole } from '@/lib/sops/role';
import {
  countMatches,
  MAX_QUERY_LENGTH,
  MIN_QUERY_LENGTH,
  matchesTerm,
  queryLength,
  searchEntries,
} from '@/lib/sops/search';

// The palette shows a handful of each; anything past this is better found on
// the tool's own page, which has the full list and its own filters.
const MAX_SOPS = 12;
const ENTRIES_PER_SOP = 3;
const MAX_NOTES = 8;
// How many notes to scan, newest first — the same window the log page shows.
// The matching happens here rather than in SQL so it is the one matcher the
// palette, the log's filter, and the highlights all share (spaces and hyphens
// ignored: "breakdown" finds "break down").
const NOTE_SCAN_LIMIT = 500;
// Notes per request when reading their threads (a short id list per query).
const REPLY_CHUNK = 100;
const MAX_TASKS = 10;
// How many cards to scan across the caller's boards, open ones first and
// the most recently touched of those at the top, so a live task always
// outranks a finished one and the cap only ever trims the oldest done pile.
const CARD_SCAN_LIMIT = 1500;
const MAX_INVENTORY = 8;
const MAX_ARTIFACTS = 8;
const MAX_ROUTINES = 6;

/**
 * Pyre Agent artifacts the caller may open, by title: their own (kept, not
 * kept yet, archived) and the ones shared with them — the library's lists.
 */
async function searchArtifacts(db: Db, email: string, q: string): Promise<ArtifactHit[]> {
  try {
    const { mine, unsaved, archived, shared } = await listArtifacts(db, email);
    const own = [...mine, ...unsaved].filter((row) => matchesTerm(row.title, q));
    const theirs = shared.filter((row) => matchesTerm(row.title, q));
    const put = archived.filter((row) => matchesTerm(row.title, q));
    const names = await getPeopleNames([...new Set(theirs.map((row) => row.owner_email))]);
    return [
      ...own.map((row) => ({ row, owner: '' })),
      ...theirs.map((row) => ({ row, owner: personName(row.owner_email, names) })),
      ...put.map((row) => ({ row, owner: '' })),
    ]
      .slice(0, MAX_ARTIFACTS)
      .map(({ row, owner }) => ({
        id: row.id,
        title: row.title,
        kind: ARTIFACT_KIND_LABELS[row.kind] ?? 'Page',
        owner,
        archived: row.archived_at !== null,
      }));
  } catch (error) {
    // One extra group: a failed read drops it rather than the whole search.
    console.error('[search] artifacts read failed:', error);
    return [];
  }
}

/** The caller's own routines (nobody sees anyone else's), by name, then by their request. */
async function searchRoutines(db: Db, email: string, q: string): Promise<RoutineHit[]> {
  const { data, error } = await db
    .from('pyre_agent_routines')
    .select('*')
    .eq('owner_email', email)
    .order('created_at', { ascending: true })
    .limit(50);
  if (error) {
    console.error('[search] routines read failed:', error.message);
    return [];
  }
  const rows = (data ?? []) as RoutineRow[];
  const byName = rows.filter((row) => matchesTerm(row.title, q));
  const byPrompt = rows
    .filter((row) => !byName.includes(row))
    .map((row) => ({ row, entry: searchEntries(row.prompt, q, 1).entries[0] }))
    .filter((hit) => hit.entry);
  return [
    ...byName.map((row) => ({ row, snippet: null })),
    ...byPrompt.map(({ row, entry }) => ({ row, snippet: entry?.text ?? null })),
  ]
    .slice(0, MAX_ROUTINES)
    .map(({ row, snippet }) => ({
      id: row.id,
      title: row.title,
      cadence: describeCadence(cadenceOf(row)),
      snippet,
    }));
}

type Db = NonNullable<ReturnType<typeof getDb>>;

async function searchSops(
  db: Db,
  viewer: SopViewer,
  q: string
): Promise<{ sops: SopHit[]; error?: string }> {
  const [{ data, error }, { data: categories, error: categoriesError }] = await Promise.all([
    db.from('sops').select('*'),
    db.from('sop_categories').select('name, sort_order'),
  ]);
  if (error) return { sops: [], error: error.message };
  if (categoriesError) return { sops: [], error: categoriesError.message };

  const visible = ((data ?? []) as SopRow[]).filter((sop) => canViewSop(viewer, sop));
  const sorted = sortSops(visible, (categories ?? []) as CategoryRank[]);

  const hits: SopHit[] = [];
  for (const sop of sorted) {
    const inContent = searchEntries(sop.content_md, q, ENTRIES_PER_SOP);
    const titleMatches = countMatches(sop.title, q);
    if (inContent.count + titleMatches === 0) continue;
    hits.push({
      id: sop.id,
      slug: sop.slug,
      title: sop.title,
      category: sop.category,
      archived: sop.archived,
      titleMatch: titleMatches > 0,
      matchCount: inContent.count + titleMatches,
      entries: inContent.entries,
    });
  }
  // Live documents before archived ones, library order within each; the
  // palette then lifts title matches above entry matches itself.
  hits.sort((a, b) => Number(a.archived) - Number(b.archived));
  return { sops: hits.slice(0, MAX_SOPS) };
}

async function searchNotes(
  db: Db,
  viewer: { email: string; isAdmin: boolean },
  q: string
): Promise<{ notes: NoteHit[]; error?: string }> {
  let query = db
    .from('shift_notes')
    .select('*')
    .order('note_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(NOTE_SCAN_LIMIT);
  // Same split as /api/admin/shift-notes: the whole log for admins, the
  // shared notes plus your own for everyone else.
  if (!viewer.isAdmin) query = query.or(visibleNotesFilter(viewer.email));

  const { data, error } = await query;
  if (error) return { notes: [], error: error.message };

  const rows = ((data ?? []) as ShiftNoteRow[]).filter((note) => canSeeNote(note, viewer));

  // Each note's comments, so a note is found by its replies too (an answer
  // in the thread is often what someone is looking for). Read in chunks to
  // keep each request's id list short; private comments are dropped for a
  // non-admin by the matcher (canSeeReply).
  const threads = new Map<
    string,
    Pick<ShiftNoteReplyRow, 'body' | 'author_email' | 'is_private' | 'kind'>[]
  >();
  const ids = rows.map((note) => note.id);
  for (let at = 0; at < ids.length; at += REPLY_CHUNK) {
    const { data: replyData, error: replyError } = await db
      .from('shift_note_replies')
      .select('note_id, body, author_email, is_private, kind')
      .eq('kind', 'comment')
      .in('note_id', ids.slice(at, at + REPLY_CHUNK))
      .order('created_at', { ascending: true });
    if (replyError) return { notes: [], error: replyError.message };
    for (const reply of (replyData ?? []) as (Pick<
      ShiftNoteReplyRow,
      'body' | 'author_email' | 'is_private' | 'kind'
    > & { note_id: string })[]) {
      const thread = threads.get(reply.note_id) ?? [];
      thread.push(reply);
      threads.set(reply.note_id, thread);
    }
  }

  const matches: { note: ShiftNoteRow; match: NonNullable<ReturnType<typeof matchNote>> }[] = [];
  for (const note of rows) {
    const match = matchNote(note.body, threads.get(note.id) ?? [], q, viewer);
    if (!match) continue;
    matches.push({ note, match });
    if (matches.length >= MAX_NOTES) break;
  }
  const people = await getPeopleNames(
    matches.flatMap(({ note, match }) =>
      [note.author_email, match.replyAuthor ?? ''].filter(Boolean)
    )
  );

  const notes: NoteHit[] = matches.map(({ note, match }) => ({
    id: note.id,
    note_date: note.note_date,
    author_email: note.author_email,
    author: personName(note.author_email, people),
    snippet: match.snippet,
    ...(match.replyAuthor ? { reply_author: personName(match.replyAuthor, people) } : {}),
  }));
  return { notes };
}

async function searchTasks(
  db: Db,
  access: PageAccess,
  q: string
): Promise<{ tasks: TaskHit[]; error?: string }> {
  let boards: Awaited<ReturnType<typeof loadBoards>>;
  let columns: Awaited<ReturnType<typeof loadAllColumns>>;
  try {
    [boards, columns] = await Promise.all([loadBoards(db), loadAllColumns(db)]);
  } catch (e) {
    return { tasks: [], error: e instanceof Error ? e.message : String(e) };
  }
  const visible = visibleBoards(access, boards);
  if (visible.length === 0) return { tasks: [] };
  const boardById = new Map(visible.map((board) => [board.id, board]));
  const columnById = new Map(columns.map((column) => [column.id, column]));

  const { data, error } = await db
    .from('board_cards')
    .select('*')
    .in('board_id', [...boardById.keys()])
    .order('completed_at', { ascending: false, nullsFirst: true })
    .order('updated_at', { ascending: false })
    .limit(CARD_SCAN_LIMIT);
  if (error) return { tasks: [], error: error.message };

  // Same matcher as the SOPs and notes, so a term finds a card the way it
  // finds a line. Title hits first, then notes hits, each in scan order.
  const titleHits: { card: BoardCardRow; snippet: string | null }[] = [];
  const noteHits: { card: BoardCardRow; snippet: string | null }[] = [];
  for (const card of (data ?? []) as BoardCardRow[]) {
    if (matchesTerm(card.title, q)) {
      titleHits.push({ card, snippet: null });
      continue;
    }
    if (noteHits.length >= MAX_TASKS) continue;
    const [entry] = searchEntries(card.notes_md, q, 1).entries;
    if (entry) noteHits.push({ card, snippet: entry.text });
  }
  const hits = [...titleHits, ...noteHits].slice(0, MAX_TASKS);
  const people = await getPeopleNames(hits.flatMap(({ card }) => card.assignee_emails));

  const tasks: TaskHit[] = [];
  for (const { card, snippet } of hits) {
    const board = boardById.get(card.board_id);
    if (!board) continue;
    const column = columnById.get(card.column_id);
    tasks.push({
      id: card.id,
      title: card.title,
      boardSlug: board.slug,
      boardName: board.name,
      cardNoun: board.card_noun,
      column: column?.label ?? '',
      finished: column ? isFinishedKind(column.kind) : card.completed_at !== null,
      owner: card.assignee_emails.map((assignee) => personName(assignee, people)).join(', '),
      dueDate: card.due_date,
      snippet,
    });
  }
  return { tasks };
}

async function searchInventoryItems(
  db: Db,
  q: string
): Promise<{ inventory: InventoryHit[]; error?: string }> {
  // The list is small (tens of items), so it is read whole and matched with
  // the same matcher as everything else rather than in SQL.
  const { data, error } = await db.from('inventory').select('*');
  // Inventory is one extra group, so a failed read drops only that group
  // (logged) rather than failing the whole search — e.g. while a deploy is
  // live before the migration that adds the table has run.
  if (error) {
    console.error('[search] inventory read failed:', error.message);
    return { inventory: [] };
  }
  const items = ((data ?? []) as InventoryRow[]).map((i) => ({
    ...i,
    in_stock: Number(i.in_stock),
    reorder_at: i.reorder_at == null ? null : Number(i.reorder_at),
  }));
  return { inventory: searchInventory(items, q, { max: MAX_INVENTORY, now: new Date() }) };
}

export const GET: APIRoute = async ({ cookies, url }) => {
  const gate = await requireStaff(cookies);
  if (gate instanceof Response) return gate;

  const q = url.searchParams.get('q')?.trim() ?? '';
  if (queryLength(q) < MIN_QUERY_LENGTH || q.length > MAX_QUERY_LENGTH) {
    return json(
      { error: `q must be between ${MIN_QUERY_LENGTH} and ${MAX_QUERY_LENGTH} characters` },
      400
    );
  }

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const email = normalizeEmail(gate.user.email);
  const canSops = canViewPage(gate.access, '/admin/sops');
  const canNotes = canViewPage(gate.access, SHIFT_NOTES_HREF);
  const canTasks = canViewBoardsTool(gate.access);
  const canInventory = canViewPage(gate.access, INVENTORY_HREF);
  const canAgent = canViewPage(gate.access, PYRE_AGENT_HREF);

  const none = {
    sops: [] as SopHit[],
    notes: [] as NoteHit[],
    tasks: [] as TaskHit[],
    inventory: [] as InventoryHit[],
    error: undefined,
  };
  const [sopResult, noteResult, taskResult, inventoryResult, artifacts, routines] =
    await Promise.all([
      canSops
        ? getSopRole(email, gate.access).then((role) => searchSops(db, { role, email }, q))
        : Promise.resolve(none),
      canNotes
        ? searchNotes(
            db,
            { email: normalizeEmail(gate.user.email), isAdmin: gate.access.isAdmin },
            q
          )
        : Promise.resolve(none),
      canTasks ? searchTasks(db, gate.access, q) : Promise.resolve(none),
      // Editing items is admin-only, so only admins' hits link to the edit form.
      canInventory ? searchInventoryItems(db, q) : Promise.resolve(none),
      canAgent ? searchArtifacts(db, email, q) : Promise.resolve([]),
      canAgent ? searchRoutines(db, email, q) : Promise.resolve([]),
    ]);
  if (sopResult.error) return json({ error: sopResult.error }, 500);
  if (noteResult.error) return json({ error: noteResult.error }, 500);
  if (taskResult.error) return json({ error: taskResult.error }, 500);
  if (inventoryResult.error) return json({ error: inventoryResult.error }, 500);

  const body: SearchResponse = {
    q,
    sops: sopResult.sops,
    notes: noteResult.notes,
    tasks: taskResult.tasks,
    inventory: inventoryResult.inventory,
    artifacts,
    routines,
  };
  return json(body);
};
