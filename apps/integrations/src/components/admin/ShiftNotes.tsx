// Shift notes (/admin/shift-notes). A composer on top (ShiftNoteComposer —
// the same one the header's plus button opens in a modal) and the log below,
// grouped by the day each note was posted (ET), newest first, with the most
// recent entry for a day at the top of that day. A note written from either composer lands in the
// log via SHIFT_NOTE_CREATED_EVENT, no reload needed.
// Everyone on the roster writes notes; what the log holds depends on
// who is reading it — an admin gets everyone's, everyone else only their own
// — so a non-admin's view is entirely theirs to edit and needs no person
// filter. The server decides all of that (the island only renders what came
// back, and every mutation is re-checked). Media can also be added to or
// removed from an existing note.
// Clicking a photo or video opens it in the ShiftNoteViewer lightbox, which
// steps through that note's media without leaving the page.
//
// Anyone who can see a note can react to it, and to the comments under it,
// with an emoji (lib/shift-notes/reactions); admins also manage the
// composer's templates here (ShiftNoteTemplates).
//
// The log is read a page at a time, newest first (lib/shift-notes/paging):
// older notes load as the reader scrolls toward them, each note arrives with
// its latest comments and a count of the rest, and a note's history is read
// when it is opened. The filters and the search are answered by the server,
// so they cover the whole log and not only the pages that are loaded.
//
// Each note also carries a triage status — open, to do, resolved — that only
// admins flip, so a request or piece of feedback gets tracked to completion,
// and an activity thread: comments, which anyone who can see the note may
// add — an admin responds in context, the author replies back, a teammate
// chimes in on a shared note — and an entry for every action on the note — each
// status change, each edit (with what it changed), each time the classifier
// read it — so the note's history reads in order. That history stays
// collapsed under a toggle until opened; comments always show. Entries show
// to whoever sees the note; an admin can mark a comment private, which keeps
// it among the admins, and the classifier's entries are admins-only (the
// server never sends those to anyone else).
//
// For admins, each note also shows what the classifier found in it — actions to take,
// questions to answer, records to update, feedback, safety concerns
// (Signals.tsx, lib/classify) — and the log can be filtered by them. The
// read happens in the background after a note is saved, so the note appears
// at once marked "Reading…" and its chips fill in a few seconds later; an
// edit to its text is read again, and an admin can run the classifier on any
// note, or on many at once from the bulk panel (BulkClassify).
// A note no admin has triaged yet follows what the classifier found: to do
// when anything is actionable, resolved when it is purely informational
// (lib/shift-notes/triage); an admin's status always wins.
// The page never names the model behind it (lib/classify picks that), so
// swapping models changes nothing here.
//
// Admins also see what the suggestion agent proposes for a note — new tasks,
// comments on existing tasks, SOP edits (suggestions/, lib/suggestions) —
// under the note, each an editor they can change before approving or
// dismissing. The agent looks at a note when an admin presses its AI button, or on
// its own after the classifier finds an action (when that is switched on).
// The note's AI button does both in one go: it reads the note, then has the
// agent look at it.
// Nothing it proposes happens until an admin approves it, and every decision
// lands in the note's history with a link to what it made.
import { utcToEastern } from '@pyre/schedule-core';
import { readStoredSignals, type SignalType } from '@pyre/signals-core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { confirmAction } from '@/components/admin/ConfirmDialog';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { IconTip } from '@/components/admin/IconTip';
import {
  compactInputClass,
  compactSelectClass,
  goldButtonClass,
  iconButtonClass,
} from '@/components/admin/ui';
import type { ClassificationView } from '@/lib/classify/view';
import { readError } from '@/lib/client/api';
import { primeJson, useCachedJson } from '@/lib/client/cachedJson';
import { etStamp, etTime } from '@/lib/client/format';
import { listParam, matchPeople } from '@/lib/client/linkFilters';
import { isTempId, optimistic, rowKey, settleRow, tempId } from '@/lib/client/optimistic';
import { useBroadcastTopic } from '@/lib/client/realtime';
import type {
  ShiftNoteAttachmentRow,
  ShiftNoteReplyRow,
  ShiftNoteRow,
  ShiftNoteStatus,
} from '@/lib/db';
import { type MentionCandidate, namesOf } from '@/lib/mentions';
import {
  canEditNote,
  canReply,
  canSetStatus,
  canTouchReply,
  isShiftNoteStatus,
  SHIFT_NOTE_STATUSES,
  statusLabel,
} from '@/lib/shift-notes/access';
import { diffWords } from '@/lib/shift-notes/diff';
import {
  ACCEPT_ATTRIBUTE,
  checkFile,
  downscaleImage,
  MAX_ATTACHMENTS_PER_NOTE,
} from '@/lib/shift-notes/media';
import { noteMentionPeople, SHIFT_NOTE_MENTION_PEOPLE_URL } from '@/lib/shift-notes/mentions';
import {
  foldPage,
  LOG_PAGE,
  LOG_PAGE_MAX,
  type LogFilters,
  type LogSlice,
  logUrl,
  type ThreadInfo,
} from '@/lib/shift-notes/paging';
import {
  canReact,
  groupReactions,
  REACTION_EMOJI,
  type ShiftNoteReactionRow,
  toggleReaction,
} from '@/lib/shift-notes/reactions';
import { SHIFT_NOTES_TOPIC, shiftNotesViewerTopic } from '@/lib/shift-notes/realtime';
import { threadMatches } from '@/lib/shift-notes/search';
import { NOTE_BODY_MAX, REPLY_BODY_MAX } from '@/lib/shift-notes/validate';
import { type PeopleNames, personName } from '@/lib/sops/names';
import { BulkClassify } from './BulkClassify';
import {
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  EditIcon,
  ImageIcon,
  LockIcon,
  TrashIcon,
  UnlockIcon,
  WorkingSpinner,
} from './ChatIcons';
import { ComposerField, composerToolClass } from './ComposerField';
import { FilterMultiSelect } from './FilterMultiSelect';
import { MentionTextarea } from './MentionTextarea';
import {
  buttonClass,
  type CreatedShiftNote,
  formatDay,
  SHIFT_NOTE_CREATED_EVENT,
  ShiftNoteComposer,
  textareaClass,
  uploadWithProgress,
} from './ShiftNoteComposer';
import { ShiftNoteTemplates } from './ShiftNoteTemplates';
import { attachmentSrc, ShiftNoteViewer } from './ShiftNoteViewer';
import {
  CHIP_CLASS,
  hasSignal,
  SignalChips,
  SignalFilter,
  SignalList,
  SparkleIcon,
  useClassifications,
} from './Signals';
import { SopMarkdown } from './SopMarkdown';
import { StaffAvatar } from './StaffAvatar';
import { SwipeRow } from './SwipeRow';
import { SuggestionPanel } from './suggestions/SuggestionPanel';
import { useSuggestions } from './suggestions/useSuggestions';

const replyTextareaClass = `${compactInputClass} min-h-[60px] w-full`;
// The reply composer, drawn like Pyre Agent's: it grows with the text (where
// the browser can size a field to its content) and leaves room at the right
// for the send button that sits inside it.

// Notes and replies are written as markdown (links, lists, checklists) but
// sit in a card, so the renderer's paragraph margins are trimmed at the edges
// and a note's headings are kept to text size.
const NOTE_MARKDOWN_CLASS =
  'mt-2 break-words [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_h2]:mt-3 [&_h2]:text-base [&_h3]:mt-3 [&_h3]:text-sm [&_h4]:mt-3 [&_h4]:text-sm [&_p]:my-2';
const REPLY_MARKDOWN_CLASS = NOTE_MARKDOWN_CLASS.replace('mt-2 ', 'mt-1 ');

/** The day a note was posted, on the studio's wall clock (YYYY-MM-DD). */
function postedDay(note: Pick<ShiftNoteRow, 'created_at'>): string {
  return utcToEastern(note.created_at).date;
}

/** Newest post first. */
function newestFirst(a: ShiftNoteRow, b: ShiftNoteRow): number {
  return b.created_at.localeCompare(a.created_at);
}

const STATUS_OPTIONS = SHIFT_NOTE_STATUSES.map((status) => ({
  value: status,
  label: statusLabel(status),
}));

/** Badge colours per status: quiet while open, gold while owed, sage once done. */
const statusBadgeClass: Record<ShiftNoteStatus, string> = {
  open: 'border-white/15 text-white/40',
  todo: 'border-[var(--pyre-gold)]/50 bg-[var(--pyre-gold)]/10 text-[var(--pyre-gold)]',
  resolved: 'border-[var(--pyre-sage)]/50 bg-[var(--pyre-sage)]/10 text-[var(--pyre-sage)]',
};

/**
 * What an activity event says, after the actor's name: "moved this from Open
 * to To do", "edited the text". Comments render as themselves, not here.
 */
function describeEvent(entry: ShiftNoteReplyRow): string {
  const data = entry.data ?? {};
  switch (entry.kind) {
    case 'status':
      if (!data.to) return 'changed the status';
      return data.from
        ? `moved this from ${statusLabel(data.from)} to ${statusLabel(data.to)}`
        : `marked this ${statusLabel(data.to)}`;
    case 'edit': {
      // A visibility flip reads as its own action; text and date as edits.
      const fields = data.fields ?? [];
      const shared =
        fields.includes('admin_only') && data.after?.admin_only !== undefined
          ? data.after.admin_only
            ? 'made this admins only'
            : 'shared this with everyone'
          : null;
      const parts = fields
        .filter((f) => f !== 'admin_only')
        .map((f) =>
          f === 'body'
            ? 'the text'
            : data.before?.note_date && data.after?.note_date
              ? `the shift date from ${formatDay(data.before.note_date)} to ${formatDay(data.after.note_date)}`
              : 'the shift date'
        );
      const edited = parts.length > 0 ? `edited ${parts.join(' and ')}` : null;
      return [edited, shared].filter(Boolean).join(' and ') || 'edited the note';
    }
    case 'suggestion':
      return data.action === 'approved'
        ? 'approved a suggestion'
        : data.action === 'dismissed'
          ? 'dismissed a suggestion'
          : 'decided a suggestion';
    default:
      return '';
  }
}

