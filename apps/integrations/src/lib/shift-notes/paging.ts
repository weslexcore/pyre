// How the shift-notes log is read a piece at a time (GET /api/admin/shift-notes
// and the ShiftNotes island). The log used to arrive whole; it now comes as
// pages of notes, newest first, each with the latest comments of its thread
// and a count of the rest. A note's history (status changes, edits,
// classifier reads) and its earlier comments are read when someone opens
// them, and filters are applied by the server, so they cover the whole log
// and not just the part that is loaded. Client-bundle-safe.

import { isSignalType, type SignalType } from '@pyre/signals-core';
import { isShiftNoteStatus, type NoteViewer } from './access';

/** Notes per page. */
export const LOG_PAGE = 30;
/** The most one request may ask for (a live refresh re-reads what is loaded). */
export const LOG_PAGE_MAX = 100;
/** Comments sent with each note: the latest ones. */
export const REPLY_PREVIEW = 10;
/** Notes read per step while looking for matches of a search or a signal. */
export const SCAN_BATCH = 100;
/** Notes one request may look through before handing back what it has. */
export const SCAN_MAX = 500;
const TERM_MAX = 200;
const FILTER_MAX = 50;

/** What of a note's thread did not come with the page. */
export interface ThreadInfo {
  /** History entries (everything but comments) the viewer may read. */
  events: number;
  /** Comments older than the ones sent. */
  earlier: number;
}

export interface LogFilters {
  statuses: readonly string[];
  authors: readonly string[];
  signals: readonly string[];
  term: string;
}

export interface LogQuery {
  limit: number;
  /** Read notes written before this one's created_at. */
  before: string | null;
  statuses: string[];
  authors: string[];
  signals: SignalType[];
  term: string;
  /** A note to send with the first page wherever it sits (a link to it was followed). */
  include: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;

function list(value: string | null): string[] {
  return (value ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
    .slice(0, FILTER_MAX);
}

/** The log's URL for these filters: the first page, or with `extra` another piece of it. */
export function logUrl(
  base: string,
  filters: LogFilters,
  extra: { before?: string | null; limit?: number; include?: string | null } = {}
): string {
  const params = new URLSearchParams();
  if (filters.statuses.length > 0) params.set('status', [...filters.statuses].sort().join(','));
  if (filters.authors.length > 0) params.set('author', [...filters.authors].sort().join(','));
  if (filters.signals.length > 0) params.set('signal', [...filters.signals].sort().join(','));
  if (filters.term) params.set('q', filters.term);
  if (extra.include) params.set('include', extra.include);
  if (extra.limit) params.set('limit', String(extra.limit));
  if (extra.before) params.set('before', extra.before);
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

/** The request's query, checked; signals are an admin's filter and ignored for anyone else. */
export function parseLogQuery(params: URLSearchParams, viewer: NoteViewer): LogQuery | string {
  const rawLimit = params.get('limit');
  let limit = LOG_PAGE;
  if (rawLimit !== null) {
    limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1) return 'limit must be a positive integer';
    limit = Math.min(limit, LOG_PAGE_MAX);
  }
  const before = params.get('before');
  if (before !== null && !STAMP.test(before)) return 'before must be a timestamp';
  const statuses = list(params.get('status'));
  if (!statuses.every(isShiftNoteStatus)) return 'status must be open, todo or resolved';
  const signals = list(params.get('signal'));
  if (!signals.every(isSignalType)) return 'signal is not a known signal';
  const include = params.get('include');
  if (include !== null && !UUID.test(include)) return 'include must be a UUID';
  return {
    limit,
    before,
    statuses,
    authors: list(params.get('author')).map((email) => email.toLowerCase()),
    signals: viewer.isAdmin ? (signals as SignalType[]) : [],
    term: (params.get('q') ?? '').trim().slice(0, TERM_MAX),
    include,
  };
}

/**
 * One page of notes, newest first. `read` answers up to `count` notes older
 * than `before`; `keep` says which of them match (the filters the database
 * cannot apply). Batches are read until `limit` notes match, the log runs
 * out, or `maxScan` notes have been looked through. `nextCursor` is where
 * the next page starts, or null at the end of the log.
 */
export async function collectPage<N extends { created_at: string }>(options: {
  limit: number;
  before: string | null;
  batch: number;
  maxScan: number;
  read: (before: string | null, count: number) => Promise<N[]>;
  keep: (rows: N[]) => Promise<N[]>;
}): Promise<{ notes: N[]; nextCursor: string | null }> {
  const { limit, batch, maxScan, read, keep } = options;
  const notes: N[] = [];
  let cursor = options.before;
  let scanned = 0;
  for (;;) {
    const rows = await read(cursor, batch);
    const kept = new Set(await keep(rows));
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] as N;
      if (!kept.has(row)) continue;
      notes.push(row);
      if (notes.length === limit) {
        const more = i < rows.length - 1 || rows.length === batch;
        return { notes, nextCursor: more ? row.created_at : null };
      }
    }
    const last = rows[rows.length - 1];
    if (!last || rows.length < batch) return { notes, nextCursor: null };
    cursor = last.created_at;
    scanned += rows.length;
    if (scanned >= maxScan) return { notes, nextCursor: cursor };
  }
}

