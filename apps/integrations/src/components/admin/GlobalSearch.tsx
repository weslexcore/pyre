// Global search for the admin dashboard: cmd+K (ctrl+K elsewhere) or the
// magnifier button in the header opens a palette that finds pages first, then
// boards, the tasks on them, SOP documents, the matched lines inside them,
// and shift notes. Pages match locally from the list AdminLayout hands over
// (already filtered to what this user may open) and boards from the boards
// API; the rest comes from /api/admin/search, which applies each tool's own
// access rules. Results are one keyboard-navigable list — arrows
// move, Enter activates, Escape closes. Navigation rows are real links, so the
// ClientRouter handles the navigation exactly as it does for the menu.
//
// Opening an SOP entry lands on that very match (?q= highlights, &m= picks
// the occurrence); a shift note opens the log filtered to the term, scrolled
// to that note; a task opens its board with the card's drawer already open;
// an inventory item opens its edit form for an admin, its stock sheet for
// everyone else. Anyone who holds the Ask page also gets a gold "Ask a
// question" row first, which opens the Ask page and puts the typed text to
// the knowledge assistant — the semantic search, where the rows below are
// exact. Modal mechanics follow SopPeekModal (backdrop button, Escape,
// full-screen sheet on mobile).
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildItems,
  CREATE_TASK_EVENT,
  GROUP_LABELS,
  isTaskCreationBoard,
  MIN_QUERY_LENGTH,
  queryLength,
  type SearchGroup,
  type SearchItem,
  type SearchResponse,
} from '@/lib/admin/globalSearch';
import type { Assignable } from '@/lib/boards/people';
import { BOARDS_HREF } from '@/lib/boards/types';
import { readError } from '@/lib/client/api';
import { usePresence } from '@/lib/client/usePresence';
import type { BoardRow } from '@/lib/db';
import type { SearchPage } from './adminTools';
import { confirmAction } from './ConfirmDialog';
import { Marked } from './Marked';
import { SearchTaskCreate, type TaskDraftState } from './SearchTaskCreate';
import { ToolIcon } from './ToolIcon';
import { type SheetSwipeOptions, useSheetSwipe } from './useSheetSwipe';

// Quick actions are rendered above these, without a heading.
const GROUP_ORDER: SearchGroup[] = [
  'pages',
  'boards',
  'tasks',
  'inventory',
  'artifacts',
  'routines',
  'sops',
  'entries',
  'notes',
];

// One brand color per group heading (text, underline, and dot), so where one
// group ends and the next begins reads at a glance even in a long list; the
// rows themselves stay neutral. Pages take the red the nav uses for "where
// you are"; boards take sage and the tasks on them a step dimmer; the two
// SOP groups share gold (the library's own accent), the entries a step
// dimmer; shift notes take sage; inventory items take creme, the stock
// screen's own neutral.
const GROUP_STYLE: Record<SearchGroup, { heading: string; badge: string }> = {
  pages: {
    heading: 'text-[var(--pyre-red)] border-[var(--pyre-red)]/40',
    badge: 'bg-[var(--pyre-red)]',
  },
  boards: {
    heading: 'text-[var(--pyre-sage)] border-[var(--pyre-sage)]/40',
    badge: 'bg-[var(--pyre-sage)]',
  },
  tasks: {
    heading: 'text-[var(--pyre-sage)]/80 border-[var(--pyre-sage)]/30',
    badge: 'bg-[var(--pyre-sage)]/60',
  },
  inventory: {
    heading: 'text-[var(--pyre-creme)]/80 border-[var(--pyre-creme)]/30',
    badge: 'bg-[var(--pyre-creme)]/70',
  },
  artifacts: {
    heading: 'text-sky-300 border-sky-300/40',
    badge: 'bg-sky-300',
  },
  routines: {
    heading: 'text-sky-300/80 border-sky-300/30',
    badge: 'bg-sky-300/60',
  },
  sops: {
    heading: 'text-[var(--pyre-gold)] border-[var(--pyre-gold)]/40',
    badge: 'bg-[var(--pyre-gold)]',
  },
  entries: {
    heading: 'text-[var(--pyre-gold)]/80 border-[var(--pyre-gold)]/30',
    badge: 'bg-[var(--pyre-gold)]/60',
  },
  notes: {
    heading: 'text-[var(--pyre-sage)] border-[var(--pyre-sage)]/40',
    badge: 'bg-[var(--pyre-sage)]',
  },
  // Never a heading: the Ask row is drawn on its own, in gold, at the top.
  ask: { heading: '', badge: '' },
  create: { heading: '', badge: '' },
};