/** The status button's face: the note's status as a circle, empty, dotted or ticked. */
function StatusIcon({ status }: { status: ShiftNoteStatus }) {
  if (status === 'resolved') return <CircleCheckIcon />;
  return status === 'todo' ? <CircleDotIcon /> : <CircleIcon />;
}

function StatusBadge({ status }: { status: ShiftNoteStatus }) {
  return <span className={`${CHIP_CLASS} ${statusBadgeClass[status]}`}>{statusLabel(status)}</span>;
}

/** Marks a note only the admins (and its author) can see; shared notes carry no chip. */
function AdminOnlyBadge() {
  return (
    <span
      className={`${CHIP_CLASS} border-[var(--pyre-red)]/40 text-[var(--pyre-red)]`}
      title="Only admins and the note's author can see this note"
    >
      Admins only
    </span>
  );
}

interface Viewer {
  email: string;
  isAdmin: boolean;
}

/** Whose notes came back: the whole log (admins), or the shared notes plus this person's own. */
type Scope = 'all' | 'shared';

/** The log's one read; lib/client/pageData warms it when a link here is hovered. */
const LOG_URL = '/api/admin/shift-notes';

interface LogResponse {
  notes: ShiftNoteRow[];
  attachments?: Record<string, ShiftNoteAttachmentRow[]>;
  replies?: Record<string, ShiftNoteReplyRow[]>;
  /** What of each thread did not come with the page (history, earlier comments). */
  threads?: Record<string, ThreadInfo>;
  reactions?: Record<string, ShiftNoteReactionRow[]>;
  people?: PeopleNames;
  /** Where the next page starts; null (or absent) at the end of the log. */
  nextCursor?: string | null;
  /** Everyone who has written a note the viewer can read (first page only). */
  authors?: string[];
  viewer?: Viewer;
  scope?: Scope;
  classifications?: Record<string, ClassificationView>;
  suggestionsEnabled?: boolean;
}

/** What the bulk panel chooses from: every note in brief (admins; read when the panel opens). */
const INDEX_URL = `${LOG_URL}?view=index`;

interface IndexResponse {
  notes: Pick<ShiftNoteRow, 'id' | 'author_email' | 'status' | 'note_date'>[];
  classifications: Record<string, ClassificationView>;
}

type Slice = LogSlice<
  ShiftNoteRow,
  ShiftNoteAttachmentRow,
  ShiftNoteReplyRow,
  ShiftNoteReactionRow
>;

const EMPTY_SLICE: Slice = {
  notes: [],
  attachments: {},
  replies: {},
  reactions: {},
  threads: {},
  nextCursor: null,
};

const NO_FILTERS: LogFilters = { statuses: [], authors: [], signals: [], term: '' };

/** How long the filters rest before the server is asked (the list narrows at once meanwhile). */
const FILTER_SETTLE_MS = 250;

const NOTE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const quietLinkClass =
  'font-mono text-[10px] uppercase tracking-wide text-white/40 hover:text-white';

async function requestJson<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as T;
}

/** What a note's PATCH route answers: the note, and the history entries the change wrote. */
interface NotePatchResponse {
  note: ShiftNoteRow;
  activity?: ShiftNoteReplyRow[];
  people: PeopleNames;
  classification?: ClassificationView;
}

