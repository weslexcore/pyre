// The global search (cmd+K on desktop, the magnifier in the header on every
// screen): what the palette matches locally, what it asks the server for, and
// how the two are ranked into one keyboard-navigable list. Pages match on the
// client — the palette already holds the list of pages this user may open —
// and land first; tasks on the boards, SOP documents, entries inside them,
// and shift notes come from /api/admin/search, which filters by the same
// access rules the individual tools use. Client-bundle-safe.

import type { SearchPage } from '@/components/admin/adminTools';
import type { BoardRow } from '@/lib/db';
import { formatQuantity } from '@/lib/inventory/rules';
import { INVENTORY_HREF } from '@/lib/inventory/types';
import { MIN_QUERY_LENGTH, matchesTerm, queryLength } from '@/lib/sops/search';

export { MIN_QUERY_LENGTH, queryLength };

/** One SOP document the server matched, with the entries inside it. */
export interface SopHit {
  id: string;
  slug: string;
  title: string;
  category: string;
  archived: boolean;
  titleMatch: boolean;
  matchCount: number;
  entries: { text: string; ordinal: number }[];
}

/** One shift note the server matched. */
export interface NoteHit {
  id: string;
  note_date: string;
  author_email: string;
  /** Roster name for the author, resolved server-side. */
  author: string;
  snippet: string;
  /** Roster name of whoever wrote the reply the term was found in; absent when the note matched. */
  reply_author?: string;
}

/** One card on a board the server matched — a task, or a lead on a pipeline. */
export interface TaskHit {
  id: string;
  title: string;
  boardSlug: string;
  boardName: string;
  /** What the board calls a card — 'task', 'lead'. */
  cardNoun: string;
  /** The column the card sits in, as the board labels it. */
  column: string;
  /** Finished, well or badly — an open card is what a search most wants. */
  finished: boolean;
  /** Roster name for the owner, resolved server-side; '' when unassigned. */
  owner: string;
  /** YYYY-MM-DD, when set. */
  dueDate: string | null;
  /** The matched line of the notes, when the term is in the notes and not the title. */
  snippet: string | null;
}

/** /api/admin/search's response. */
/** One inventory item the server matched by name, vendor, or category. */
export interface InventoryHit {
  id: string;
  name: string;
  /** '' when none is set. */
  vendor: string;
  /** '' when none is set. */
  category: string;
  inStock: number;
  /** At or below its re-order level. */
  low: boolean;
  /** Due for a count. */
  due: boolean;
}

/** One Pyre Agent artifact the person may open, matched by its title. */
export interface ArtifactHit {
  id: string;
  title: string;
  /** 'Dashboard', 'Document', 'Page'. */
  kind: string;
  /** Whose it is, for one shared with them; '' for their own. */
  owner: string;
  archived: boolean;
}

/** One of the person's own Pyre Agent routines, matched by its name or its request. */
export interface RoutineHit {
  id: string;
  title: string;
  /** "Mondays at 8am", "Not scheduled: …". */
  cadence: string;
  /** The matched line of the request, when the name did not match. */
  snippet: string | null;
}

export interface SearchResponse {
  q: string;
  sops: SopHit[];
  notes: NoteHit[];
  tasks: TaskHit[];
  inventory: InventoryHit[];
  /** Absent from a server older than these groups. */
  artifacts?: ArtifactHit[];
  routines?: RoutineHit[];
}

export type SearchGroup =
  | 'pages'
  | 'boards'
  | 'tasks'
  | 'inventory'
  | 'artifacts'
  | 'routines'
  | 'sops'
  | 'entries'
  | 'notes'
  | 'ask'
  | 'create';

export const GROUP_LABELS: Record<SearchGroup, string> = {
  pages: 'Pages',
  boards: 'Boards',
  tasks: 'Tasks',
  inventory: 'Inventory',
  artifacts: 'Artifacts',
  routines: 'Routines',
  sops: 'SOPs',
  entries: 'In SOPs',
  notes: 'Shift notes',
  ask: 'Ask',
  create: 'Create',
};

/** The Ask page's href; holding it is what puts the "Ask Pyre Agent" row in the palette. */
export const ASK_HREF = '/admin/ask';

