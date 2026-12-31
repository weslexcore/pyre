// The conversation list beside the Ask chat: the staff member's own earlier
// conversations with the knowledge assistant (their rows in the audit log,
// via /api/admin/knowledge-history), newest activity first, with a way to
// start a new one. The ones they pinned come first, under Pinned. A
// conversation a saved routine opened is listed under the routine's name
// with a routine icon; a task's conversation carries a task icon; an email
// thread carries an envelope; a shared one carries a people icon. Rendered twice by SopAsk — as the desktop
// sidebar and inside the mobile drawer — so it carries no layout of its own.

import {
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { timeAgo } from '@/lib/client/relativeTime';
import { useDismiss } from '@/lib/client/useDismiss';
import type { ConversationSummary } from '@/lib/knowledge/history';
import {
  ArtifactIcon,
  CloseIcon,
  FilterIcon,
  GearIcon,
  LinkIcon,
  LogIcon,
  PinIcon,
  RoutineIcon,
} from './ChatIcons';
import { ConversationMarks } from './ConversationMarks';

interface Props {
  conversations: ConversationSummary[];
  /** The conversation on screen, if it is one of the listed ones. */
  activeSessionId: string | null;
  /** The conversation being fetched after a click, for the row's pending look. */
  openingSessionId: string | null;
  loading: boolean;
  error: string | null;
  /** True while a question is in flight — switching mid-answer is disabled. */
  busy: boolean;
  onSelect: (sessionId: string) => void;
  onNew: () => void;
  /** Admins get the link to the review log of everyone's questions. */
  isAdmin: boolean;
  /** In the drawer: puts a Close button beside New chat. The sidebar has none. */
  onClose?: () => void;
  /**
   * Archive a conversation, or bring an archived one back. With onDelete,
   * turns on the row menu and the swipe; without them the list is read-only.
   */
  onArchive?: (sessionId: string, archived: boolean) => void;
  /** Delete a conversation from this person's history. */
  onDelete?: (sessionId: string) => void;
  /** Pin a conversation to the top of the list, or unpin it. Without it, none can be. */
  onPin?: (sessionId: string, pinned: boolean) => void;
}

const newChatClass =
  'min-w-0 flex-1 rounded border border-[var(--pyre-gold)]/50 bg-[var(--pyre-gold)]/10 px-3 py-2 text-xs font-mono uppercase tracking-wide text-[var(--pyre-gold)] hover:border-[var(--pyre-gold)] transition-colors disabled:opacity-40';

/** A link under the list to one of Pyre Agent's other pages: an icon, named by its label and title. */
const pageLinkClass =
  'flex h-9 flex-1 items-center justify-center rounded border border-white/10 bg-white/5 text-white/70 transition-colors hover:border-[var(--pyre-gold)]/60 hover:text-[var(--pyre-gold)]';

/** How wide the Archive and Delete buttons sit open behind a swiped row. */
const STRIP_PX = 132;
/** How far a finger travels before the row claims the gesture from the scroller. */
const SLOP_PX = 12;
/** A release past this much of the row's width archives it outright. */
const FULL_SWIPE = 0.6;
const LONG_PRESS_MS = 500;
/** Sideways wheel travel that counts as a trackpad swipe, and the quiet that ends one. */
const WHEEL_TRAVEL_PX = 50;
const WHEEL_IDLE_MS = 180;
/** A held finger that wanders further than this is not a long press. */
const LONG_PRESS_DRIFT_PX = 8;

interface RowProps {
  conversation: ConversationSummary;
  active: boolean;
  opening: boolean;
  /** Switching conversations is off (an answer is being written, or one is loading). */
  blocked: boolean;
  /** Archive and Delete are offered for this row. */
  manage: boolean;
  /** Its Archive and Delete buttons are sitting open. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: () => void;
  onArchive: () => void;
  onDelete: () => void;
  /** Pin it, or unpin it; absent where it cannot be (an archived one). */
  onPin?: () => void;
  onMenu: (x: number, y: number) => void;
}

/**
 * One conversation. Besides opening it, the row can be archived or deleted
 * three ways: a right-click (or a long press under a finger) opens a menu;
 * a swipe to the left uncovers Archive and Delete behind the row; and a
 * swipe most of the way across archives it on release. The swipe leaves
 * vertical movement to the list's scroller (touch-action: pan-y). An
 * archived row offers Unarchive instead.
 *
 * The pin at its right end keeps it at the top of the list: always there on
 * a pinned row, on hover or keyboard focus on any other. A finger pins from
 * the menu.
 *
 * On a desktop the same swipe is a drag with the mouse, or a two-finger
 * sideways swipe on a trackpad. A trackpad swipe arrives as wheel events
 * that keep coming with momentum after the fingers lift, so it cannot be
 * followed to a release point: one swipe left uncovers the buttons, a second
 * one archives, and a swipe right puts the row back.
 */
function ConversationRow({
  conversation,
  active,
  opening,
  blocked,
  manage,
  open,
  onOpenChange,
  onSelect,
  onArchive,
  onDelete,
  onPin,
  onMenu,
}: RowProps) {
  const [dragging, setDragging] = useState(false);
  const [dx, setDx] = useState(0);
  const [full, setFull] = useState(false);
  const gesture = useRef({
    pointerId: null as number | null,
    startX: 0,
    startY: 0,
    base: 0,
    width: 1,
    dx: 0,
    claimed: false,
  });
  const pressTimer = useRef<number | null>(null);
  const suppressClick = useRef(false);

  const clearPress = () => {
    if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };
  useEffect(
    () => () => {
      if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    },
    []
  );

  const reset = () => {
    gesture.current.pointerId = null;
    gesture.current.claimed = false;
    setDragging(false);
    setFull(false);
    setDx(0);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    // Cleared at the start of each gesture: a drag does not always leave a
    // click behind to swallow, and the next real tap must get through.
    suppressClick.current = false;
    if (!manage || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const { clientX, clientY } = e;
    gesture.current = {
      pointerId: e.pointerId,
      startX: clientX,
      startY: clientY,
      base: open ? -STRIP_PX : 0,
      width: Math.max(1, e.currentTarget.offsetWidth),
      dx: 0,
      claimed: false,
    };
    clearPress();
    // A mouse has the right-click for the menu; holding it down is a drag.
    if (e.pointerType === 'mouse') return;
    pressTimer.current = window.setTimeout(() => {
      pressTimer.current = null;
      gesture.current.pointerId = null;
      suppressClick.current = true;
      onMenu(clientX, clientY + 8);
    }, LONG_PRESS_MS);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (g.pointerId !== e.pointerId) return;
    const across = e.clientX - g.startX;
    const down = e.clientY - g.startY;
    if (!g.claimed) {
      if (Math.max(Math.abs(across), Math.abs(down)) > LONG_PRESS_DRIFT_PX) clearPress();
      // Down beats across: the list scrolls, and this touch is left alone.
      if (Math.abs(down) > Math.abs(across)) {
        if (Math.abs(down) > LONG_PRESS_DRIFT_PX) g.pointerId = null;
        return;
      }
      if (Math.abs(across) <= SLOP_PX) return;
      g.claimed = true;
      clearPress();
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragging(true);
    }
    // Claiming consumes the slop, so the row starts from where the finger is.
    const raw = g.base + across - Math.sign(across) * SLOP_PX;
    g.dx = Math.min(0, Math.max(-g.width, raw));
    setDx(g.dx);
    setFull(-g.dx >= g.width * FULL_SWIPE);
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    clearPress();
    const g = gesture.current;
    if (g.pointerId !== e.pointerId) return;
    if (g.claimed) {
      // Whatever happens next, the click that follows a drag is not a tap.
      suppressClick.current = true;
      if (-g.dx >= g.width * FULL_SWIPE) {
        onOpenChange(false);
        onArchive();
      } else {
        onOpenChange(-g.dx > STRIP_PX / 2);
      }
    }
    reset();
  };

  const onPointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    clearPress();
    if (gesture.current.pointerId === e.pointerId) reset();
  };

  const onClickCapture = (e: MouseEvent) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    e.preventDefault();
    e.stopPropagation();
  };

  const onContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    if (!manage) return;
    e.preventDefault();
    clearPress();
    // From the keyboard (the Menu key) there is no pointer position.
    const rect = e.currentTarget.getBoundingClientRect();
    onMenu(e.clientX || rect.left + 16, e.clientY || rect.bottom);
  };

  // The trackpad swipe. Attached directly: React's wheel listener is
  // passive, and a claimed swipe has to be cancelled or the browser takes it
  // as Back. The direction assumes natural scrolling (fingers moving left
  // report a positive deltaX).
  const rowRef = useRef<HTMLLIElement>(null);
  const latest = useRef({ manage, open, onOpenChange, onArchive });
  latest.current = { manage, open, onOpenChange, onArchive };
  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const wheel = { travel: 0, idle: null as number | null, spent: false };
    const onWheel = (event: WheelEvent) => {
      const now = latest.current;
      if (!now.manage || event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      if (event.cancelable) event.preventDefault();
      if (wheel.idle !== null) window.clearTimeout(wheel.idle);
      wheel.idle = window.setTimeout(() => {
        wheel.idle = null;
        wheel.travel = 0;
        wheel.spent = false;
      }, WHEEL_IDLE_MS);
      // One step per swipe: the momentum that follows is not a second one.
      if (wheel.spent) return;
      wheel.travel += event.deltaX;
      if (!now.open && wheel.travel > WHEEL_TRAVEL_PX) {
        wheel.spent = true;
        now.onOpenChange(true);
      } else if (now.open && wheel.travel > WHEEL_TRAVEL_PX) {
        wheel.spent = true;
        now.onOpenChange(false);
        now.onArchive();
      } else if (now.open && wheel.travel < -WHEEL_TRAVEL_PX) {
        wheel.spent = true;
        now.onOpenChange(false);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (wheel.idle !== null) window.clearTimeout(wheel.idle);
    };
  }, []);

  const offset = dragging ? dx : open ? -STRIP_PX : 0;
  const settle = dragging ? '' : 'transition-[transform,width] duration-200 ease-out';
  const name = conversation.routine ? conversation.routine.title : conversation.title;
  const archiveLabel = conversation.archived ? 'Unarchive' : 'Archive';

  return (
    <li
      ref={rowRef}
      className="relative overflow-hidden rounded"
      data-swipe-row={manage ? '' : undefined}
    >
      {manage && (
        <div
          className={`absolute inset-y-0 right-0 flex overflow-hidden rounded ${settle}`}
          style={{ width: -offset }}
          aria-hidden={!open}
        >
          <button
            type="button"
            tabIndex={open ? 0 : -1}
            className="min-w-0 flex-1 bg-[var(--pyre-gold)]/20 font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]"
            onClick={() => {
              onOpenChange(false);
              onArchive();
            }}
          >
            {archiveLabel}
          </button>
          {!full && (
            <button
              type="button"
              tabIndex={open ? 0 : -1}
              className="min-w-0 flex-1 bg-[var(--pyre-red)]/20 font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-red)]"
              onClick={() => {
                onOpenChange(false);
                onDelete();
              }}
            >
              Delete
            </button>
          )}
        </div>
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the gestures are extra ways in; the menu key and the buttons behind the row do the same from the keyboard */}
      <div
        className={`group relative touch-pan-y select-none [-webkit-touch-callout:none] ${settle}`}
        style={offset ? { transform: `translateX(${offset}px)` } : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onClickCapture={onClickCapture}
        onContextMenu={onContextMenu}
      >
        <button
          type="button"
          className={`flex w-full flex-col gap-0.5 rounded py-1.5 pl-2 text-left transition-colors ${
            onPin ? 'pr-9' : 'pr-2'
          } ${
            active
              ? 'bg-white/10 text-[var(--pyre-creme)]'
              : blocked
                ? 'text-white/70'
                : 'text-white/70 hover:bg-white/5 hover:text-[var(--pyre-creme)]'
          } ${blocked ? 'cursor-default' : ''} ${opening ? 'animate-pulse' : ''}`}
          aria-current={active ? 'true' : undefined}
          // Not `disabled`: a disabled button swallows the right-click and
          // the long press that archive and delete hang on.
          aria-disabled={blocked || undefined}
          onClick={() => {
            if (open) onOpenChange(false);
            else if (!blocked) onSelect();
          }}
          title={
            conversation.routine ? `Routine: ${conversation.routine.title}` : conversation.title
          }
        >
          <span className="flex items-start gap-1.5">
            <ConversationMarks
              routine={!!conversation.routine}
              task={conversation.task}
              email={conversation.email}
              sharedBy={conversation.sharedBy}
              sharedWith={conversation.sharedWith}
              className="mt-0.5"
            />
            <span className="line-clamp-2 min-w-0 text-sm leading-snug">{name}</span>
          </span>
          <span className="font-mono text-[10px] uppercase tracking-wide text-white/35">
            {timeAgo(conversation.lastAt)}
          </span>
        </button>
        {onPin && (
          <button
            type="button"
            aria-label={`${conversation.pinned ? 'Unpin' : 'Pin'} ${name}`}
            title={conversation.pinned ? 'Unpin' : 'Pin to top'}
            className={`absolute right-1 top-1 flex h-7 w-7 items-center justify-center rounded transition-[color,opacity] ${
              conversation.pinned
                ? 'text-[var(--pyre-gold)] hover:text-[var(--pyre-creme)]'
                : // Not there for a finger to hit by accident: it takes no
                  // press until the row is hovered or the pin has focus.
                  'pointer-events-none text-white/50 opacity-0 hover:text-[var(--pyre-gold)] focus-visible:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100'
            }`}
            onClick={onPin}
          >
            <PinIcon className="h-3.5 w-3.5" filled={conversation.pinned} />
          </button>
        )}
      </div>
    </li>
  );
}

const menuItemClass =
  'block w-full px-3 py-2 text-left font-mono text-xs uppercase tracking-wide hover:bg-white/10 focus:bg-white/10 focus:outline-none';

/**
 * The right-click / long-press menu for a row. In a portal on <body>: the
 * chat window and its drawer are transformed while they animate, and a
 * fixed-position menu inside them would be placed against the wrong box.
 */
function RowMenu({
  x,
  y,
  archived,
  pinned,
  onPin,
  onArchive,
  onDelete,
  onClose,
}: {
  x: number;
  y: number;
  archived: boolean;
  pinned: boolean;
  onPin?: () => void;
  onArchive: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, true, onClose);
  useEffect(() => {
    ref.current?.querySelector('button')?.focus();
    window.addEventListener('resize', onClose);
    return () => window.removeEventListener('resize', onClose);
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label="Conversation"
      className="fixed z-[70] w-40 overflow-hidden rounded border border-white/15 bg-[var(--pyre-black)] py-1 shadow-xl shadow-black/60"
      style={{
        left: Math.max(8, Math.min(x, window.innerWidth - 168)),
        top: Math.max(8, Math.min(y, window.innerHeight - 128)),
      }}
    >
      {onPin && (
        <button
          type="button"
          role="menuitem"
          className={`${menuItemClass} text-[var(--pyre-creme)]`}
          onClick={() => {
            onClose();
            onPin();
          }}
        >
          {pinned ? 'Unpin' : 'Pin'}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        className={`${menuItemClass} text-[var(--pyre-creme)]`}
        onClick={() => {
          onClose();
          onArchive();
        }}
      >
        {archived ? 'Unarchive' : 'Archive'}
      </button>
      <button
        type="button"
        role="menuitem"
        className={`${menuItemClass} text-[var(--pyre-red)]`}
        onClick={() => {
          onClose();
          onDelete();
        }}
      >
        Delete
      </button>
    </div>,
    document.body
  );
}

/** What the filter at the top of the list narrows it to. */
export type HistoryKind = 'all' | 'conversations' | 'emails' | 'routines';
const KINDS: readonly HistoryKind[] = ['all', 'conversations', 'emails', 'routines'];
const KIND_LABELS: Record<HistoryKind, string> = {
  all: 'All',
  conversations: 'Conversations',
  emails: 'Emails',
  routines: 'Routines',
};

/**
 * The conversations a filter and a search leave: routines are the ones a
 * saved routine opened, emails the ones opened by emailing the agent,
 * conversations the rest, and the search matches every word typed against the name the row shows (the
 * routine's name for a routine, otherwise the first question).
 */
export function filterConversations(
  conversations: ConversationSummary[],
  kind: HistoryKind,
  query: string
): ConversationSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return conversations.filter((conversation) => {
    if (kind === 'routines' && !conversation.routine) return false;
    if (kind === 'emails' && !conversation.email) return false;
    if (kind === 'conversations' && (conversation.routine || conversation.email)) return false;
    if (words.length === 0) return true;
    const name = (conversation.routine?.title ?? conversation.title).toLowerCase();
    return words.every((word) => name.includes(word));
  });
}

/** Today / Yesterday / Earlier buckets keep a long list scannable. */
function bucket(iso: string, now = new Date()): 'Today' | 'Yesterday' | 'Earlier' {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((day(now) - day(new Date(iso))) / 86_400_000);
  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return 'Earlier';
}

export function AskHistory({
  conversations,
  activeSessionId,
  openingSessionId,
  loading,
  error,
  busy,
  onSelect,
  onNew,
  isAdmin,
  onClose,
  onArchive,
  onDelete,
  onPin,
}: Props) {
  const manage = !!onArchive && !!onDelete;
  /** The one row whose Archive and Delete buttons are swiped open. */
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ sessionId: string; x: number; y: number } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const closeMenu = useCallback(() => setMenu(null), []);
  const menuFor = menu ? conversations.find((c) => c.sessionId === menu.sessionId) : undefined;

  /** Pin or unpin this one; nothing for an archived one, which is listed as put away. */
  const pinOf = (conversation: ConversationSummary) =>
    onPin && !conversation.archived
      ? () => onPin(conversation.sessionId, !conversation.pinned)
      : undefined;

  const row = (conversation: ConversationSummary) => {
    const id = conversation.sessionId;
    const active = id === activeSessionId;
    return (
      <ConversationRow
        key={id}
        conversation={conversation}
        active={active}
        opening={id === openingSessionId}
        blocked={busy || openingSessionId !== null}
        // Not the conversation an answer is being written into.
        manage={manage && !(busy && active)}
        open={openRow === id}
        onOpenChange={(open) =>
          setOpenRow((current) => (open ? id : current === id ? null : current))
        }
        onSelect={() => onSelect(id)}
        onArchive={() => onArchive?.(id, !conversation.archived)}
        onDelete={() => onDelete?.(id)}
        onPin={pinOf(conversation)}
        onMenu={(x, y) => {
          setOpenRow(null);
          setMenu({ sessionId: id, x, y });
        }}
      />
    );
  };

  // What the list is narrowed to: by how the conversation started (a saved
  // routine, an email, or in the chat), and by words in its title. Both work on the
  // list already loaded, and apply to the archived ones too.
  const [kind, setKind] = useState<HistoryKind>('all');
  const [query, setQuery] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const filterRef = useRef<HTMLDivElement>(null);
  const closeFilter = useCallback(() => setFilterOpen(false), []);
  useDismiss(filterRef, filterOpen, closeFilter);
  const shown = filterConversations(conversations, kind, query);
  const narrowed = kind !== 'all' || query.trim() !== '';

  const archived = shown.filter((c) => c.archived);
  const pinned = shown.filter((c) => c.pinned && !c.archived);
  const groups: { label: string; items: ConversationSummary[] }[] = [];
  for (const conversation of shown) {
    if (conversation.archived || conversation.pinned) continue;
    const label = bucket(conversation.lastAt);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(conversation);
    else groups.push({ label, items: [conversation] });
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-stretch gap-2 p-3">
        <button
          type="button"
          className={newChatClass}
          disabled={busy || activeSessionId === null}
          onClick={onNew}
        >
          + New chat
        </button>
        {onClose && (
          <button
            type="button"
            aria-label="Close"
            title="Close"
            className="flex shrink-0 items-center rounded border border-white/10 bg-white/5 px-2 text-white/70 transition-colors hover:border-white/30 hover:text-white"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        )}
      </div>

      <div className="flex shrink-0 items-stretch gap-2 px-3 pb-2">
        <div ref={filterRef} className="relative flex">
          <button
            type="button"
            aria-label={`Filter: ${KIND_LABELS[kind]}`}
            title={`Filter: ${KIND_LABELS[kind]}`}
            aria-haspopup="menu"
            aria-expanded={filterOpen}
            className={`flex items-center rounded border px-2 transition-colors ${
              kind === 'all'
                ? 'border-white/10 bg-white/5 text-white/70 hover:border-white/30 hover:text-white'
                : 'border-[var(--pyre-gold)]/50 bg-[var(--pyre-gold)]/10 text-[var(--pyre-gold)]'
            }`}
            onClick={() => setFilterOpen((open) => !open)}
          >
            <FilterIcon />
          </button>
          {filterOpen && (
            <div
              role="menu"
              aria-label="Show"
              className="absolute left-0 top-full z-20 mt-1 w-40 overflow-hidden rounded border border-white/15 bg-[var(--pyre-black)] py-1 shadow-xl shadow-black/60"
            >
              {KINDS.map((option) => (
                <button
                  key={option}
                  type="button"
                  role="menuitemradio"
                  aria-checked={kind === option}
                  className={`${menuItemClass} ${
                    kind === option ? 'text-[var(--pyre-gold)]' : 'text-[var(--pyre-creme)]'
                  }`}
                  onClick={() => {
                    setKind(option);
                    setFilterOpen(false);
                  }}
                >
                  {KIND_LABELS[option]}
                </button>
              ))}
            </div>
          )}
        </div>
        <label className="flex min-w-0 flex-1 items-center rounded border border-white/10 bg-white/5 px-2 py-1.5 focus-within:border-white/30">
          <span className="sr-only">Search conversations</span>
          <input
            type="search"
            className="w-full min-w-0 bg-transparent text-sm text-[var(--pyre-creme)] placeholder-white/30 focus:outline-none"
            placeholder="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" aria-label="Previous conversations">
        {error && (
          <p className="px-2 py-1 text-xs text-[var(--pyre-red)]">
            Could not load history: {error}
          </p>
        )}
        {loading && conversations.length === 0 && !error && (
          <p className="px-2 py-1 font-mono text-[11px] uppercase tracking-wide text-white/40">
            Loading…
          </p>
        )}
        {!loading && conversations.length === 0 && !error && (
          <p className="px-2 py-1 text-xs text-white/40">
            Your conversations will show up here once you ask something.
          </p>
        )}
        {narrowed && shown.length === 0 && conversations.length > 0 && (
          <p className="px-2 py-1 text-xs text-white/40">Nothing matches.</p>
        )}
        {pinned.length > 0 && (
          <section className="mb-3">
            <h2 className="flex items-center gap-1 px-2 pb-1 pt-2 font-mono text-[10px] uppercase tracking-wide text-white/40">
              <PinIcon className="h-3 w-3" filled />
              Pinned
            </h2>
            <ul className="space-y-0.5">{pinned.map(row)}</ul>
          </section>
        )}
        {groups.map((group) => (
          <section key={group.label} className="mb-3">
            <h2 className="px-2 pb-1 pt-2 font-mono text-[10px] uppercase tracking-wide text-white/40">
              {group.label}
            </h2>
            <ul className="space-y-0.5">{group.items.map(row)}</ul>
          </section>
        ))}
        {archived.length > 0 && (
          <section className="mb-3">
            <button
              type="button"
              className="flex w-full items-center justify-between px-2 pb-1 pt-2 font-mono text-[10px] uppercase tracking-wide text-white/40 hover:text-white/70"
              aria-expanded={showArchived}
              onClick={() => setShowArchived((shown) => !shown)}
            >
              <span>Archived ({archived.length})</span>
              <span aria-hidden="true">{showArchived ? '−' : '+'}</span>
            </button>
            {(showArchived || query.trim() !== '') && (
              <ul className="space-y-0.5">{archived.map(row)}</ul>
            )}
          </section>
        )}
      </nav>
      {menuFor && menu && (
        <RowMenu
          x={menu.x}
          y={menu.y}
          archived={!!menuFor.archived}
          pinned={!!menuFor.pinned}
          onPin={pinOf(menuFor)}
          onArchive={() => onArchive?.(menuFor.sessionId, !menuFor.archived)}
          onDelete={() => onDelete?.(menuFor.sessionId)}
          onClose={closeMenu}
        />
      )}

      <nav
        aria-label="Pyre Agent pages"
        className="flex shrink-0 gap-2 border-t border-white/10 p-3"
      >
        <a
          href="/admin/ask/routines"
          aria-label="Routines"
          title="Routines"
          className={pageLinkClass}
        >
          <RoutineIcon />
        </a>
        <a
          href="/admin/ask/artifacts"
          aria-label="Artifacts"
          title="Artifacts"
          className={pageLinkClass}
        >
          <ArtifactIcon />
        </a>
        <a
          href="/admin/ask/apps"
          aria-label="Connected apps"
          title="Connected apps"
          className={pageLinkClass}
        >
          <LinkIcon />
        </a>
        <a
          href="/admin/ask/settings"
          aria-label="Settings"
          title="Settings"
          className={pageLinkClass}
        >
          <GearIcon />
        </a>
        {isAdmin && (
          <a
            href="/admin/ask/log"
            aria-label="Review everyone's questions"
            title="Review everyone's questions"
            className={pageLinkClass}
          >
            <LogIcon />
          </a>
        )}
      </nav>
    </div>
  );
}