export function ShiftNotes() {
  // The log is cached across navigations (lib/client/cachedJson): coming
  // back paints the last-known notes at once and revalidates behind them.
  // The island keeps working state per piece (notes, media, threads, names)
  // because the mutations below touch them one at a time; the response is
  // folded into that state when it lands, and the state is mirrored back
  // into the cache so what was changed here is what shows on return.
  //
  // The log comes a page at a time (lib/shift-notes/paging): the hook reads
  // the first page for the filters in force, scrolling reads the next ones,
  // and a live change re-reads what is loaded. Filters go to the server,
  // once they have rested a moment, so they cover the whole log.
  const [serverFilters, setServerFilters] = useState<LogFilters>(() => {
    if (typeof window === 'undefined') return NO_FILTERS;
    const q = new URLSearchParams(window.location.search).get('q')?.trim();
    return q ? { ...NO_FILTERS, term: q } : NO_FILTERS;
  });
  // A link to one note (#note-<id>) asks for it with the first page, wherever it sits.
  const [include] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const id = window.location.hash.replace(/^#note-/, '');
    return NOTE_ID.test(id) ? id : null;
  });
  const url = useMemo(() => logUrl(LOG_URL, serverFilters, { include }), [serverFilters, include]);
  const log = useCachedJson<LogResponse>(url);
  // Who a note or a reply may @-mention: the page's holders, narrowed per
  // note by who can read it (lib/shift-notes/mentions). Their names also
  // draw the mentions in text the server hasn't named yet.
  const holders = useCachedJson<{ people: MentionCandidate[] }>(SHIFT_NOTE_MENTION_PEOPLE_URL);
  const mentionCandidates = holders.data?.people ?? [];
  const [notes, setNotes] = useState<ShiftNoteRow[]>([]);
  const [attachments, setAttachments] = useState<Record<string, ShiftNoteAttachmentRow[]>>({});
  // Each note's thread, in writing order (only the replies this viewer may see).
  const [replies, setReplies] = useState<Record<string, ShiftNoteReplyRow[]>>({});
  // What of each thread is still on the server: its history and its earlier
  // comments, as counts. A note with no entry here has its thread whole.
  const [threadInfo, setThreadInfo] = useState<Record<string, ThreadInfo>>({});
  // Where the next page of notes starts; null once the log is loaded to its end.
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  // Everyone who has written a note, for the Person filter (not only the loaded pages' authors).
  const [allAuthors, setAllAuthors] = useState<string[]>([]);
  // The URL the notes on screen were read from; behind `url` while new filters load.
  const [shownUrl, setShownUrl] = useState<string | null>(null);
  // The bulk panel's own read of the whole log, in brief, once it has been opened.
  const [bulkOpened, setBulkOpened] = useState(false);
  // Emoji reactions per note: the note's own (reply_id null) and its comments'.
  const [reactions, setReactions] = useState<Record<string, ShiftNoteReactionRow[]>>({});
  const [names, setNames] = useState<PeopleNames>({});
  // Which note's media is open in the lightbox, and which item within it.
  const [lightbox, setLightbox] = useState<{ noteId: string; index: number } | null>(null);
  const [viewer, setViewer] = useState<Viewer>({ email: '', isAdmin: false });
  const [scope, setScope] = useState<Scope>('shared');

  // Live: a note, reply, edit or status change made by someone else refetches
  // the log. Shared notes arrive on one channel; admin-only notes on the
  // admins' channel or the author's own, so nobody hears about a note they
  // cannot read (lib/shift-notes/realtime).
  const refreshLoadedRef = useRef<() => void>(() => {});
  useBroadcastTopic(SHIFT_NOTES_TOPIC, () => refreshLoadedRef.current());
  useBroadcastTopic(shiftNotesViewerTopic(viewer), () => refreshLoadedRef.current());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // What's uploading onto an existing note right now, by note id — e.g.
  // "2 of 3: uploading IMG_2041.jpg — 63%".
  const [noteUpload, setNoteUpload] = useState<Record<string, string | null>>({});

  // Inline edit (one note at a time).
  const [editId, setEditId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');

  // Reply composer per note (draft text and, for admins, the private flag),
  // and the one reply being edited inline.
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyPrivate, setReplyPrivate] = useState<Record<string, boolean>>({});
  const [replyEditId, setReplyEditId] = useState<string | null>(null);
  const [replyEditBody, setReplyEditBody] = useState('');

  // Which notes have their history (every entry but comments: status
  // changes, edits, classifier reads) expanded. Closed by default so a
  // note's card stays about the note and its conversation.
  const [historyOpen, setHistoryOpen] = useState<Record<string, boolean>>({});

  // Filters.
  // Each is a multi-select; an empty set means no filtering.
  const [personFilter, setPersonFilter] = useState<ReadonlySet<string>>(new Set());
  const [statusFilter, setStatusFilter] = useState<ReadonlySet<ShiftNoteStatus>>(new Set());
  const [signalFilter, setSignalFilter] = useState<ReadonlySet<SignalType>>(new Set());

  /**
   * Re-read one note and its thread from the server — once the classifier
   * has answered, its reading is in the thread and the note may have moved
   * to To do or Resolved.
   */
  // Notes whose whole thread someone asked for (history opened, earlier
  // replies shown): a re-read of the log leaves those threads whole.
  const wholeThreadsRef = useRef(new Set<string>());
  // Replies being saved. A read that overlaps one may or may not have it, and
  // would swap the row on screen for a new one (a tap in progress is lost) or
  // drop it: that read is set aside, and taken again once the save is in.
  const replySaves = useRef({ out: 0, begun: 0, readAgain: new Map<string, () => void>() });
  const metReplySave = useCallback((begun: number, key: string, again: () => void): boolean => {
    const saves = replySaves.current;
    if (saves.out > 0) saves.readAgain.set(key, again);
    else if (saves.begun !== begun) again();
    else return false;
    return true;
  }, []);
  const refreshThread = useCallback(
    async (noteId: string, options?: { keepWhole?: boolean }) => {
      if (options?.keepWhole) wholeThreadsRef.current.add(noteId);
      const { begun } = replySaves.current;
      try {
        const res = await fetch(
          `/api/admin/shift-note-replies?noteId=${encodeURIComponent(noteId)}`
        );
        if (!res.ok) return;
        const data = (await res.json()) as {
          note: ShiftNoteRow;
          replies: ShiftNoteReplyRow[];
          people: PeopleNames;
        };
        if (metReplySave(begun, noteId, () => void refreshThread(noteId))) return;
        setNames((prev) => ({ ...prev, ...data.people }));
        setNotes((prev) => prev.map((n) => (n.id === noteId ? data.note : n)));
        setReplies((prev) => ({ ...prev, [noteId]: data.replies }));
        // The thread is whole now: nothing of it is left to count.
        setThreadInfo((prev) => {
          if (!prev[noteId]) return prev;
          const { [noteId]: _whole, ...rest } = prev;
          return rest;
        });
      } catch {
        // The entry is saved; it shows on the next load.
      }
    },
    [metReplySave]
  );

  // What the suggestion agent proposes per note — admins only, like the
  // signals. A decision is recorded in the note's history, so re-read it.
  const suggestions = useSuggestions('shift_note', viewer.isAdmin, (noteId) => {
    void refreshThread(noteId);
  });
  const { refresh: refreshSuggestions, remove: removeSuggestions } = suggestions;
  // Whether the AI button also asks for suggestions: they can be switched off in Settings.
  const [canSuggest, setCanSuggest] = useState(false);

  // What the classifier found per note — admins only; the server sends
  // nothing to anyone else, and this fetches nothing for them. Each finished
  // read is also an entry in the note's thread, and may triage the note; the
  // worker does both just after the answer, so give it a moment before
  // reading the note back. A finished read may also have started the
  // suggestion agent on the note (the AI button asks for that, and automatic
  // suggestions may), filed just after the answer, so look for its run.
  const signals = useClassifications('shift_note', viewer.isAdmin, (noteId, view) => {
    if (view.state === 'done') {
      window.setTimeout(() => void refreshThread(noteId), 1_000);
      window.setTimeout(() => void refreshSuggestions([noteId]), 2_000);
      window.setTimeout(() => void refreshSuggestions([noteId]), 6_000);
    }
  });
  const { reset: resetSignals, merge: mergeSignals, remove: removeSignals } = signals;
  const [query, setQuery] = useState('');

  // Arriving from the global search: ?q= seeds the filter and #note-<id>
  // names the note to scroll to once the log has rendered.
  const landOnRef = useRef<string | null>(null);
  /** People a link named for the Person filter, until the log says who they are. */
  const linkedAuthors = useRef<string[]>([]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const q = params.get('q')?.trim();
    if (q) setQuery(q);
    const hash = window.location.hash;
    if (hash.startsWith('#note-')) landOnRef.current = hash.slice(1);
    // A link can also set the filters: ?status=open,todo and ?author=Sam,Casey
    // (names; who they are is worked out once the log says who has written).
    const statuses = listParam(params, 'status').filter(isShiftNoteStatus);
    if (statuses.length > 0) setStatusFilter(new Set(statuses));
    linkedAuthors.current = listParam(params, 'author');
  }, []);
  useEffect(() => {
    if (linkedAuthors.current.length === 0 || allAuthors.length === 0) return;
    const found = matchPeople(
      linkedAuthors.current,
      allAuthors,
      (email) => email,
      (email) => names[email]
    );
    // Names arrive with the first page; wait for them rather than match on emails alone.
    if (found.length === 0 && Object.keys(names).length === 0) return;
    linkedAuthors.current = [];
    if (found.length > 0) setPersonFilter(new Set(found));
  }, [allAuthors, names]);

  // What is loaded, as one value, for folding a page into it (the pieces
  // live in their own state because the mutations touch them one at a time).
  const sliceRef = useRef<Slice>(EMPTY_SLICE);
  sliceRef.current = { notes, attachments, replies, reactions, threads: threadInfo, nextCursor };
  const urlRef = useRef(url);
  urlRef.current = url;
  const filtersRef = useRef(serverFilters);
  filtersRef.current = serverFilters;

  /**
   * Fold a piece of the log into the working state: the first page for the
   * filters in force ('replace'), the top read again ('refresh'), or the
   * next page down ('append'). See foldPage.
   */
  const applyPage = useCallback(
    (data: LogResponse, mode: 'replace' | 'refresh' | 'append') => {
      const whole = wholeThreadsRef.current;
      const next = foldPage(
        sliceRef.current,
        {
          notes: data.notes,
          attachments: data.attachments ?? {},
          replies: data.replies ?? {},
          reactions: data.reactions ?? {},
          threads: data.threads ?? {},
          nextCursor: data.nextCursor ?? null,
        },
        mode,
        whole
      );
      // Two pages folded back to back build on each other, not on the last render.
      sliceRef.current = next;
      setNotes(next.notes);
      setAttachments(next.attachments);
      setReplies(next.replies);
      setReactions(next.reactions);
      setThreadInfo(next.threads);
      setNextCursor(next.nextCursor);
      if (mode === 'replace') {
        setNames(data.people ?? {});
        resetSignals(data.classifications);
      } else {
        setNames((prev) => ({ ...prev, ...data.people }));
        for (const [id, view] of Object.entries(data.classifications ?? {})) mergeSignals(id, view);
      }
      if (data.authors) setAllAuthors(data.authors);
      if (data.viewer) setViewer(data.viewer);
      if (data.scope) setScope(data.scope);
      if (data.suggestionsEnabled !== undefined) setCanSuggest(data.suggestionsEnabled === true);
      if (data.viewer?.isAdmin) void refreshSuggestions(data.notes.map((n) => n.id));
      // A thread that is open whole kept its entries; read it again in full.
      for (const note of data.notes) {
        if (whole.has(note.id)) void refreshThread(note.id);
      }
    },
    [resetSignals, mergeSignals, refreshSuggestions, refreshThread]
  );

  // Each response of the hook — the cached one on mount, then every
  // revalidation, then the first page of new filters — is folded in. The ref
  // keeps the same response from being folded in twice (the mirror below
  // never changes `log.data`, so a response is only ever seen here once).
  // The first response for a URL is the log; a later one refreshes its top.
  const hydratedRef = useRef<LogResponse | null>(null);
  const hydratedUrlRef = useRef<string | null>(null);
  const { data: logData } = log;
  useEffect(() => {
    if (!logData || logData === hydratedRef.current) return;
    hydratedRef.current = logData;
    const mode = hydratedUrlRef.current === url ? 'refresh' : 'replace';
    hydratedUrlRef.current = url;
    setShownUrl(url);
    setMoreFailed(false);
    applyPage(logData, mode);
  }, [logData, url, applyPage]);

  // Mirror what was changed here back into the cache (without touching the
  // hook's own data, which would read as a new response), so leaving and
  // coming back paints the log as it was left — every page that was loaded —
  // not as it was first loaded.
  const { classifications: signalViews } = signals;
  useEffect(() => {
    const base = hydratedRef.current;
    const key = hydratedUrlRef.current;
    if (!base || !key) return;
    primeJson(key, {
      ...base,
      notes,
      attachments,
      replies,
      reactions,
      threads: threadInfo,
      nextCursor,
      people: names,
      ...(base.classifications ? { classifications: signalViews } : {}),
    });
  }, [notes, attachments, replies, reactions, threadInfo, nextCursor, names, signalViews]);

  // Live: read what is loaded again, from the top (up to LOG_PAGE_MAX notes),
  // and fold it in. Only the newest of overlapping reads counts.
  const refreshSeq = useRef(0);
  const refreshLoaded = useCallback(async () => {
    const forUrl = urlRef.current;
    const seq = ++refreshSeq.current;
    const { begun } = replySaves.current;
    const limit = Math.min(LOG_PAGE_MAX, Math.max(LOG_PAGE, sliceRef.current.notes.length));
    try {
      const res = await fetch(logUrl(LOG_URL, filtersRef.current, { include, limit }));
      if (!res.ok) return;
      const data = (await res.json()) as LogResponse;
      // New filters, or a newer read, superseded this one.
      if (urlRef.current !== forUrl || hydratedUrlRef.current !== forUrl) return;
      if (seq !== refreshSeq.current) return;
      if (metReplySave(begun, 'log', () => refreshLoadedRef.current())) return;
      applyPage(data, 'refresh');
    } catch {
      // The next change, or the next visit, reads it again.
    }
  }, [applyPage, include, metReplySave]);
  refreshLoadedRef.current = () => void refreshLoaded();

  /** Read the next page of older notes. */
  const loadingMoreRef = useRef(false);
  const loadMore = useCallback(async () => {
    const cursor = sliceRef.current.nextCursor;
    const forUrl = urlRef.current;
    if (!cursor || loadingMoreRef.current || hydratedUrlRef.current !== forUrl) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const data = await requestJson<LogResponse>(
        logUrl(LOG_URL, filtersRef.current, { before: cursor }),
        {}
      );
      if (urlRef.current === forUrl) {
        setMoreFailed(false);
        applyPage(data, 'append');
      }
    } catch {
      // Stop reading ahead on its own; the button below asks again.
      setMoreFailed(true);
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [applyPage]);

  // The next page is read as the end of the loaded notes comes near.
  const moreRef = useRef<HTMLDivElement | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: shownUrl re-arms the watch once new filters have loaded
  useEffect(() => {
    const el = moreRef.current;
    if (!el || !nextCursor || loadingMore || moreFailed) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: '600px' }
    );
    watch.observe(el);
    return () => watch.disconnect();
  }, [nextCursor, loadingMore, moreFailed, loadMore, shownUrl]);

  const bulkIndex = useCachedJson<IndexResponse>(viewer.isAdmin && bulkOpened ? INDEX_URL : null, {
    freshMs: 0,
  });
  const bulkClassifications = useMemo(
    () => ({ ...bulkIndex.data?.classifications, ...signalViews }),
    [bulkIndex.data, signalViews]
  );

  const loading = log.loading;

  // Once the log has painted, scroll to the note a search result pointed at.
  // The hash alone can't do it: the notes arrive after the page does.
  useEffect(() => {
    if (loading || notes.length === 0 || !landOnRef.current) return;
    const target = document.getElementById(landOnRef.current);
    landOnRef.current = null;
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [loading, notes]);

  /** Insert `note` into local state at its place, newest post first. */
  const mergeNote = useCallback((note: ShiftNoteRow, people: PeopleNames) => {
    setNames((prev) => ({ ...prev, ...people }));
    setNotes((prev) => [...prev.filter((n) => n.id !== note.id), note].sort(newestFirst));
  }, []);

  // Every new note — from the composer above or the header's quick-add
  // modal — is announced on the document; fold it into the log.
  useEffect(() => {
    const onCreated = (event: Event) => {
      const {
        note,
        attachments: added,
        people,
        classification,
      } = (event as CustomEvent<CreatedShiftNote>).detail;
      mergeNote(note, people);
      mergeSignals(note.id, classification);
      if (added.length > 0) setAttachments((prev) => ({ ...prev, [note.id]: added }));
    };
    document.addEventListener(SHIFT_NOTE_CREATED_EVENT, onCreated);
    return () => document.removeEventListener(SHIFT_NOTE_CREATED_EVENT, onCreated);
  }, [mergeNote, mergeSignals]);

  /** Add media to an existing note (author-or-admin, re-checked server-side). */
  const attachTo = async (noteId: string, list: FileList | null) => {
    if (!list || list.length === 0) return;
    setError(null);
    setNotice(null);
    try {
      const files = Array.from(list);
      for (const [index, original] of files.entries()) {
        const problem = checkFile(original);
        if (problem) {
          setError(problem);
          continue;
        }
        const prefix = files.length > 1 ? `${index + 1} of ${files.length}: ` : '';
        const label = (pct: number) => `${prefix}uploading ${original.name} — ${pct}%`;
        setNoteUpload((prev) => ({ ...prev, [noteId]: label(0) }));
        try {
          const file = await downscaleImage(original);
          const form = new FormData();
          form.set('noteId', noteId);
          form.set('file', file);
          const { promise } = uploadWithProgress(form, (pct) =>
            setNoteUpload((prev) => ({ ...prev, [noteId]: label(pct) }))
          );
          const attachment = await promise;
          setAttachments((prev) => ({
            ...prev,
            [noteId]: [...(prev[noteId] ?? []), attachment],
          }));
        } catch (e) {
          // Stop at the first failure so the rest can be retried from the
          // note's own add-media button.
          setError(e instanceof Error ? e.message : 'Upload failed');
          break;
        }
      }
    } finally {
      setNoteUpload((prev) => ({ ...prev, [noteId]: null }));
    }
  };

  // Leaving the page mid-transfer kills the upload; warn only then. (The
  // composer guards its own uploads the same way.)
  const uploadsInFlight = Object.values(noteUpload).some(Boolean);
  useEffect(() => {
    if (!uploadsInFlight) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [uploadsInFlight]);

  const removeAttachment = async (attachment: ShiftNoteAttachmentRow) => {
    if (
      !(await confirmAction({
        title: `Remove ${attachment.file_name}?`,
        body: 'This cannot be undone.',
        confirmLabel: 'Remove',
        danger: true,
      }))
    )
      return;
    setError(null);
    // Attachments in the log always belong to a note; staged rows (null
    // note_id) live in the composer chips, not here.
    const noteId = attachment.note_id;
    await optimistic(
      setAttachments,
      (prev) =>
        noteId
          ? { ...prev, [noteId]: (prev[noteId] ?? []).filter((a) => a.id !== attachment.id) }
          : prev,
      async () => {
        const res = await fetch(
          `/api/admin/shift-note-media?id=${encodeURIComponent(attachment.id)}`,
          { method: 'DELETE' }
        );
        if (!res.ok) throw new Error(await readError(res));
      },
      { onError: setError }
    );
  };

  /**
   * Change a note on the server after the log already shows the change:
   * the response's note replaces the guess, and the history entries the
   * change wrote join its thread. A refusal puts the note back.
   */
  const patchNote = (
    note: ShiftNoteRow,
    guess: Partial<ShiftNoteRow>,
    body: Record<string, unknown>,
    failure: string
  ) =>
    optimistic(
      setNotes,
      (prev) => prev.map((n) => (n.id === note.id ? { ...n, ...guess } : n)),
      async () => {
        const data = await requestJson<NotePatchResponse>('/api/admin/shift-notes', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: note.id, ...body }),
        });
        setNames((names) => ({ ...names, ...data.people }));
        for (const entry of data.activity ?? []) mergeReply(entry, data.people);
        if (data.classification) mergeSignals(data.note.id, data.classification);
        return data;
      },
      {
        reconcile: (prev, data) =>
          prev.map((n) => (n.id === note.id ? data.note : n)).sort(newestFirst),
        onError: (message) => setError(message || failure),
      }
    );

  const saveEdit = async () => {
    const note = editId ? notes.find((n) => n.id === editId) : null;
    if (!note) return;
    setError(null);
    setNotice(null);
    // The editor closes at once; the card shows the new text while the
    // server reads it (its classifier chips refill when that lands).
    setEditId(null);
    await patchNote(note, { body: editBody }, { body: editBody }, 'Failed to save the note');
  };

  const deleteNote = async (note: ShiftNoteRow) => {
    const hasMedia = (attachments[note.id]?.length ?? 0) > 0;
    const warning = hasMedia
      ? 'Delete this note? Its photos and video go with it. This cannot be undone.'
      : 'Delete this note? This cannot be undone.';
    if (!(await confirmAction({ title: warning, confirmLabel: 'Delete', danger: true }))) return;
    setError(null);
    setNotice(null);
    if (editId === note.id) setEditId(null);
    // The card goes at once and comes back if the server refuses; what hung
    // off it (media, thread, signals, suggestions) is only dropped once the
    // deletion is confirmed, since none of it shows without the card.
    const deleted = await optimistic(
      setNotes,
      (prev) => prev.filter((n) => n.id !== note.id),
      async () => {
        const res = await fetch(`/api/admin/shift-notes?id=${note.id}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(await readError(res));
        return true;
      },
      { onError: (message) => setError(message || 'Failed to delete the note') }
    );
    if (!deleted) return;
    setAttachments((prev) => {
      const { [note.id]: _gone, ...rest } = prev;
      return rest;
    });
    setReplies((prev) => {
      const { [note.id]: _gone, ...rest } = prev;
      return rest;
    });
    setThreadInfo((prev) => {
      const { [note.id]: _gone, ...rest } = prev;
      return rest;
    });
    setReactions((prev) => {
      const { [note.id]: _gone, ...rest } = prev;
      return rest;
    });
    removeSignals(note.id);
    removeSuggestions(note.id);
  };

  const canTouch = (note: ShiftNoteRow) => canEditNote(note, viewer);

  /** Switch who can see a note: everyone with the page, or the admins (re-checked server-side). */
  const setAdminOnly = async (note: ShiftNoteRow, adminOnly: boolean) => {
    if (adminOnly === note.admin_only) return;
    setError(null);
    setNotice(null);
    await patchNote(
      note,
      { admin_only: adminOnly },
      { adminOnly },
      'Failed to change who can see the note'
    );
  };

  /** Admin triage: flip a note's status (re-checked server-side). */
  const setStatus = async (note: ShiftNoteRow, status: ShiftNoteStatus) => {
    if (status === note.status) return;
    setError(null);
    setNotice(null);
    await patchNote(note, { status }, { status }, 'Failed to update the status');
  };

  /** Put `reply` into its note's thread at its place in writing order. */
  const mergeReply = (reply: ShiftNoteReplyRow, people: PeopleNames) => {
    setNames((prev) => ({ ...prev, ...people }));
    setReplies((prev) => ({
      ...prev,
      [reply.note_id]: [
        ...(prev[reply.note_id] ?? []).filter((r) => r.id !== reply.id),
        reply,
      ].sort((a, b) => a.created_at.localeCompare(b.created_at)),
    }));
  };

  /** One reply's row, changed on the server after the thread already shows it. */
  const patchReply = (
    reply: ShiftNoteReplyRow,
    guess: Partial<ShiftNoteReplyRow>,
    body: Record<string, unknown>,
    failure: string
  ) =>
    optimistic(
      setReplies,
      (prev) => ({
        ...prev,
        [reply.note_id]: (prev[reply.note_id] ?? []).map((r) =>
          r.id === reply.id ? { ...r, ...guess } : r
        ),
      }),
      async () => {
        const data = await requestJson<{ reply: ShiftNoteReplyRow; people: PeopleNames }>(
          '/api/admin/shift-note-replies',
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: reply.id, ...body }),
          }
        );
        setNames((names) => ({ ...names, ...data.people }));
        return data;
      },
      {
        reconcile: (prev, data) => ({
          ...prev,
          [reply.note_id]: (prev[reply.note_id] ?? []).map((r) =>
            r.id === reply.id ? data.reply : r
          ),
        }),
        onError: (message) => setError(message || failure),
      }
    );

  const addReply = async (note: ShiftNoteRow) => {
    const draft = (replyDrafts[note.id] ?? '').trim();
    if (!draft) return;
    setError(null);
    setNotice(null);
    const isPrivate = viewer.isAdmin && !!replyPrivate[note.id];
    // The composer clears and the comment joins the thread at once, under a
    // temporary id the server's row replaces; a refusal takes it back out.
    setReplyDrafts((prev) => ({ ...prev, [note.id]: '' }));
    setReplyPrivate((prev) => ({ ...prev, [note.id]: false }));
    const now = new Date().toISOString();
    const pending: ShiftNoteReplyRow = {
      id: tempId(),
      note_id: note.id,
      kind: 'comment',
      body: draft,
      author_email: viewer.email,
      is_private: isPrivate,
      data: null,
      updated_by: null,
      created_at: now,
      updated_at: now,
    };
    const saves = replySaves.current;
    saves.out += 1;
    saves.begun += 1;
    await optimistic(
      setReplies,
      (prev) => ({ ...prev, [note.id]: [...(prev[note.id] ?? []), pending] }),
      async () => {
        const data = await requestJson<{ reply: ShiftNoteReplyRow; people: PeopleNames }>(
          '/api/admin/shift-note-replies',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ noteId: note.id, body: draft, isPrivate }),
          }
        );
        setNames((names) => ({ ...names, ...data.people }));
        return data;
      },
      {
        reconcile: (prev, data) => ({
          ...prev,
          [note.id]: [
            ...settleRow(prev[note.id] ?? [], pending.id, data.reply).filter(
              (r) => r.id !== data.reply.id
            ),
            data.reply,
          ].sort((a, b) => a.created_at.localeCompare(b.created_at)),
        }),
        onError: (message) => {
          setError(message || 'Failed to add the reply');
          // Hand the words back so they are not lost.
          setReplyDrafts((prev) => ({ ...prev, [note.id]: draft }));
          setReplyPrivate((prev) => ({ ...prev, [note.id]: isPrivate }));
        },
      }
    );
    saves.out -= 1;
    if (saves.out > 0) return;
    const reads = [...saves.readAgain.values()];
    saves.readAgain.clear();
    for (const read of reads) read();
  };

  const saveReplyEdit = async () => {
    const reply = replyEditId
      ? Object.values(replies)
          .flat()
          .find((r) => r.id === replyEditId)
      : null;
    if (!reply) return;
    setError(null);
    setNotice(null);
    setReplyEditId(null);
    await patchReply(
      reply,
      { body: replyEditBody },
      { body: replyEditBody },
      'Failed to save the reply'
    );
  };

  /** Admin-only: move a reply between the shared thread and the admins. */
  const toggleReplyPrivate = async (reply: ShiftNoteReplyRow) => {
    setError(null);
    await patchReply(
      reply,
      { is_private: !reply.is_private },
      { isPrivate: !reply.is_private },
      'Failed to update the reply'
    );
  };

  const deleteReply = async (reply: ShiftNoteReplyRow) => {
    if (
      !(await confirmAction({
        title: 'Delete this reply?',
        body: 'This cannot be undone.',
        confirmLabel: 'Delete',
        danger: true,
      }))
    )
      return;
    setError(null);
    if (replyEditId === reply.id) setReplyEditId(null);
    await optimistic(
      setReplies,
      (prev) => ({
        ...prev,
        [reply.note_id]: (prev[reply.note_id] ?? []).filter((r) => r.id !== reply.id),
      }),
      async () => {
        const res = await fetch(`/api/admin/shift-note-replies?id=${reply.id}`, {
          method: 'DELETE',
        });
        if (!res.ok) throw new Error(await readError(res));
      },
      { onError: (message) => setError(message || 'Failed to delete the reply') }
    );
    // Its reactions went with it on the server (a cascade).
    setReactions((prev) => ({
      ...prev,
      [reply.note_id]: (prev[reply.note_id] ?? []).filter((r) => r.reply_id !== reply.id),
    }));
  };

  /**
   * Press an emoji on a note (replyId null) or on one of its comments: the
   * viewer's reaction goes on, or comes off if it was there. Drawn at once;
   * the server's answer for that target replaces the guess.
   */
  const toggleReactionOn = async (noteId: string, replyId: string | null, emoji: string) => {
    setError(null);
    const sameTarget = (r: ShiftNoteReactionRow) => r.reply_id === replyId;
    await optimistic(
      setReactions,
      (prev) => ({
        ...prev,
        [noteId]: toggleReaction(
          prev[noteId] ?? [],
          { noteId, replyId },
          emoji,
          viewer.email,
          tempId,
          new Date().toISOString()
        ),
      }),
      async () => {
        const data = await requestJson<{
          reactions: ShiftNoteReactionRow[];
          people: PeopleNames;
        }>('/api/admin/shift-note-reactions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ noteId, replyId, emoji }),
        });
        setNames((names) => ({ ...names, ...data.people }));
        return data;
      },
      {
        reconcile: (prev, data) => ({
          ...prev,
          [noteId]: [...(prev[noteId] ?? []).filter((r) => !sameTarget(r)), ...data.reactions],
        }),
        onError: (message) => setError(message || 'Failed to react'),
      }
    );
  };

  // Author options for the filter, ordered by display name.
  const authorOptions = useMemo(() => {
    const set = new Set([...allAuthors, ...notes.map((n) => n.author_email)]);
    return [...set]
      .map((email) => ({ value: email, label: personName(email, names) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [allAuthors, notes, names]);

  // The trimmed term drives both the filter and the highlight, so what marks
  // is exactly what matched.
  const term = query.trim();

  const mentionNames = useMemo(
    () => ({ ...namesOf(mentionCandidates), ...names }),
    [mentionCandidates, names]
  );

  const visible = useMemo(() => {
    return notes.filter((note) => {
      if (personFilter.size > 0 && !personFilter.has(note.author_email)) {
        return false;
      }
      if (statusFilter.size > 0 && !statusFilter.has(note.status)) return false;
      if (
        signalFilter.size > 0 &&
        ![...signalFilter].some((type) => hasSignal(signals.classifications[note.id], type))
      ) {
        return false;
      }
      // Same matcher as the highlight, so what filters is what marks. The
      // thread counts: a note answered in a reply is found by the answer.
      if (term && !threadMatches(note.body, replies[note.id] ?? [], term, viewer)) return false;
      return true;
    });
  }, [
    notes,
    replies,
    viewer,
    personFilter,
    statusFilter,
    signalFilter,
    signals.classifications,
    term,
  ]);

  // The same filters, sent to the server once they have rested, so they
  // reach the notes that are not loaded. Until its answer lands the filter
  // above narrows what is on screen.
  const filtering =
    personFilter.size > 0 || statusFilter.size > 0 || signalFilter.size > 0 || term !== '';
  useEffect(() => {
    const next: LogFilters = {
      statuses: [...statusFilter],
      authors: [...personFilter],
      signals: [...signalFilter],
      term,
    };
    const timer = window.setTimeout(
      () => setServerFilters((prev) => (logUrl('', prev) === logUrl('', next) ? prev : next)),
      FILTER_SETTLE_MS
    );
    return () => window.clearTimeout(timer);
  }, [personFilter, statusFilter, signalFilter, term]);
  const settling = shownUrl !== url;

  // The lightbox browses one note's photos and videos (PDFs open in a tab).
  const viewable = useCallback(
    (noteId: string) =>
      (attachments[noteId] ?? []).filter((a) => a.kind === 'photo' || a.kind === 'video'),
    [attachments]
  );
  const lightboxItems = lightbox ? viewable(lightbox.noteId) : [];
  const closeLightbox = useCallback(() => setLightbox(null), []);
  const navigateLightbox = useCallback(
    (index: number) => setLightbox((prev) => (prev ? { ...prev, index } : prev)),
    []
  );

  // The day each note was posted (ET) → that day's notes, newest first.
  const byDay = useMemo(() => {
    const groups = new Map<string, ShiftNoteRow[]>();
    for (const note of visible) {
      const day = postedDay(note);
      const group = groups.get(day);
      if (group) group.push(note);
      else groups.set(day, [note]);
    }
    return [...groups.entries()];
  }, [visible]);

  if (loading) return <p className="font-mono text-xs text-white/40">Loading…</p>;
  if (!logData) {
    return (
      <p className="text-sm text-[var(--pyre-red)]">{log.error ?? 'Failed to load shift notes'}</p>
    );
  }

  return (
    <div className="space-y-6">
      <section className="rounded border border-white/10 bg-white/5 p-5 sm:p-6">
        <ShiftNoteComposer
          preloadTemplates
          onCreated={(_created, message) => {
            setError(null);
            setNotice(message);
          }}
        />
      </section>

      {/* The composer's templates: admins write and arrange them here. */}
      {viewer.isAdmin && <ShiftNoteTemplates />}

      {notice && (
        <p className="rounded border border-[var(--pyre-sage)]/40 bg-[var(--pyre-sage)]/10 px-3 py-2 text-sm text-[var(--pyre-sage)]">
          {notice}
        </p>
      )}
      {(error ?? signals.error ?? suggestions.error) && (
        <ErrorBanner>{error ?? signals.error ?? suggestions.error}</ErrorBanner>
      )}

      {(notes.length > 0 || filtering) && (
        <div className="flex flex-wrap items-center gap-3">
          <FilterMultiSelect
            placeholder="Person"
            options={authorOptions}
            selected={personFilter}
            onChange={setPersonFilter}
            className={compactSelectClass}
          />
          <FilterMultiSelect
            placeholder="Status"
            options={STATUS_OPTIONS}
            selected={statusFilter}
            onChange={setStatusFilter}
            className={compactSelectClass}
          />
          {viewer.isAdmin && (
            <SignalFilter
              className={compactSelectClass}
              value={signalFilter}
              onChange={setSignalFilter}
            />
          )}
          <input
            type="search"
            className={`${compactInputClass} min-w-48 flex-1`}
            placeholder="Search notes…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search shift notes"
          />
          {settling && (
            <span aria-busy className="font-mono text-[10px] text-white/40">
              Searching…
            </span>
          )}
        </div>
      )}

      {/* Admins can read old notes again — with its own filters, since what
          to reclassify is a different question from what to read. */}
      {viewer.isAdmin && (notes.length > 0 || filtering) && (
        <BulkClassify
          // The panel chooses from the whole log, read in brief when it opens.
          notes={bulkIndex.data?.notes ?? notes}
          classifications={bulkClassifications}
          onOpen={() => setBulkOpened(true)}
          names={names}
          authors={authorOptions.map((o) => o.value)}
          onRun={(ids, { suggest }) =>
            signals.rerunMany(ids, suggest ? { suggest: true } : undefined)
          }
          canSuggest={canSuggest}
        />
      )}

      {/* Said only when there is nothing to show: no notes yet, or none
          that match the filters. */}
      {(notes.length === 0 || byDay.length === 0) && (
        <p className="font-mono text-xs text-white/40">
          {byDay.length === 0 && (notes.length > 0 || filtering)
            ? settling || nextCursor
              ? 'Looking through the log…'
              : 'No notes match.'
            : scope === 'all'
              ? 'No notes yet — feedback, issues, and anything worth passing along land here as the team adds them.'
              : 'No notes yet — add one above whenever something comes up, no need to wait for the end of your shift.'}
        </p>
      )}

      {byDay.map(([date, dayNotes]) => (
        <section key={date} className="space-y-2">
          <h2 className="font-mono text-xs uppercase tracking-wide text-white/50">
            {formatDay(date)}
          </h2>
          {dayNotes.map((note) => (
            // An admin swipes a note left to resolve it, or to reopen one
            // already resolved: the same change as the status menu.
            <SwipeRow
              key={note.id}
              labelAt="top"
              // A mouse too: dragging sideways across a note swipes it rather
              // than selecting its text (double-click or shift-click selects).
              mouse
              // The other way has the agent read the note and its replies
              // again: the same as the AI button.
              right={
                !viewer.isAdmin ||
                !canTouch(note) ||
                editId === note.id ||
                signals.rerunning === note.id ||
                suggestions.runs[note.id]?.status === 'queued' ||
                suggestions.runs[note.id]?.status === 'running'
                  ? undefined
                  : {
                      label: canSuggest ? 'Run AI' : 'Reclassify',
                      tone: 'gold',
                      run: () =>
                        void signals.rerun(note.id, canSuggest ? { suggest: true } : undefined),
                    }
              }
              left={
                !canSetStatus(viewer) || editId === note.id
                  ? undefined
                  : note.status === 'resolved'
                    ? { label: 'Reopen', tone: 'gold', run: () => void setStatus(note, 'open') }
                    : {
                        label: 'Resolve',
                        tone: 'sage',
                        run: () => void setStatus(note, 'resolved'),
                      }
              }
            >
              <article
                id={`note-${note.id}`}
                className="scroll-mt-20 rounded border border-white/10 bg-white/5 p-3 target:border-[var(--pyre-gold)]/60"
              >
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="inline-flex items-center gap-2 self-center text-sm font-semibold">
                    <StaffAvatar
                      email={note.author_email}
                      name={personName(note.author_email, names)}
                      size="md"
                    />
                    {personName(note.author_email, names)}
                  </span>
                  <span className="font-mono text-[10px] text-white/40">
                    {etTime(note.created_at)}
                    {note.updated_by && ` · edited by ${personName(note.updated_by, names)}`}
                  </span>
                  {/* Status, then what the classifier found (admins only), on
                    one line: the status is often the classifier's call. */}
                  <span className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={note.status} />
                    {note.admin_only && <AdminOnlyBadge />}
                    {viewer.isAdmin && signals.classifications[note.id] && (
                      <>
                        <span
                          aria-hidden="true"
                          className="font-mono text-[10px] leading-4 text-white/20"
                        >
                          |
                        </span>
                        <SignalChips classification={signals.classifications[note.id]} />
                      </>
                    )}
                    {viewer.isAdmin && suggestions.pendingCount(note.id) > 0 && (
                      <a
                        href={`#note-${note.id}-suggestions`}
                        className={`${CHIP_CLASS} border-[var(--pyre-gold)]/50 text-[var(--pyre-gold)] hover:bg-[var(--pyre-gold)]/10`}
                      >
                        {suggestions.pendingCount(note.id)} suggested
                      </a>
                    )}
                  </span>
                  {canTouch(note) && editId !== note.id && (
                    <span className="ml-auto flex flex-wrap gap-2">
                      {/* Reads the note and, if no admin has set its status,
                        sorts it into To do or Resolved; then, when
                        suggestions are on, has the agent draft tasks,
                        comments, or SOP edits from it for review. It sits
                        with the note's other actions rather than the chips. */}
                      {viewer.isAdmin && (
                        <IconTip
                          label={
                            canSuggest
                              ? 'Read this note for anything actionable, mark it To do or Resolved unless an admin has set its status, and have the agent suggest tasks or SOP edits for you to review'
                              : 'Read this note for anything actionable and, unless an admin has set its status, mark it To do or Resolved'
                          }
                        >
                          <button
                            type="button"
                            className={`${buttonClass} flex items-center px-2 disabled:!opacity-100`}
                            disabled={
                              signals.rerunning === note.id ||
                              suggestions.runs[note.id]?.status === 'queued' ||
                              suggestions.runs[note.id]?.status === 'running'
                            }
                            aria-label={
                              canSuggest
                                ? 'Read this note and suggest tasks'
                                : signals.classifications[note.id]
                                  ? 'Reclassify note'
                                  : 'Classify note'
                            }
                            onClick={() =>
                              void signals.rerun(
                                note.id,
                                canSuggest ? { suggest: true } : undefined
                              )
                            }
                          >
                            {/* The knot while the note is being read, or the agent is on it. */}
                            {signals.rerunning === note.id ||
                            signals.classifications[note.id]?.state === 'pending' ||
                            suggestions.runs[note.id]?.status === 'queued' ||
                            suggestions.runs[note.id]?.status === 'running' ? (
                              <WorkingSpinner className="h-3.5 w-3.5 text-sky-400" />
                            ) : (
                              <SparkleIcon />
                            )}
                          </button>
                        </IconTip>
                      )}
                      {canSetStatus(viewer) && (
                        // An icon button whose click opens the browser's own
                        // picker: the select lies invisibly over the icon.
                        <IconTip label={`Status: ${statusLabel(note.status)}. Click to change it`}>
                          <span
                            className={`${iconButtonClass} relative focus-within:border-white/30 focus-within:text-white`}
                          >
                            <StatusIcon status={note.status} />
                            <select
                              className="absolute inset-0 h-full w-full cursor-pointer opacity-0 [&>option]:bg-[var(--pyre-black)]"
                              aria-label="Status"
                              value={note.status}
                              onChange={(e) =>
                                void setStatus(note, e.target.value as ShiftNoteStatus)
                              }
                            >
                              {SHIFT_NOTE_STATUSES.map((status) => (
                                <option key={status} value={status}>
                                  {statusLabel(status)}
                                </option>
                              ))}
                            </select>
                          </span>
                        </IconTip>
                      )}
                      <IconTip
                        label={
                          note.admin_only
                            ? 'Admins only. Share with everyone: let everyone with Shift Notes see this note'
                            : "Shared. Make admins only: keep this note to the admins and the note's author"
                        }
                      >
                        <button
                          type="button"
                          className={`${iconButtonClass} ${
                            note.admin_only
                              ? '!border-[var(--pyre-gold)]/60 !text-[var(--pyre-gold)]'
                              : ''
                          }`}
                          aria-label={note.admin_only ? 'Share with everyone' : 'Make admins only'}
                          onClick={() => void setAdminOnly(note, !note.admin_only)}
                        >
                          {note.admin_only ? <LockIcon /> : <UnlockIcon />}
                        </button>
                      </IconTip>
                      <IconTip label="Edit">
                        <button
                          type="button"
                          className={iconButtonClass}
                          aria-label="Edit note"
                          onClick={() => {
                            setEditId(note.id);
                            setEditBody(note.body);
                          }}
                        >
                          <EditIcon />
                        </button>
                      </IconTip>
                      <IconTip label="Delete">
                        <button
                          type="button"
                          className={`${iconButtonClass} hover:!border-[var(--pyre-red)]/60 hover:!text-[var(--pyre-red)]`}
                          aria-label="Delete note"
                          onClick={() => void deleteNote(note)}
                        >
                          <TrashIcon />
                        </button>
                      </IconTip>
                    </span>
                  )}
                </div>
                {editId === note.id ? (
                  <div className="mt-2 space-y-2">
                    <MentionTextarea
                      className={textareaClass}
                      maxLength={NOTE_BODY_MAX}
                      value={editBody}
                      onChange={setEditBody}
                      people={noteMentionPeople(mentionCandidates, note)}
                      aria-label="Edit note"
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className={goldButtonClass}
                        disabled={!editBody.trim()}
                        onClick={() => void saveEdit()}
                      >
                        Save
                      </button>
                      <button type="button" className={buttonClass} onClick={() => setEditId(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <SopMarkdown
                    content={note.body}
                    highlight={term}
                    lineBreaks
                    className={NOTE_MARKDOWN_CLASS}
                    mentions={mentionNames}
                  />
                )}
                {(attachments[note.id]?.length ?? 0) > 0 && (
                  <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {(attachments[note.id] ?? []).map((attachment) => {
                      const src = attachmentSrc(attachment);
                      const openViewer = () =>
                        setLightbox({
                          noteId: note.id,
                          index: Math.max(
                            0,
                            viewable(note.id).findIndex((a) => a.id === attachment.id)
                          ),
                        });
                      return (
                        <li
                          key={attachment.id}
                          className="rounded border border-white/10 bg-white/5 p-1.5"
                        >
                          {attachment.kind === 'photo' ? (
                            <button
                              type="button"
                              onClick={openViewer}
                              aria-label={`View ${attachment.file_name}`}
                              className="block w-full cursor-zoom-in"
                            >
                              <img
                                src={src}
                                alt={attachment.file_name}
                                loading="lazy"
                                className="h-24 w-full rounded object-cover"
                              />
                            </button>
                          ) : attachment.kind === 'video' ? (
                            <button
                              type="button"
                              onClick={openViewer}
                              aria-label={`Play ${attachment.file_name}`}
                              className="relative block w-full cursor-zoom-in"
                            >
                              <video
                                src={src}
                                muted
                                playsInline
                                preload="metadata"
                                tabIndex={-1}
                                className="pointer-events-none h-24 w-full rounded bg-black object-contain"
                              />
                              <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
                                <span className="rounded border border-white/40 bg-black/60 px-2 py-1 font-mono text-[10px] uppercase tracking-wide text-white">
                                  Play
                                </span>
                              </span>
                            </button>
                          ) : (
                            <a
                              href={src}
                              target="_blank"
                              rel="noreferrer"
                              className="flex h-24 w-full items-center justify-center rounded bg-white/5 font-mono text-xs uppercase tracking-wide text-white/40"
                            >
                              PDF
                            </a>
                          )}
                          <div className="mt-1 flex items-center gap-2 font-mono text-[10px] text-white/30">
                            <span className="min-w-0 flex-1 truncate" title={attachment.file_name}>
                              {attachment.file_name}
                            </span>
                            <a href={`${src}&download=1`} className="uppercase hover:text-white">
                              download
                            </a>
                            {canTouch(note) && (
                              <IconTip label="Remove">
                                <button
                                  type="button"
                                  className="hover:text-[var(--pyre-red)]"
                                  aria-label={`Remove ${attachment.file_name}`}
                                  onClick={() => void removeAttachment(attachment)}
                                >
                                  ✕
                                </button>
                              </IconTip>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {/* Adding photos or video is part of editing the note; an upload
                  still running after the editor closes keeps its progress line. */}
                {canTouch(note) &&
                  ((editId === note.id &&
                    (attachments[note.id]?.length ?? 0) < MAX_ATTACHMENTS_PER_NOTE) ||
                    !!noteUpload[note.id]) && (
                    <div className="mt-2 flex flex-wrap items-center gap-3">
                      {editId === note.id &&
                        (attachments[note.id]?.length ?? 0) < MAX_ATTACHMENTS_PER_NOTE && (
                          <IconTip label="Add photos / video">
                            <label className={`${iconButtonClass} cursor-pointer`}>
                              <ImageIcon />
                              <span className="sr-only">Add photos / video</span>
                              <input
                                type="file"
                                accept={ACCEPT_ATTRIBUTE}
                                multiple
                                className="hidden"
                                onChange={(e) => {
                                  void attachTo(note.id, e.target.files);
                                  e.target.value = '';
                                }}
                              />
                            </label>
                          </IconTip>
                        )}
                      {noteUpload[note.id] && (
                        <span aria-busy className="font-mono text-[10px] text-white/40">
                          {noteUpload[note.id]}
                        </span>
                      )}
                    </div>
                  )}
                <ReactionBar
                  groups={groupReactions(reactions[note.id] ?? [], null, viewer.email)}
                  names={names}
                  canReact={canReact(note, null, viewer)}
                  label="React to this note"
                  onToggle={(emoji) => void toggleReactionOn(note.id, null, emoji)}
                />
                {viewer.isAdmin && (
                  <div id={`note-${note.id}-suggestions`} className="scroll-mt-20">
                    <SuggestionPanel
                      suggestions={suggestions.suggestions[note.id] ?? []}
                      run={suggestions.runs[note.id]}
                      results={suggestions.results}
                      targets={suggestions.targets}
                      names={names}
                      onRetry={() => void suggestions.suggest(note.id)}
                      onChange={suggestions.replace}
                      onDecided={(next) => suggestions.decided(next.source_id)}
                    />
                  </div>
                )}
                {((replies[note.id]?.length ?? 0) > 0 ||
                  !!threadInfo[note.id] ||
                  canReply(note, viewer)) && (
                  <div className="mt-3 space-y-2 border-t border-white/10 pt-3">
                    <HistoryToggle
                      // Entries still on the server, plus any already here.
                      count={
                        (threadInfo[note.id]?.events ?? 0) +
                        (replies[note.id] ?? []).filter((r) => r.kind !== 'comment').length
                      }
                      open={!!historyOpen[note.id]}
                      onToggle={() => {
                        // The history is read when it is first opened.
                        if (!historyOpen[note.id] && threadInfo[note.id]) {
                          void refreshThread(note.id, { keepWhole: true });
                        }
                        setHistoryOpen((prev) => ({ ...prev, [note.id]: !prev[note.id] }));
                      }}
                    />
                    {(threadInfo[note.id]?.earlier ?? 0) > 0 && (
                      <button
                        type="button"
                        className={`${quietLinkClass} block`}
                        onClick={() => void refreshThread(note.id, { keepWhole: true })}
                      >
                        Show {threadInfo[note.id]?.earlier} earlier{' '}
                        {threadInfo[note.id]?.earlier === 1 ? 'reply' : 'replies'}
                      </button>
                    )}
                    {(replies[note.id] ?? []).map((reply) =>
                      reply.kind !== 'comment' ? (
                        // Events sit in writing order among the comments, shown
                        // only while the note's history is open.
                        historyOpen[note.id] ? (
                          <ActivityEvent key={reply.id} entry={reply} names={names} />
                        ) : null
                      ) : (
                        <div
                          key={rowKey(reply.id)}
                          className={`rounded border px-3 py-2 ${
                            reply.is_private
                              ? 'border-dashed border-white/20 bg-transparent'
                              : 'border-white/10 bg-white/5'
                          }`}
                        >
                          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                            <span className="inline-flex items-center gap-1.5 self-center text-xs font-semibold">
                              {reply.author_email && (
                                <StaffAvatar
                                  email={reply.author_email}
                                  name={personName(reply.author_email, names)}
                                />
                              )}
                              {personName(reply.author_email ?? '', names)}
                            </span>
                            <span className="font-mono text-[10px] text-white/40">
                              {etStamp(reply.created_at)}
                              {reply.updated_by &&
                                ` · edited by ${personName(reply.updated_by, names)}`}
                            </span>
                            {reply.is_private && (
                              <span className="rounded border border-white/15 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-white/40">
                                admins only
                              </span>
                            )}
                            {canTouchReply(reply, viewer) && replyEditId !== reply.id && (
                              <span className="ml-auto flex gap-2 font-mono text-[10px] uppercase tracking-wide text-white/40">
                                <IconTip label="Edit">
                                  <button
                                    type="button"
                                    className="hover:text-white"
                                    aria-label="Edit reply"
                                    onClick={() => {
                                      setReplyEditId(reply.id);
                                      setReplyEditBody(reply.body);
                                    }}
                                  >
                                    <EditIcon className="h-3.5 w-3.5" />
                                  </button>
                                </IconTip>
                                {viewer.isAdmin && (
                                  <IconTip
                                    label={
                                      reply.is_private
                                        ? 'Admins only. Share with author'
                                        : 'Shared. Make private to the admins'
                                    }
                                  >
                                    <button
                                      type="button"
                                      className={
                                        reply.is_private
                                          ? 'text-[var(--pyre-gold)] hover:text-white'
                                          : 'hover:text-white'
                                      }
                                      aria-label={
                                        reply.is_private ? 'Share with author' : 'Make private'
                                      }
                                      onClick={() => void toggleReplyPrivate(reply)}
                                    >
                                      {reply.is_private ? (
                                        <LockIcon className="h-3.5 w-3.5" />
                                      ) : (
                                        <UnlockIcon className="h-3.5 w-3.5" />
                                      )}
                                    </button>
                                  </IconTip>
                                )}
                                <IconTip label="Delete">
                                  <button
                                    type="button"
                                    className="hover:text-[var(--pyre-red)]"
                                    aria-label="Delete reply"
                                    onClick={() => void deleteReply(reply)}
                                  >
                                    <TrashIcon className="h-3.5 w-3.5" />
                                  </button>
                                </IconTip>
                              </span>
                            )}
                          </div>
                          {replyEditId === reply.id ? (
                            <div className="mt-2 space-y-2">
                              <MentionTextarea
                                className={replyTextareaClass}
                                maxLength={REPLY_BODY_MAX}
                                value={replyEditBody}
                                onChange={setReplyEditBody}
                                people={noteMentionPeople(mentionCandidates, note, {
                                  privateReply: reply.is_private,
                                })}
                                aria-label="Edit reply"
                              />
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  className={goldButtonClass}
                                  disabled={!replyEditBody.trim()}
                                  onClick={() => void saveReplyEdit()}
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  className={buttonClass}
                                  onClick={() => setReplyEditId(null)}
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <SopMarkdown
                              content={reply.body}
                              lineBreaks
                              className={REPLY_MARKDOWN_CLASS}
                              mentions={mentionNames}
                            />
                          )}
                          <ReactionBar
                            groups={groupReactions(
                              reactions[note.id] ?? [],
                              reply.id,
                              viewer.email
                            )}
                            names={names}
                            // A comment still being saved has no id the server knows yet.
                            canReact={!isTempId(reply.id) && canReact(note, reply, viewer)}
                            label="React to this reply"
                            onToggle={(emoji) => void toggleReactionOn(note.id, reply.id, emoji)}
                          />
                        </div>
                      )
                    )}
                    {canReply(note, viewer) && (
                      <div className="space-y-2">
                        <ComposerField
                          id={`note-${note.id}-reply`}
                          size="line"
                          placeholder={
                            viewer.isAdmin && replyPrivate[note.id]
                              ? 'Reply to the admins only… (@ to mention someone)'
                              : 'Reply to this note… (@ to mention someone)'
                          }
                          maxLength={REPLY_BODY_MAX}
                          value={replyDrafts[note.id] ?? ''}
                          onChange={(next) =>
                            setReplyDrafts((prev) => ({ ...prev, [note.id]: next }))
                          }
                          people={noteMentionPeople(mentionCandidates, note, {
                            privateReply: viewer.isAdmin && !!replyPrivate[note.id],
                          })}
                          aria-label={`Reply to ${personName(note.author_email, names)}'s note`}
                          // The lock keeps the reply to the admins.
                          end={
                            viewer.isAdmin && (
                              <IconTip
                                label={
                                  replyPrivate[note.id]
                                    ? 'Only admins will see this reply. Click to share it with the author too'
                                    : 'Make this reply admins only'
                                }
                              >
                                <button
                                  type="button"
                                  aria-pressed={!!replyPrivate[note.id]}
                                  aria-label="Only admins can see this reply"
                                  className={composerToolClass(!!replyPrivate[note.id])}
                                  onClick={() =>
                                    setReplyPrivate((prev) => ({
                                      ...prev,
                                      [note.id]: !prev[note.id],
                                    }))
                                  }
                                >
                                  {replyPrivate[note.id] ? <LockIcon /> : <UnlockIcon />}
                                </button>
                              </IconTip>
                            )
                          }
                          send={{
                            label: 'Reply',
                            disabled: !(replyDrafts[note.id] ?? '').trim(),
                            onClick: () => void addReply(note),
                          }}
                        />
                      </div>
                    )}
                  </div>
                )}
              </article>
            </SwipeRow>
          ))}
        </section>
      ))}

      {/* Older notes: read as this comes into view, or on the button. */}
      {nextCursor && !settling && (
        <div ref={moreRef} className="flex justify-center py-2">
          {loadingMore ? (
            <span aria-busy className="font-mono text-xs text-white/40">
              Loading older notes…
            </span>
          ) : (
            <button type="button" className={buttonClass} onClick={() => void loadMore()}>
              {moreFailed ? 'Could not load older notes — try again' : 'Load older notes'}
            </button>
          )}
        </div>
      )}

      {lightbox && lightboxItems.length > 0 && (
        <ShiftNoteViewer
          items={lightboxItems}
          index={Math.min(lightbox.index, lightboxItems.length - 1)}
          onNavigate={navigateLightbox}
          onClose={closeLightbox}
        />
      )}
    </div>
  );
}

/**
 * One recorded action in a note's thread: a single quiet line (who, what,
 * when), set apart from the comments. The classifier's reads also show what it found.
 */
function ActivityEvent({ entry, names }: { entry: ShiftNoteReplyRow; names: PeopleNames }) {
  const stamp = <span className="text-white/30"> · {etStamp(entry.created_at)}</span>;
  if (entry.kind === 'classification') {
    const found = readStoredSignals(entry.data?.signals);
    const requestedBy = entry.data?.requested_by;
    return (
      <div className="flex flex-wrap items-center gap-2 px-3 py-1 font-mono text-[10px] text-white/40">
        <span>
          ✦ Classifier read this note
          {requestedBy ? `, run by ${personName(requestedBy, names)}` : ''}
          {found.length === 0 && ' — nothing to act on'}
          {stamp}
        </span>
        {found.length > 0 && <SignalList signals={found} />}
      </div>
    );
  }
  const before = entry.data?.before?.body;
  const after = entry.data?.after?.body;
  const made = entry.kind === 'suggestion' ? entry.data?.result : undefined;
  return (
    <div className="px-3 py-1">
      <p className="font-mono text-[10px] text-white/40">
        {/* Unsigned events are the classifier's (e.g. triaging an untriaged note). */}
        <span className="text-white/60">
          {entry.author_email ? personName(entry.author_email, names) : 'Classifier'}
        </span>{' '}
        {describeEvent(entry)}
        {made && (
          <>
            {' → '}
            {made.href ? (
              <a href={made.href} className="text-[var(--pyre-gold)] underline hover:text-white">
                {made.label}
              </a>
            ) : (
              made.label
            )}
          </>
        )}
        {stamp}
      </p>
      {/* A text edit shows what it changed, the rest as context. */}
      {entry.kind === 'edit' && before !== undefined && after !== undefined && (
        <EditDiff before={before} after={after} />
      )}
    </div>
  );
}

/** An edit's text change: removed words struck through, added ones highlighted. */
function EditDiff({ before, after }: { before: string; after: string }) {
  // Keyed by where each run starts in the old and new text, which is unique
  // and stable.
  let inBefore = 0;
  let inAfter = 0;
  return (
    <p className="mt-1 whitespace-pre-wrap rounded border border-white/10 px-2 py-1.5 text-xs text-white/50">
      {diffWords(before, after).map((segment) => {
        const key = `${inBefore}:${inAfter}`;
        if (segment.op !== 'add') inBefore += segment.text.length;
        if (segment.op !== 'del') inAfter += segment.text.length;
        if (segment.op === 'del') {
          return (
            <del key={key} className="bg-[var(--pyre-red)]/10 text-[var(--pyre-red)]/80">
              {segment.text}
            </del>
          );
        }
        if (segment.op === 'add') {
          return (
            <ins
              key={key}
              className="bg-[var(--pyre-sage)]/15 text-[var(--pyre-sage)] no-underline"
            >
              {segment.text}
            </ins>
          );
        }
        return <span key={key}>{segment.text}</span>;
      })}
    </p>
  );
}

/**
 * A note's or a comment's reactions: one chip per emoji with its count (who
 * reacted on hover; pressed when the viewer is one of them — pressing it
 * again takes theirs back), and a smiley that opens the palette. Draws
 * nothing for a viewer who can't react to something nobody has reacted to.
 */
function ReactionBar({
  groups,
  names,
  canReact,
  label,
  onToggle,
}: {
  groups: ReturnType<typeof groupReactions>;
  names: PeopleNames;
  canReact: boolean;
  label: string;
  onToggle: (emoji: string) => void;
}) {
  const [picking, setPicking] = useState(false);
  if (groups.length === 0 && !canReact) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {groups.map((group) => {
        const who = group.authors.map((email) => personName(email, names)).join(', ');
        return (
          <IconTip key={group.emoji} label={who}>
            <button
              type="button"
              disabled={!canReact}
              aria-pressed={group.mine}
              aria-label={`${group.emoji} ${group.authors.length}: ${who}`}
              onClick={() => onToggle(group.emoji)}
              className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${
                group.mine
                  ? 'border-[var(--pyre-gold)]/60 bg-[var(--pyre-gold)]/10 text-white'
                  : 'border-white/15 bg-white/5 text-white/70 hover:border-white/30'
              }`}
            >
              <span aria-hidden="true">{group.emoji}</span>
              <span className="font-mono text-[10px]">{group.authors.length}</span>
            </button>
          </IconTip>
        );
      })}
      {canReact && (
        <span className="relative">
          <IconTip label={label}>
            <button
              type="button"
              aria-label={label}
              aria-expanded={picking}
              onClick={() => setPicking((p) => !p)}
              className="flex h-6 items-center rounded-full border border-white/10 px-2 text-xs text-white/40 hover:border-white/30 hover:text-white"
            >
              <span aria-hidden="true">☺+</span>
            </button>
          </IconTip>
          {picking && (
            <fieldset
              aria-label="Pick a reaction"
              className="absolute bottom-full left-0 z-10 m-0 mb-1 flex min-w-0 gap-0.5 rounded border border-white/15 bg-[#151515] p-1 shadow-lg"
            >
              {REACTION_EMOJI.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  aria-label={`React with ${emoji}`}
                  className="rounded px-1.5 py-1 text-base hover:bg-white/10"
                  onClick={() => {
                    setPicking(false);
                    onToggle(emoji);
                  }}
                >
                  {emoji}
                </button>
              ))}
            </fieldset>
          )}
        </span>
      )}
    </div>
  );
}

/**
 * Opens and closes a note's history — the entries that record what happened
 * to it, as opposed to the conversation. Draws nothing when there are none.
 */
function HistoryToggle({
  count,
  open,
  onToggle,
}: {
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  if (count === 0) return null;
  return (
    <button
      type="button"
      className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wide text-white/40 hover:text-white"
      aria-expanded={open}
      onClick={onToggle}
    >
      <svg
        width="8"
        height="8"
        viewBox="0 0 8 8"
        aria-hidden="true"
        className={`transition-transform ${open ? 'rotate-90' : ''}`}
      >
        <path d="M2 1l4 3-4 3z" fill="currentColor" />
      </svg>
      {open ? 'Hide history' : `History (${count})`}
    </button>
  );
}
