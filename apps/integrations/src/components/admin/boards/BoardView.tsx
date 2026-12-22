// One board (/admin/boards/<slug>): the goal it serves on top, its columns
// side by side on a desk and stacked on a phone below, with a quick-add
// between them.
//
// This is the same island whether the board is the founders' task list or
// the rental pipeline — the columns, the fields, the noun, and the goal come
// from the board row, so a new pipeline needs no code. What a viewer may do
// is the server's answer: holding `board:rentals` works the cards and
// measures the KPIs here and nothing else, and `canManage` (the whole
// /admin/boards grant) is what unlocks renaming columns, the goal's
// definition, and the settings panel.
//
// A card moves by being dragged onto a column (dnd.tsx), or from the Column
// field in its drawer. Either way the move is applied to the page at once
// and confirmed by the server response; a refused move snaps back with the
// API's message.
//
// The same page also draws the board as a month (?view=calendar), because
// the bundle already holds everything a calendar needs — the cards, the
// fields that say which dates are events, and the board's own due-date
// switch. Keeping it here rather than on /admin/boards/<slug>/calendar means
// no second round trip, the search and owner filters narrow both views, and
// clicking a day opens the drawer that is already mounted.
//
// Saved views (?view=<id>) are the same idea again: the board's cards
// grouped by a date, a person, or a field (GroupedView), filtered by the same
// search and owner, opening the same drawer. Anyone on the board can make
// one, and everyone on the board sees it.

import { todayEastern } from '@pyre/schedule-core';
import { useMemo, useRef, useState } from 'react';
import {
  BoardIcon,
  CalendarIcon,
  EditIcon,
  FormIcon,
  PlusIcon,
} from '@/components/admin/ChatIcons';
import { IconTip } from '@/components/admin/IconTip';
import { buttonClass } from '@/components/admin/ui';
import { cardsByColumn, columnPatch, defaultColumn } from '@/lib/boards/cards';
import { appendColumn, type renameColumn } from '@/lib/boards/columns';
import { formBuilderHref } from '@/lib/boards/forms';
import { type LinkSummary, summariesById } from '@/lib/boards/links';
import type { Assignable } from '@/lib/boards/people';
import { announceBoardChange, boardTopic } from '@/lib/boards/realtime';
import { planDrop, sortOrdersFor } from '@/lib/boards/reorder';
import { cardMatches, searchTerms } from '@/lib/boards/search';
import type { LinkedSop } from '@/lib/boards/sops';
import { BOARD_LIMITS, BOARDS_HREF } from '@/lib/boards/types';
import { newViewDefaults } from '@/lib/boards/views';
import { sendJson } from '@/lib/client/api';
import { invalidateJson, useCachedJson } from '@/lib/client/cachedJson';
import { useLoadingBar } from '@/lib/client/loadingBar';
import { isTempId, optimistic, rowKey, settleRow, tempId } from '@/lib/client/optimistic';
import { useBroadcastTopic } from '@/lib/client/realtime';
import type {
  BoardCardRow,
  BoardColumnRow,
  BoardFieldRow,
  BoardRow,
  BoardViewRow,
  GoalKpiRow,
  GoalRow,
} from '@/lib/db';
import type { PeopleNames } from '@/lib/sops/names';
import { BackLink } from '../BackLink';
import { Confetti } from '../Confetti';
import { confirmAction } from '../ConfirmDialog';
import { ActivityFeed } from '../goals/ActivityFeed';
import { cardClass, QuietChip, selectBaseClass } from '../goalsUi';
import { pillClass } from '../scheduleUi';
import { BoardCalendar, boardHasCalendar } from './BoardCalendar';
import { BoardGoal } from './BoardGoal';
import { BoardSettings, type BoardSettingsHandle } from './BoardSettings';
import { CardDrawer } from './CardDrawer';
import { CardRow, type CardRowSwipe } from './CardRow';
import { AddColumn, ColumnHeader } from './ColumnHeader';
import {
  boardCollisions,
  DndContext,
  type DragEndEvent,
  DraggableCard,
  DragOverlay,
  type DragStartEvent,
  DroppableColumn,
  SortableColumn,
  useBoardSensors,
} from './dnd';
import { GroupedView } from './GroupedView';
import { namesAsOwners } from './owners';
import { QuickAdd } from './QuickAdd';
import { SearchField } from './SearchField';
import { useCardDeepLink } from './useCardDeepLink';
import { useOptimisticCardSave } from './useOptimisticCardSave';
import { ViewEditor } from './ViewEditor';