/** One row of the palette, whatever it came from. */
export interface SearchItem {
  /** Stable across re-renders so the selected row survives a refetch. */
  key: string;
  group: SearchGroup;
  href: string;
  /** Main line, highlighted where the term appears. */
  title: string;
  /** Where it lives — section, parent tool, SOP category, note author. */
  hint: string;
  /** Second line for entries and notes: the matched text, highlighted. */
  snippet?: string;
  /** Third line of context (archived flag, match count). */
  meta?: string;
}

/**
 * Pages whose title, alias, or description contains the query, best match
 * first: a title that starts with the term, then a title containing it, then
 * an alias, then the description. Ties keep the registry order, which is the
 * dashboard's.
 */
export function matchPages(pages: SearchPage[], query: string): SearchPage[] {
  const q = query.trim();
  if (!queryLength(q)) return [];
  // Same matcher as the content search, so "cold-plunge" finds the water log
  // exactly as it finds the SOP line.
  const ranked: { page: SearchPage; rank: number }[] = [];
  for (const page of pages) {
    const title = page.title.toLowerCase();
    let rank: number;
    if (title.startsWith(q.toLowerCase())) rank = 0;
    else if (matchesTerm(page.title, q)) rank = 1;
    else if (page.keywords.some((keyword) => matchesTerm(keyword, q))) rank = 2;
    else if (page.description && matchesTerm(page.description, q)) rank = 3;
    else continue;
    ranked.push({ page, rank });
  }
  // Stable sort: equal ranks stay in registry order.
  return ranked.sort((a, b) => a.rank - b.rank).map((entry) => entry.page);
}

/** Link to an SOP with the term highlighted, landing on match `ordinal`. */
export function sopEntryHref(slug: string, term: string, ordinal?: number): string {
  const params = new URLSearchParams({ q: term });
  if (ordinal !== undefined && ordinal > 0) params.set('m', String(ordinal));
  return `/admin/sops/${slug}?${params}`;
}

/** Link to the shift-note log filtered to the term, scrolled to one note. */
export function noteHref(id: string, term: string): string {
  return `/admin/shift-notes?${new URLSearchParams({ q: term })}#note-${id}`;
}

/** Link to a board, landing with that card's drawer open (BoardView reads #card-). */
export function taskHref(boardSlug: string, cardId: string): string {
  return `/admin/boards/${boardSlug}#card-${cardId}`;
}

/** Link to one inventory item: the list, scrolled to its row (the island reads ?item=). */
export function inventoryHref(itemId: string): string {
  return `${INVENTORY_HREF}?${new URLSearchParams({ item: itemId })}`;
}

/** Link to one artifact's own page. */
export function artifactSearchHref(id: string): string {
  return `/admin/ask/artifacts/${id}`;
}

/** Link to one routine on the routines page, scrolled to and ringed (AgentRoutines reads the hash). */
export function routineHref(id: string): string {
  return `/admin/ask/routines#routine-${id}`;
}

/** Link to the Ask page that asks `term` on arrival (SopAsk reads ?q=). */
export function askHref(term: string): string {
  return `${ASK_HREF}?${new URLSearchParams({ q: term })}`;
}

/**
 * The palette's first row, for anyone who holds the Ask page: hand the typed
 * text to Pyre Agent as a question. Exact matching is what the
 * rows below do; this is the semantic search — and the way to a real answer
 * when nothing below matched.
 */
export function askItem(pages: SearchPage[], term: string): SearchItem | null {
  if (!term || !pages.some((page) => page.href === ASK_HREF)) return null;
  return {
    key: 'ask',
    group: 'ask',
    href: askHref(term),
    title: `Ask Pyre Agent: “${term}”`,
    hint: 'Assistant',
  };
}

/**
 * The palette's rows in display order: the "Ask Pyre Agent" row for anyone
 * who holds the Ask page, then pages (matched locally), then boards, then the
 * cards on them the server matched, then inventory items, then SOP documents
 * whose title matched,
 * then the matched entries inside every SOP the server returned, then shift
 * notes. A document that matched only in its body doesn't get a document row
 * of its own — its entries are the more useful thing to land on, and they
 * name the document.
 */