/** The "Ask Pyre Agent" row: gold, headingless, first in the list. */
function AskRow({
  item,
  index,
  active,
  onSelect,
  onOpen,
}: {
  item: SearchItem;
  index: number;
  active: boolean;
  onSelect: (index: number) => void;
  onOpen: () => void;
}) {
  return (
    <a
      id={optionId(index)}
      href={item.href}
      data-index={index}
      data-astro-prefetch="tap"
      role="option"
      aria-selected={active}
      onMouseEnter={() => onSelect(index)}
      onClick={onOpen}
      className={`mb-2 flex items-center gap-3 rounded border px-3 py-2.5 transition-colors ${
        active
          ? 'border-[var(--pyre-gold)] bg-[var(--pyre-gold)]/20'
          : 'border-[var(--pyre-gold)]/50 bg-[var(--pyre-gold)]/10 hover:border-[var(--pyre-gold)]'
      }`}
    >
      <ToolIcon href={item.href} className="h-4 w-4 shrink-0 text-[var(--pyre-gold)]" />
      <span className="min-w-0 text-sm font-semibold text-[var(--pyre-gold)]">{item.title}</span>
      <span className="ml-auto shrink-0 font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]/70">
        {item.hint} →
      </span>
    </a>
  );
}
const LIST_ID = 'global-search-list';

function optionId(index: number): string {
  return `global-search-option-${index}`;
}

function SearchIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <circle cx="7.5" cy="7.5" r="5.5" stroke="currentColor" strokeWidth="2" />
      <path d="M12 12l4.5 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/** The rows of the palette, grouped under headings, with one flat index. */