interface BundleResponse {
  board: BoardRow;
  columns: BoardColumnRow[];
  fields: BoardFieldRow[];
  cards: BoardCardRow[];
  goal: GoalRow | null;
  kpis: GoalKpiRow[];
  unattachedGoals?: GoalRow[];
  people?: PeopleNames;
  owners?: Assignable[];
  canManage?: boolean;
  canWorkGoal?: boolean;
  today?: string;
  /** The linked SOPs this viewer may open. */
  sops?: LinkedSop[];
  /** Every card the link fields name, for chips and search. */
  linkSummaries?: LinkSummary[];
  /** Who is looking, for a checklist tap's stamp before the server's arrives. */
  viewerEmail?: string;
  /** The board's saved views, in switcher order. */
  views?: BoardViewRow[];
  error?: string;
}

/** The board, its calendar, or a saved view's id. */
type ViewMode = string;

/**
 * Which view a link asked for. Read once at module scope, the way
 * ScheduleBoard reads its own deep-link params: SSR sees no window and falls
 * back to the board, and the loading placeholder is the same either way, so
 * hydration stays clean.
 */
const initialView: ViewMode = (() => {
  if (typeof window === 'undefined') return 'board';
  return new URLSearchParams(window.location.search).get('view') || 'board';
})();

/** A board's one read; lib/client/pageData warms it when a link here is hovered. */
function bundleUrl(slug: string): string {
  return `/api/admin/board-cards?board=${encodeURIComponent(slug)}`;
}

/**
 * Other pages that tally or list this board's cards. Written through after a
 * card is made or deleted here, so the index's open counts and All Tasks are
 * not stale when the person goes there next.
 */
function invalidateCardReaders() {
  invalidateJson('/api/admin/boards');
  invalidateJson('/api/admin/all-tasks');
  invalidateJson('/api/admin/goals');
}