export function buildItems(
  pages: SearchPage[],
  server: SearchResponse | null,
  query: string,
  boards: BoardRow[] = []
): SearchItem[] {
  const term = query.trim();
  // Nothing typed yet: the palette doubles as a jump list of every page.
  const matched = term ? matchPages(pages, term) : pages;
  const ask = askItem(pages, term);
  const items: SearchItem[] = ask ? [ask] : [];
  if (boards.some(isTaskCreationBoard)) {
    items.unshift({
      key: 'create-task',
      group: 'create',
      href: '/admin/boards/tasks',
      title: term ? `Create task: “${term}”` : 'Create task',
      hint: 'Choose a board and save',
    });
  }
  const boardPages: SearchPage[] = boards.map((board) => ({
    href: `/admin/boards/${board.slug}`,
    title: board.name,
    description: board.description,
    keywords: [board.slug],
    hint: board.archived ? 'Archived board' : 'Board',
  }));
  const matchedBoards = term ? matchPages(boardPages, term) : boardPages;
  const boardHrefs = new Set(matchedBoards.map((board) => board.href));
  for (const page of matched) {
    if (boardHrefs.has(page.href)) continue;
    items.push({
      key: `page:${page.href}`,
      group: 'pages',
      href: page.href,
      title: page.title,
      hint: page.hint,
    });
  }
  for (const board of matchedBoards) {
    items.push({
      key: `board:${board.href}`,
      group: 'boards',
      href: board.href,
      title: board.title,
      hint: board.hint,
      snippet: board.description || undefined,
    });
  }
  if (!server || !term) return items;

  for (const task of server.tasks) {
    const where = [task.boardName, task.column];
    const meta = [
      task.owner,
      task.dueDate ? `due ${task.dueDate}` : '',
      task.finished ? 'finished' : '',
    ].filter(Boolean);
    items.push({
      key: `task:${task.id}`,
      group: 'tasks',
      href: taskHref(task.boardSlug, task.id),
      title: task.title,
      hint: where.join(' · '),
      snippet: task.snippet ?? undefined,
      meta: meta.length > 0 ? meta.join(' · ') : undefined,
    });
  }
  for (const item of server.inventory) {
    items.push({
      key: `inventory:${item.id}`,
      group: 'inventory',
      href: inventoryHref(item.id),
      title: item.name,
      hint: [item.category, item.vendor].filter(Boolean).join(' · '),
      meta: [`${formatQuantity(item.inStock)} in stock`, item.low && 'low', item.due && 'count due']
        .filter(Boolean)
        .join(' · '),
    });
  }
  for (const artifact of server.artifacts ?? []) {
    items.push({
      key: `artifact:${artifact.id}`,
      group: 'artifacts',
      href: artifactSearchHref(artifact.id),
      title: artifact.title,
      hint: [artifact.kind, artifact.owner ? `by ${artifact.owner}` : '']
        .filter(Boolean)
        .join(' · '),
      meta: artifact.archived ? 'archived' : undefined,
    });
  }
  for (const routine of server.routines ?? []) {
    items.push({
      key: `routine:${routine.id}`,
      group: 'routines',
      href: routineHref(routine.id),
      title: routine.title,
      hint: routine.cadence,
      snippet: routine.snippet ?? undefined,
    });
  }
  for (const sop of server.sops) {
    if (!sop.titleMatch) continue;
    items.push({
      key: `sop:${sop.id}`,
      group: 'sops',
      href: sopEntryHref(sop.slug, term),
      title: sop.title,
      hint: sop.category,
      meta: sop.archived ? 'archived' : undefined,
    });
  }
  for (const sop of server.sops) {
    for (const entry of sop.entries) {
      items.push({
        key: `entry:${sop.id}:${entry.ordinal}`,
        group: 'entries',
        href: sopEntryHref(sop.slug, term, entry.ordinal),
        title: sop.title,
        hint: sop.category,
        snippet: entry.text,
        meta: sop.archived ? 'archived' : undefined,
      });
    }
  }
  for (const note of server.notes) {
    items.push({
      key: `note:${note.id}`,
      group: 'notes',
      href: noteHref(note.id, term),
      title: note.author,
      hint: note.note_date,
      snippet: note.snippet,
      meta: note.reply_author ? `in a reply by ${note.reply_author}` : undefined,
    });
  }
  return items;
}

/** Task capture is available only on active boards that contribute to All Tasks. */
export function isTaskCreationBoard(
  board: Pick<BoardRow, 'archived' | 'include_in_all_tasks'>
): boolean {
  return !board.archived && board.include_in_all_tasks;
}

/**
 * Opens the palette straight on its Create task form. Pages that offer their
 * own New task button (the boards index) dispatch it on window, so they reuse
 * the palette's form instead of carrying one of their own.
 */
export const CREATE_TASK_EVENT = 'admin:create-task';