/** The latest `keep` of a thread's comments (oldest first), and how many came before them. */
export function latestComments<R>(
  comments: readonly R[],
  keep: number
): { shown: R[]; earlier: number } {
  const earlier = Math.max(0, comments.length - keep);
  return { shown: comments.slice(earlier), earlier };
}

/** The part of the log an island holds, or one piece of it from the server. */
export interface LogSlice<N, A, R, X> {
  notes: N[];
  attachments: Record<string, A[]>;
  replies: Record<string, R[]>;
  reactions: Record<string, X[]>;
  threads: Record<string, ThreadInfo>;
  nextCursor: string | null;
}

/**
 * Fold a piece of the log into what is loaded.
 *   replace: a first read (or new filters): the page is the log.
 *   refresh: the top of the log read again. Its notes replace their loaded
 *            copies, and a loaded note inside the span it covers that it
 *            does not have is gone (deleted, or no longer matching).
 *   append:  the next page down.
 * A note in `keepThread` has its whole thread loaded: that stays as it is
 * (the caller reads it again) and is not swapped for the page's short one.
 */
export function foldPage<N extends { id: string; created_at: string }, A, R, X>(
  current: LogSlice<N, A, R, X>,
  page: LogSlice<N, A, R, X>,
  mode: 'replace' | 'refresh' | 'append',
  keepThread: ReadonlySet<string> = new Set()
): LogSlice<N, A, R, X> {
  const inPage = new Set(page.notes.map((n) => n.id));
  const covered = (note: N) =>
    mode === 'refresh' && (page.nextCursor === null || note.created_at >= page.nextCursor);
  const kept =
    mode === 'replace' ? [] : current.notes.filter((n) => !inPage.has(n.id) && !covered(n));
  const notes = [...kept, ...page.notes].sort((a, b) =>
    a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0
  );

  const attachments: Record<string, A[]> = {};
  const replies: Record<string, R[]> = {};
  const reactions: Record<string, X[]> = {};
  const threads: Record<string, ThreadInfo> = {};
  const copy = <T>(from: Record<string, T>, to: Record<string, T>, id: string) => {
    const value = from[id];
    if (value !== undefined) to[id] = value;
  };
  for (const note of kept) {
    copy(current.attachments, attachments, note.id);
    copy(current.replies, replies, note.id);
    copy(current.reactions, reactions, note.id);
    copy(current.threads, threads, note.id);
  }
  for (const note of page.notes) {
    copy(page.attachments, attachments, note.id);
    copy(page.reactions, reactions, note.id);
    if (keepThread.has(note.id) && current.replies[note.id]) {
      copy(current.replies, replies, note.id);
      copy(current.threads, threads, note.id);
    } else {
      copy(page.replies, replies, note.id);
      copy(page.threads, threads, note.id);
    }
  }

  let nextCursor = page.nextCursor;
  if (mode === 'refresh' && page.nextCursor !== null) {
    // The older of the two: a refresh of the top never shortens what is loaded.
    nextCursor =
      current.nextCursor === null
        ? null
        : current.nextCursor < page.nextCursor
          ? current.nextCursor
          : page.nextCursor;
  }
  return { notes, attachments, replies, reactions, threads, nextCursor };
}