export function BoardView({ slug }: { slug: string }) {
  const [view, setView] = useState<ViewMode>(initialView);
  // Cached across navigations: coming back to a board paints it at once and
  // revalidates behind; a warmed entry skips even that.
  const {
    data: bundle,
    setData: setBundle,
    error: loadError,
    loading,
    reload,
  } = useCachedJson<BundleResponse>(bundleUrl(slug));
  // Live: a card added, moved, edited or commented on from another screen
  // refetches the board, and tells an open card drawer's feed to refetch too.
  useBroadcastTopic(boardTopic(slug), () => {
    void reload();
    announceBoardChange();
  });
  // Only the goal's and the settings' forms wait on this: the columns, the
  // cards, and the quick-add stay live while a save is out.
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const error = actionError ?? loadError;
  const [openCardId, setOpenCardId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The id of the view being edited, or null with the editor shut.
  const [editing, setEditing] = useState<string | null>(null);
  const settingsRef = useRef<BoardSettingsHandle>(null);
  const [ownerFilter, setOwnerFilter] = useState('all');
  const [query, setQuery] = useState('');
  // Bumped when the goal is called met. A counter rather than a boolean so
  // reopening a goal and completing it again pops again — the Confetti
  // component's contract.
  const [burst, setBurst] = useState(0);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const sensors = useBoardSensors({ swipeRows: true });

  // The first load holds the header's loading bar, so moving between
  // views reads as one load from click to content.
  useLoadingBar(loading);

  useCardDeepLink(bundle?.cards, setOpenCardId, {
    drawerOpen: openCardId !== null,
    reload: () => void reload(),
  });

  const saveCard = useOptimisticCardSave(bundle, setBundle);
  const links = useMemo(() => summariesById(bundle?.linkSummaries), [bundle?.linkSummaries]);
  // A card picked in a drawer joins the bundle's summaries, so its row shows
  // the title as soon as the drawer closes.
  const rememberLink = (summary: LinkSummary) =>
    setBundle((prev) =>
      prev
        ? {
            ...prev,
            linkSummaries: [
              ...(prev.linkSummaries ?? []).filter((entry) => entry.id !== summary.id),
              summary,
            ],
          }
        : prev
    );

  const today = bundle?.today ?? todayEastern();
  // The search box and the owner filter narrow what the columns show; the
  // cards themselves stay in the bundle, so a drop still knows every card
  // in the column it lands in.
  const cards = useMemo(() => {
    if (!bundle) return [];
    const terms = searchTerms(query);
    const people = bundle.people ?? {};
    return bundle.cards.filter((card) => {
      if (ownerFilter === 'none' && card.assignee_emails.length > 0) return false;
      if (
        ownerFilter !== 'all' &&
        ownerFilter !== 'none' &&
        !card.assignee_emails.includes(ownerFilter)
      ) {
        return false;
      }
      return cardMatches(card, terms, bundle.fields, people, links);
    });
  }, [bundle, ownerFilter, query, links]);

  const grouped = useMemo(
    () => (bundle ? cardsByColumn(bundle.columns, cards) : []),
    [bundle, cards]
  );

  // A card just added has nothing to save to until the server has named it:
  // opened before then, it shows once addCard has its real id.
  const openCard =
    bundle?.cards.find((card) => card.id === openCardId && !isTempId(card.id)) ?? null;

  // The goal's and the settings' writes (BoardGoal, BoardSettings) come
  // back with derived rows — KPI rollups, a goal's trail — that this page
  // cannot work out for itself, so they still read the server afterwards.
  // The read is a revalidation behind data already on screen, never a
  // spinner, and it is not waited for: the form closes as soon as the
  // server has accepted the write.
  const mutate = async (run: () => Promise<unknown>) => {
    setSaving(true);
    setActionError(null);
    try {
      await run();
      void reload();
      invalidateCardReaders();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'That did not save');
      throw e;
    } finally {
      setSaving(false);
    }
  };

  // A new card is on the board the moment it is typed: a pending row at the
  // end of its column, swapped for the server's row when that lands, and
  // withdrawn with the API's message if the server refuses it.
  const addCard = async (title: string, columnId?: string) => {
    if (!bundle) return;
    const column =
      bundle.columns.find((entry) => entry.id === columnId) ?? defaultColumn(bundle.columns);
    if (!column) return;
    const pendingId = tempId();
    const nowIso = new Date().toISOString();
    const pending: BoardCardRow = {
      id: pendingId,
      board_id: bundle.board.id,
      column_id: column.id,
      goal_id: bundle.goal?.id ?? null,
      title,
      notes_md: '',
      assignee_emails: [],
      due_date: null,
      repeat_every: null,
      repeat_unit: null,
      waiting_on: null,
      area: null,
      sort_order: Math.max(0, ...bundle.cards.map((card) => card.sort_order)) + 1,
      properties: {},
      source: 'manual',
      external_ref: null,
      suggestion_id: null,
      completed_at: null,
      completed_by: null,
      created_by: bundle.viewerEmail ?? '',
      updated_by: null,
      created_at: nowIso,
      updated_at: nowIso,
    };
    setActionError(null);
    const result = await optimistic(
      setBundle,
      (current) => (current ? { ...current, cards: [...current.cards, pending] } : current),
      () =>
        sendJson<{ card: BoardCardRow }>('/api/admin/board-cards', 'POST', {
          board: slug,
          title,
          columnId,
        }),
      {
        reconcile: (current, { card }) =>
          current ? { ...current, cards: settleRow(current.cards, pendingId, card) } : current,
        onError: setActionError,
      }
    );
    setOpenCardId((id) => (id === pendingId ? (result?.card.id ?? null) : id));
    if (result) invalidateCardReaders();
  };

  // A drop is a column and the order it should hold afterwards. The order
  // shows at once, and so does the completion stamp a finished column
  // implies, so a card dragged into Done reads as done without a reload.
  // The column move (if any) goes through the card PATCH so the stamp and
  // notices are recorded in one place, and the row the server returns
  // replaces the guess; then the column is renumbered. A refused drop
  // reloads, which puts everything back.
  const dropCard = async (plan: NonNullable<ReturnType<typeof planDrop>>) => {
    const orders = sortOrdersFor(plan.orderedIds);
    const nowIso = new Date().toISOString();
    setBundle((current) => {
      if (!current) return current;
      const destination = current.columns.find((column) => column.id === plan.columnId);
      return {
        ...current,
        cards: current.cards.map((row) => {
          const order = orders.get(row.id);
          if (order === undefined) return row;
          const stamp =
            plan.moved && row.id === plan.card.id && destination
              ? columnPatch(row, destination, '', nowIso)
              : null;
          return { ...row, ...stamp, column_id: plan.columnId, sort_order: order };
        }),
      };
    });
    setActionError(null);
    try {
      // A repeating card dropped into Done comes straight back to the first
      // open column for its next round, so it is not in the column the drop
      // aimed at, and that column's order has nothing of it to save.
      let restarted = false;
      if (plan.moved) {
        const result = await sendJson<{ card: BoardCardRow }>('/api/admin/board-cards', 'PATCH', {
          id: plan.card.id,
          columnId: plan.columnId,
        });
        restarted = result.card.column_id !== plan.columnId;
        setBundle((current) =>
          current
            ? {
                ...current,
                cards: current.cards.map((row) =>
                  row.id === result.card.id
                    ? restarted
                      ? result.card
                      : { ...result.card, sort_order: row.sort_order }
                    : row
                ),
              }
            : current
        );
      }
      if (!restarted) {
        await sendJson('/api/admin/board-cards/reorder', 'POST', {
          board: slug,
          columnId: plan.columnId,
          cardIds: plan.orderedIds,
        });
      }
      // A move into or out of Done changes the counts other pages show.
      if (plan.moved) invalidateCardReaders();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not move this card');
      await reload();
    }
  };

  // The card leaves the board at once; a refused delete puts it back with
  // the API's message.
  const deleteCard = async (id: string) => {
    setActionError(null);
    const result = await optimistic(
      setBundle,
      (current) =>
        current ? { ...current, cards: current.cards.filter((row) => row.id !== id) } : current,
      () => sendJson(`/api/admin/board-cards?id=${id}`, 'DELETE'),
      { onError: setActionError }
    );
    if (result) invalidateCardReaders();
  };

  // Swiping a row: finished or dropped through the same save as the drawer's
  // column picker, or deleted after the same question the drawer asks.
  const swipe: CardRowSwipe = {
    paused: draggingId !== null,
    onMove: (card, column) => {
      setActionError(null);
      void saveCard(card.id, { columnId: column.id })
        .then(() => {
          if (column.kind === 'done') setBurst((n) => n + 1);
          invalidateCardReaders();
        })
        .catch((e: unknown) =>
          setActionError(e instanceof Error ? e.message : 'Could not move that card')
        );
    },
    onDelete: (card) => {
      void confirmAction({
        title: `Delete “${card.title}”?`,
        body: 'The card and its history go with it.',
        confirmLabel: 'Delete',
        danger: true,
      }).then((yes) => {
        if (yes) void deleteCard(card.id);
      });
    },
  };

  const onDragStart = (event: DragStartEvent) => setDraggingId(String(event.active.id));
  const onDragEnd = (event: DragEndEvent) => {
    setDraggingId(null);
    if (!bundle) return;
    const plan = planDrop(
      { activeId: String(event.active.id), overId: event.over ? String(event.over.id) : null },
      bundle.cards,
      bundle.columns
    );
    if (plan) void dropCard(plan);
  };

  if (loading) return <p className="font-mono text-xs text-white/40">Loading…</p>;
  if (!bundle) {
    return (
      <p className="text-sm text-[var(--pyre-red)]">{error ?? 'This board is not available.'}</p>
    );
  }

  const {
    board,
    columns,
    fields,
    goal,
    kpis,
    unattachedGoals = [],
    sops = [],
    people = {},
    owners = [],
    canManage = false,
    canWorkGoal = false,
  } = bundle;
  const noun = board.card_noun;
  const quickAddColumn = defaultColumn(columns);
  const hasCalendar = boardHasCalendar(board, fields);
  const views = bundle.views ?? [];
  // A link to a view since deleted, or a calendar the board no longer has,
  // lands on the board.
  const savedView = views.find((v) => v.id === view) ?? null;
  const mode: 'board' | 'calendar' | 'saved' = savedView
    ? 'saved'
    : view === 'calendar' && hasCalendar
      ? 'calendar'
      : 'board';
  const editingView = editing ? (views.find((v) => v.id === editing) ?? null) : null;

  const setViews = (next: (views: BoardViewRow[]) => BoardViewRow[]) =>
    setBundle((current) => (current ? { ...current, views: next(current.views ?? []) } : current));

  // "+ View" makes the view there and then, from the board's likeliest
  // grouping, and opens it with its editor: nothing waits on a Save button.
  const createView = async () => {
    setSaving(true);
    setActionError(null);
    try {
      const { view: created } = await sendJson<{ view: BoardViewRow }>(
        '/api/admin/board-views',
        'POST',
        { board: slug, ...newViewDefaults(fields) }
      );
      setViews((current) => [...current, created]);
      showView(created.id);
      setEditing(created.id);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Could not make a view');
    } finally {
      setSaving(false);
    }
  };

  // The view rides in the URL so a refresh, a back button, and a link shared
  // in a message all land where the person was. replaceState rather than
  // pushState: flipping the view is not a place you want to go back through.
  const showView = (next: ViewMode) => {
    setView(next);
    // The editor belongs to the view it opened on; leaving shuts it, and it
    // sends whatever was still waiting as it goes.
    if (next !== editing) setEditing(null);
    const url = new URL(window.location.href);
    if (next === 'board') url.searchParams.delete('view');
    else url.searchParams.set('view', next);
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  };
  const ownerOptions = owners.length > 0 ? owners : namesAsOwners(people);

  // A renamed or added column shows at once — the payload's rows are matched
  // to the board's by key, and a column the board has not got yet is drawn
  // under a pending id until the answer names it — and the rest the server
  // changed (the board row it touched) is read behind it.
  const saveColumns = async (next: ReturnType<typeof renameColumn>) => {
    setActionError(null);
    const nowIso = new Date().toISOString();
    const result = await optimistic(
      setBundle,
      (current) => {
        if (!current) return current;
        const byKey = new Map(current.columns.map((column) => [column.key, column]));
        return {
          ...current,
          columns: next.map((payload) => {
            const existing = byKey.get(payload.key);
            return {
              ...(existing ?? {
                id: tempId(),
                board_id: current.board.id,
                created_at: nowIso,
              }),
              key: payload.key,
              label: payload.label,
              kind: payload.kind,
              assignee_emails: payload.assigneeEmails,
              clears_assignees: payload.clearsAssignees,
              sort_order: payload.sortOrder,
              archived: payload.archived,
              updated_at: nowIso,
            };
          }),
        };
      },
      () =>
        sendJson<{ columns: BoardColumnRow[] }>('/api/admin/boards', 'PATCH', {
          slug,
          columns: next,
        }),
      {
        reconcile: (current, saved) => {
          if (!current) return current;
          const pending = current.columns.filter((column) => isTempId(column.id));
          return {
            ...current,
            columns: pending.reduce((columns, column) => {
              const row = saved.columns.find((entry) => entry.key === column.key);
              return row ? settleRow(columns, column.id, row) : columns;
            }, current.columns),
          };
        },
        onError: setActionError,
      }
    );
    if (result !== null) {
      void reload();
      invalidateJson('/api/admin/boards');
    }
  };

  const draggingCard = bundle.cards.find((card) => card.id === draggingId) ?? null;

  return (
    <div className="space-y-4">
      <Confetti burst={burst} />
      {error && <p className="text-sm text-[var(--pyre-red)]">{error}</p>}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <BackLink href={BOARDS_HREF}>All boards</BackLink>
          <span className="flex flex-wrap gap-1.5">
            <IconTip label="Board">
              <button
                type="button"
                className={pillClass(mode === 'board')}
                aria-pressed={mode === 'board'}
                aria-label="Board"
                onClick={() => showView('board')}
              >
                <BoardIcon />
              </button>
            </IconTip>
            {hasCalendar && (
              <IconTip label="Calendar">
                <button
                  type="button"
                  className={pillClass(mode === 'calendar')}
                  aria-pressed={mode === 'calendar'}
                  aria-label="Calendar"
                  onClick={() => showView('calendar')}
                >
                  <CalendarIcon />
                </button>
              </IconTip>
            )}
            {views.map((saved) => (
              <button
                key={saved.id}
                type="button"
                className={pillClass(savedView?.id === saved.id)}
                aria-pressed={savedView?.id === saved.id}
                onClick={() => showView(saved.id)}
              >
                {saved.name}
              </button>
            ))}
            {savedView && (
              <IconTip label="Edit view">
                <button
                  type="button"
                  className={pillClass(editing === savedView.id)}
                  aria-expanded={editing === savedView.id}
                  aria-label="Edit view"
                  onClick={() => setEditing(editing === savedView.id ? null : savedView.id)}
                >
                  <EditIcon className="h-3.5 w-3.5" />
                </button>
              </IconTip>
            )}
          </span>
          {canManage && (
            <IconTip label="Form">
              <a className={buttonClass} href={formBuilderHref(slug)} aria-label="Form">
                <FormIcon />
              </a>
            </IconTip>
          )}
          {views.length < BOARD_LIMITS.viewsPerBoard && (
            <IconTip label="New view">
              <button
                type="button"
                className={pillClass(false)}
                disabled={saving}
                aria-label="New view"
                onClick={() => void createView()}
              >
                <PlusIcon className="h-3.5 w-3.5" />
              </button>
            </IconTip>
          )}
          {board.archived && <QuietChip>archived</QuietChip>}
        </div>
        {/* One row, never wrapped: the shared select class is full-width by
            default, so the controls here are sized from the base class and
            the group as a whole drops under the link on a phone instead. */}
        <div className="flex items-center gap-2">
          <SearchField id="board-search" value={query} onChange={setQuery} />
          <label className="sr-only" htmlFor="board-owner-filter">
            Filter by owner
          </label>
          <select
            id="board-owner-filter"
            className={`${selectBaseClass} h-10 w-auto max-w-40 shrink-0`}
            value={ownerFilter}
            onChange={(e) => setOwnerFilter(e.target.value)}
          >
            <option value="all">Everyone</option>
            <option value="none">Unassigned</option>
            {ownerOptions.map((owner) => (
              <option key={owner.email} value={owner.email}>
                {owner.name}
              </option>
            ))}
          </select>
          {canManage && (
            <IconTip label={settingsOpen ? 'Close board settings' : 'Board settings'}>
              <button
                type="button"
                aria-label={settingsOpen ? 'Close board settings' : 'Board settings'}
                aria-expanded={settingsOpen}
                aria-controls="board-settings"
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-md border transition-colors ${
                  settingsOpen
                    ? 'border-[var(--pyre-gold)]/60 bg-[var(--pyre-gold)]/10 text-[var(--pyre-gold)]'
                    : 'border-white/20 text-[var(--pyre-creme)] hover:border-white/40 hover:bg-white/10'
                }`}
                onClick={async () => {
                  if (settingsOpen && !(await settingsRef.current?.flush())) return;
                  setSettingsOpen((open) => !open);
                }}
              >
                <GearIcon />
              </button>
            </IconTip>
          )}
        </div>
      </div>

      {settingsOpen && canManage && (
        <div id="board-settings">
          <BoardSettings
            ref={settingsRef}
            board={board}
            columns={columns}
            fields={fields}
            cardCount={bundle.cards.length}
            owners={ownerOptions}
            people={bundle.people ?? {}}
            busy={saving}
            hasGoal={goal !== null}
            unattachedGoals={unattachedGoals}
            mutate={mutate}
            onSaved={(result) =>
              setBundle((current) => (current ? { ...current, ...result } : current))
            }
            onSopsSaved={() => void reload()}
          />
        </div>
      )}

      {editingView && (
        <ViewEditor
          key={editingView.id}
          view={editingView}
          fields={fields}
          onChange={(next) =>
            setViews((current) => current.map((v) => (v.id === next.id ? next : v)))
          }
          onClose={() => setEditing(null)}
          onDeleted={(id) => {
            setViews((current) => current.filter((v) => v.id !== id));
            setEditing(null);
            showView('board');
          }}
        />
      )}

      {sops.length > 0 && <BoardSops sops={sops} />}

      <BoardGoal
        board={board}
        goal={goal}
        kpis={kpis}
        cards={bundle.cards}
        columns={columns}
        people={people}
        owners={ownerOptions}
        today={today}
        canManage={canManage}
        canWorkGoal={canWorkGoal}
        busy={saving}
        mutate={mutate}
        onCompleted={() => setBurst((n) => n + 1)}
      />

      {quickAddColumn && (
        <QuickAdd noun={noun} onAdd={(title) => addCard(title, quickAddColumn.id)} />
      )}

      {mode === 'saved' && savedView ? (
        <GroupedView
          view={savedView}
          cards={cards}
          columns={columns}
          fields={fields}
          people={people}
          links={links}
          today={today}
          viewerEmail={bundle.viewerEmail}
          noun={noun}
          onOpenCard={setOpenCardId}
          swipe={swipe}
        />
      ) : mode === 'calendar' ? (
        <BoardCalendar
          board={board}
          columns={columns}
          fields={fields}
          cards={cards}
          today={today}
          onOpenCard={setOpenCardId}
          onMoveCard={(cardId, patch) => {
            // saveCard shows the move at once and puts it back with the
            // API's message if the write is refused.
            void saveCard(cardId, patch).catch((e: unknown) =>
              setActionError(e instanceof Error ? e.message : 'Could not move that card')
            );
          }}
        />
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={boardCollisions}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onDragCancel={() => setDraggingId(null)}
        >
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {grouped.map(({ column, cards: columnCards }) => (
              <DroppableColumn
                key={rowKey(column.id)}
                column={column}
                className={`${cardClass} min-w-0`}
              >
                <ColumnHeader
                  column={column}
                  count={columnCards.length}
                  noun={noun}
                  people={people}
                  onAdd={column.archived ? undefined : (title) => addCard(title, column.id)}
                />
                <div className="min-h-16 space-y-2">
                  {columnCards.length === 0 && (
                    <p className="font-mono text-xs text-white/30">
                      {draggingCard && !column.archived ? 'Drop it here.' : 'Nothing here.'}
                    </p>
                  )}
                  <SortableColumn cardIds={columnCards.map((card) => card.id)}>
                    {columnCards.map((card) => (
                      <DraggableCard key={rowKey(card.id)} card={card}>
                        {({ listeners, attributes }) => (
                          <CardRow
                            card={card}
                            columns={columns}
                            people={people}
                            today={today}
                            fields={fields}
                            links={links}
                            dragProps={{ ...listeners, ...attributes }}
                            swipe={swipe}
                            onOpen={(next) => setOpenCardId(next.id)}
                          />
                        )}
                      </DraggableCard>
                    ))}
                  </SortableColumn>
                </div>
              </DroppableColumn>
            ))}
            {canManage && (
              <AddColumn onAdd={(label) => saveColumns(appendColumn(columns, label))} />
            )}
          </div>

          <DragOverlay dropAnimation={null}>
            {draggingCard && (
              <CardRow
                card={draggingCard}
                columns={columns}
                people={people}
                today={today}
                fields={fields}
                links={links}
                ghost
                onOpen={() => undefined}
              />
            )}
          </DragOverlay>
        </DndContext>
      )}

      {goal && (
        <section className={cardClass}>
          <ActivityFeed
            goalId={goal.id}
            subjectTitle={goal.title}
            columns={columns}
            people={people}
            heading="Goal activity"
            viewerEmail={bundle.viewerEmail}
          />
        </section>
      )}

      {openCard && (
        <CardDrawer
          key={openCard.id}
          card={openCard}
          columns={columns}
          fields={fields}
          people={people}
          owners={ownerOptions}
          links={links}
          onLinkPicked={rememberLink}
          viewerEmail={bundle?.viewerEmail}
          onClose={() => setOpenCardId(null)}
          onSave={(patch) => saveCard(openCard.id, patch)}
          onDelete={async () => {
            // The drawer shuts at once.
            const id = openCard.id;
            setOpenCardId(null);
            await deleteCard(id);
          }}
        />
      )}
    </div>
  );
}

/**
 * The SOPs linked to the board, as tiles rather than a row of chips: how
 * this board's work is done is the first thing somebody new to it needs,
 * so it sits above the goal where it cannot be missed.
 */
function BoardSops({ sops }: { sops: LinkedSop[] }) {
  return (
    <nav
      aria-label={sops.length === 1 ? 'SOP for this board' : 'SOPs for this board'}
      className={`grid gap-2 ${sops.length > 1 ? 'sm:grid-cols-2' : ''}`}
    >
      {sops.map((sop) => (
        <a
          key={sop.id}
          href={`/admin/sops/${sop.slug}`}
          className="group flex min-w-0 items-center gap-3 rounded-md border border-[var(--pyre-gold)]/35 border-l-4 border-l-[var(--pyre-gold)] bg-[var(--pyre-gold)]/[0.07] px-4 py-3 transition-colors hover:border-[var(--pyre-gold)]/70 hover:bg-[var(--pyre-gold)]/[0.12]"
        >
          <span className="shrink-0 text-[var(--pyre-gold)]">
            <DocumentIcon />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]/80">
              SOP
            </span>
            <span className="block truncate text-sm font-medium text-[var(--pyre-creme)]">
              {sop.title}
            </span>
          </span>
          <span className="shrink-0 font-mono text-[11px] uppercase tracking-wide text-white/50 transition-colors group-hover:text-[var(--pyre-gold)]">
            Open SOP
          </span>
        </a>
      ))}
    </nav>
  );
}

function DocumentIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path
        d="M14 3v5h5M9 13h6M9 17h6"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function GearIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M10.3 3.5h3.4l.5 2.3a6.9 6.9 0 0 1 1.7 1l2.2-.8 1.7 3-1.8 1.5a7 7 0 0 1 0 2l1.8 1.5-1.7 3-2.2-.8a6.9 6.9 0 0 1-1.7 1l-.5 2.3h-3.4l-.5-2.3a6.9 6.9 0 0 1-1.7-1l-2.2.8-1.7-3 1.8-1.5a7 7 0 0 1 0-2L4.2 9l1.7-3 2.2.8a6.9 6.9 0 0 1 1.7-1l.5-2.3Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="2.75" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}