export function SearchResults({
  items,
  term,
  selected,
  onSelect,
  onOpen,
  onCreate,
}: {
  onCreate?: () => void;
  items: SearchItem[];
  term: string;
  selected: number;
  onSelect: (index: number) => void;
  onOpen: () => void;
}) {
  const createIndex = items.findIndex((item) => item.group === 'create');
  const askIndex = items.findIndex((item) => item.group === 'ask');
  return (
    <>
      {createIndex !== -1 && (
        <button
          type="button"
          id={optionId(createIndex)}
          data-index={createIndex}
          role="option"
          aria-selected={selected === createIndex}
          onMouseEnter={() => onSelect(createIndex)}
          onClick={onCreate}
          className={`mb-2 block w-full rounded border border-[var(--pyre-sage)]/40 px-3 py-2.5 text-left text-sm font-semibold text-[var(--pyre-sage)] ${selected === createIndex ? 'bg-[var(--pyre-sage)]/20' : 'hover:bg-white/5'}`}
        >
          + {items[createIndex].title}
        </button>
      )}
      {askIndex !== -1 && (
        <AskRow
          item={items[askIndex]}
          index={askIndex}
          active={askIndex === selected}
          onSelect={onSelect}
          onOpen={onOpen}
        />
      )}
      {GROUP_ORDER.map((group) => {
        const rows = items
          .map((item, index) => ({ item, index }))
          .filter(({ item }) => item.group === group);
        if (rows.length === 0) return null;
        const style = GROUP_STYLE[group];
        return (
          <section key={group} className="mt-4 first:mt-0" aria-label={GROUP_LABELS[group]}>
            <h3
              className={`mb-1 flex items-center gap-2 border-b px-2 pb-1 font-mono text-[10px] font-bold uppercase tracking-wide ${style.heading}`}
            >
              <span
                className={`inline-block h-2 w-2 rounded-full ${style.badge}`}
                aria-hidden="true"
              />
              {GROUP_LABELS[group]}
              <span className="font-normal opacity-60">{rows.length}</span>
            </h3>
            <ul className="space-y-0.5">
              {rows.map(({ item, index }) => {
                const active = index === selected;
                return (
                  <li key={item.key}>
                    <a
                      id={optionId(index)}
                      href={item.href}
                      data-index={index}
                      data-astro-prefetch="tap"
                      role="option"
                      aria-selected={active}
                      onMouseEnter={() => onSelect(index)}
                      onClick={onOpen}
                      className={`flex items-start gap-3 rounded px-2 py-2 transition-colors ${
                        active ? 'bg-white/10' : 'hover:bg-white/5'
                      }`}
                    >
                      <ToolIcon
                        href={item.href}
                        className="mt-0.5 h-4 w-4 shrink-0 text-[var(--pyre-gold)]"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span
                            className={`text-sm font-semibold ${
                              active ? 'text-white' : 'text-[var(--pyre-creme)]'
                            }`}
                          >
                            {group === 'entries' || group === 'notes' || group === 'ask' ? (
                              item.title
                            ) : (
                              <Marked text={item.title} term={term} />
                            )}
                          </span>
                          <span className="font-mono text-[10px] uppercase tracking-wide text-white/40">
                            {item.hint}
                            {item.meta ? ` · ${item.meta}` : ''}
                          </span>
                        </div>
                        {item.snippet && (
                          <p className="mt-0.5 line-clamp-2 text-xs text-white/60">
                            <Marked text={item.snippet} term={term} />
                          </p>
                        )}
                      </div>
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </>
  );
}

export function GlobalSearch({ pages }: { pages: SearchPage[] }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [boards, setBoards] = useState<BoardRow[]>([]);
  // The staff roster, handed only to whoever holds the whole boards tool.
  const [owners, setOwners] = useState<Assignable[]>([]);
  const [server, setServer] = useState<SearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const createRef = useRef<HTMLFormElement>(null);
  const draftRef = useRef<TaskDraftState>('clean');
  const asking = useRef(false);

  const close = () => {
    setOpen(false);
    setCreating(false);
  };

  // Whether the palette may close: a task half written is asked about, and
  // one being saved is waited for. While the question is up, every other way
  // of closing (its own Escape included) is left to it.
  const mayClose = async (): Promise<boolean> => {
    if (asking.current || draftRef.current === 'saving') return false;
    if (draftRef.current === 'clean') return true;
    asking.current = true;
    try {
      return await confirmAction({
        title: 'Discard this task?',
        body: 'It has not been created yet.',
        confirmLabel: 'Discard',
        danger: true,
      });
    } finally {
      asking.current = false;
    }
  };
  const requestClose = async () => {
    if (await mayClose()) close();
  };
  // The document listeners are bound once; they call the latest of these.
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;
  const openRef = useRef(open);
  openRef.current = open;

  const { mounted, closing } = usePresence(open);

  const term = query.trim();
  const contentSearch = queryLength(term) >= MIN_QUERY_LENGTH;

  // cmd+K / ctrl+K anywhere on the page toggles the palette. The island is
  // remounted on every ClientRouter navigation, so the listener is always
  // bound to the current document.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (openRef.current) void requestCloseRef.current();
        else setOpen(true);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  // A page's own New task button opens the palette on the create form.
  useEffect(() => {
    const onCreateTask = () => {
      setQuery('');
      setCreating(true);
      setOpen(true);
    };
    window.addEventListener(CREATE_TASK_EVENT, onCreateTask);
    return () => window.removeEventListener(CREATE_TASK_EVENT, onCreateTask);
  }, []);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') void requestCloseRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  // Debounced content search. Stale results stay on screen until the next
  // response lands, so the list doesn't blink between keystrokes; an aborted
  // request never writes.
  // Closing leaves the results alone, so the list doesn't change under the
  // palette while it fades out.
  useEffect(() => {
    if (!open) return;
    if (creating || !contentSearch) {
      setServer(null);
      setSearching(false);
      setError(null);
      return;
    }
    setSearching(true);
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/admin/search?q=${encodeURIComponent(term)}`, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) throw new Error(await readError(res));
        const body = (await res.json()) as SearchResponse;
        setServer(body);
        setError(null);
      } catch (e) {
        if (controller.signal.aborted) return;
        setError(e instanceof Error ? e.message : 'Search failed');
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, creating, contentSearch, term]);

  // Load searchable boards through the API's per-board permission filter.
  // Only active task boards enable creation; pipelines are searchable too.
  useEffect(() => {
    if (!open) return;
    setBoards([]);
    setOwners([]);
    if (!pages.some((page) => page.href === BOARDS_HREF)) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch('/api/admin/boards', { signal: controller.signal });
        if (!res.ok) return;
        const data = (await res.json()) as { boards: BoardRow[]; owners?: Assignable[] };
        if (controller.signal.aborted) return;
        setBoards(data.boards);
        setOwners(data.owners ?? []);
      } catch {
        // No verified task access: keep the action hidden.
      }
    })();
    return () => controller.abort();
  }, [open, pages]);

  const items = useMemo(
    () => buildItems(pages, server, query, boards),
    [pages, server, query, boards]
  );

  // A new query starts the cursor back at the top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the reset is keyed on the query on purpose
  useEffect(() => setSelected(0), [term]);

  // Clamp when results shrink under the cursor.
  const cursor = items.length === 0 ? 0 : Math.min(selected, items.length - 1);

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${cursor}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (items.length > 0) setSelected((cursor + 1) % items.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (items.length > 0) setSelected((cursor - 1 + items.length) % items.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      // Clicking the real link hands the navigation to the ClientRouter
      // (and its prefetch), the same as a pointer would.
      listRef.current?.querySelector<HTMLElement>(`[data-index="${cursor}"]`)?.click();
    }
  };

  // What to say under the input when there are no rows to show (the Ask row
  // doesn't count — it is the offer that stands when nothing matched).
  const matched = items.filter((item) => item.group !== 'ask' && item.group !== 'create').length;
  const status = !contentSearch
    ? term
      ? `Keep typing — ${MIN_QUERY_LENGTH} characters searches tasks, inventory, artifacts, routines, SOPs, and shift notes too.`
      : null
    : error
      ? error
      : searching && server === null
        ? 'Searching…'
        : matched === 0
          ? `No matches for “${term}”.`
          : null;

  return (
    <>
      <button
        type="button"
        aria-label="Search"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Search (cmd+K)"
        onClick={() => setOpen(true)}
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-white/20 text-[var(--pyre-creme)] transition-colors hover:border-white/40 hover:bg-white/10"
      >
        <SearchIcon />
      </button>

      {mounted && (
        <div
          inert={closing}
          className="fixed inset-0 z-50 flex items-start justify-center sm:p-4 sm:pt-[12vh]"
        >
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close search"
            onClick={() => void requestClose()}
            className={`absolute inset-0 h-full w-full cursor-default bg-black/70 transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none ${closing ? 'opacity-0' : ''}`}
          />
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label="Search"
            className={`relative flex h-full w-full max-w-xl flex-col bg-[var(--pyre-black)] shadow-xl transition duration-150 ease-out starting:translate-y-2 starting:scale-[0.98] starting:opacity-0 motion-reduce:transition-none sm:h-auto sm:max-h-[70vh] sm:rounded-lg sm:border sm:border-white/15 ${closing ? 'translate-y-2 scale-[0.98] opacity-0' : ''}`}
          >
            {/* On a phone, pulling the panel down closes it, the way the task
                card sheet does: from the header any time, from the results
                or the create form once they are scrolled to the top. A task
                half written is asked about first, and comes back if kept. */}
            <SheetSwipe
              panelRef={panelRef}
              scrollerRef={creating ? createRef : listRef}
              enabled={open && !closing}
              requestClose={mayClose}
              onClosed={close}
            />
            <div
              aria-hidden="true"
              className="touch-only mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-white/25 sm:hidden"
            />
            {creating ? (
              <SearchTaskCreate
                boards={boards.filter(isTaskCreationBoard)}
                owners={owners}
                initialTitle={term}
                scrollerRef={createRef}
                draftRef={draftRef}
                onClose={() => void requestClose()}
                onBack={() => {
                  setCreating(false);
                  requestAnimationFrame(() => inputRef.current?.focus());
                }}
              />
            ) : (
              <>
                <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2">
                  <span className="shrink-0 text-white/40">
                    <SearchIcon />
                  </span>
                  <input
                    ref={inputRef}
                    type="text"
                    role="combobox"
                    aria-expanded="true"
                    aria-controls={LIST_ID}
                    aria-activedescendant={items.length > 0 ? optionId(cursor) : undefined}
                    aria-autocomplete="list"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="Search pages, boards, tasks, artifacts, routines, SOPs, and notes…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={onInputKeyDown}
                    className="min-w-0 flex-1 bg-transparent py-2 text-base text-[var(--pyre-creme)] placeholder-white/30 focus:outline-none sm:text-sm"
                  />
                  {searching && contentSearch && (
                    <span className="hidden shrink-0 font-mono text-[10px] uppercase tracking-wide text-white/40 sm:inline">
                      searching
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={close}
                    className="shrink-0 rounded border border-white/20 px-2 py-1 font-mono text-[10px] uppercase tracking-wide text-white/60 transition-colors hover:border-white/40 hover:text-white"
                  >
                    <span className="sm:hidden">Close</span>
                    <span className="hidden sm:inline">esc</span>
                  </button>
                </div>

                <div
                  ref={listRef}
                  id={LIST_ID}
                  role="listbox"
                  aria-label="Search results"
                  className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2"
                >
                  {status && <p className="px-2 py-3 text-sm text-white/60">{status}</p>}
                  <SearchResults
                    items={items}
                    term={term}
                    selected={cursor}
                    onSelect={setSelected}
                    onOpen={close}
                    onCreate={() => setCreating(true)}
                  />
                </div>

                <div className="hidden shrink-0 gap-4 border-t border-white/10 px-4 py-2 font-mono text-[10px] uppercase tracking-wide text-white/40 sm:flex">
                  <span>↑ ↓ move</span>
                  <span>↵ open</span>
                  <span>esc close</span>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Runs the sheet's pull-to-close. The panel only exists while the palette is
 * open, so the hook lives in a child rendered inside it: its effect then runs
 * once the panel is in the DOM, and its listeners go when the panel does.
 */
function SheetSwipe({
  panelRef,
  ...options
}: SheetSwipeOptions & { panelRef: React.RefObject<HTMLDivElement | null> }) {
  useSheetSwipe(panelRef, options);
  return null;
}
