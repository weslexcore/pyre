import { describe, expect, it } from 'vitest';
import {
  collectPage,
  foldPage,
  LOG_PAGE,
  LOG_PAGE_MAX,
  type LogSlice,
  latestComments,
  logUrl,
  parseLogQuery,
} from './paging';

const admin = { email: 'boss@x.com', isAdmin: true };
const staff = { email: 'b@x.com', isAdmin: false };

interface Note {
  id: string;
  created_at: string;
}

/** Notes n1 (oldest) … nN (newest), one a minute. */
function log(count: number): Note[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `n${i + 1}`,
    created_at: `2026-12-01T10:${String(i).padStart(2, '0')}:00+00:00`,
  })).reverse();
}

function reader(all: Note[]) {
  const calls: number[] = [];
  const read = async (before: string | null, count: number) => {
    calls.push(count);
    return all.filter((n) => before === null || n.created_at < before).slice(0, count);
  };
  return { calls, read };
}

const everything = async (rows: Note[]) => rows;

describe('parseLogQuery', () => {
  const parse = (query: string, viewer = admin) =>
    parseLogQuery(new URLSearchParams(query), viewer);

  it('defaults to the first page with no filters', () => {
    expect(parse('')).toEqual({
      limit: LOG_PAGE,
      before: null,
      statuses: [],
      authors: [],
      signals: [],
      term: '',
      include: null,
    });
  });

  it('caps the limit and refuses a bad one', () => {
    expect(parse('limit=9999')).toMatchObject({ limit: LOG_PAGE_MAX });
    expect(parse('limit=0')).toBeTypeOf('string');
    expect(parse('limit=abc')).toBeTypeOf('string');
  });

  it('refuses a cursor that is not a timestamp', () => {
    expect(parse('before=yesterday')).toBeTypeOf('string');
    expect(parse('before=2026-12-01T10:00:00.123456%2B00:00')).toMatchObject({
      before: '2026-12-01T10:00:00.123456+00:00',
    });
  });

  it('reads the filters and refuses unknown values', () => {
    expect(parse('status=open,todo&author=A@x.com&q=%20filters%20')).toMatchObject({
      statuses: ['open', 'todo'],
      authors: ['a@x.com'],
      term: 'filters',
    });
    expect(parse('status=done')).toBeTypeOf('string');
    expect(parse('signal=nope')).toBeTypeOf('string');
    expect(parse('include=nope')).toBeTypeOf('string');
  });

  it('round-trips what logUrl writes', () => {
    const url = logUrl(
      '/log',
      { statuses: ['todo', 'open'], authors: ['a@x.com'], signals: [], term: 'a b' },
      { before: '2026-12-01T10:00:00.5+00:00', limit: 60 }
    );
    expect(parse(url.split('?')[1] ?? '')).toMatchObject({
      statuses: ['open', 'todo'],
      authors: ['a@x.com'],
      term: 'a b',
      before: '2026-12-01T10:00:00.5+00:00',
      limit: 60,
    });
    expect(logUrl('/log', { statuses: [], authors: [], signals: [], term: '' })).toBe('/log');
  });

  it('ignores the signal filter for a non-admin', () => {
    expect(parse('signal=nope', staff)).toBeTypeOf('string');
    const parsed = parse('status=open', staff);
    expect(parsed).toMatchObject({ signals: [] });
  });
});

describe('collectPage', () => {
  it('reads a page and says where the next one starts', async () => {
    const { read } = reader(log(5));
    const page = await collectPage({
      limit: 2,
      before: null,
      batch: 3,
      maxScan: 500,
      read,
      keep: everything,
    });
    expect(page.notes.map((n) => n.id)).toEqual(['n5', 'n4']);
    expect(page.nextCursor).toBe(page.notes[1]?.created_at);
    const next = await collectPage({
      limit: 2,
      before: page.nextCursor,
      batch: 3,
      maxScan: 500,
      read,
      keep: everything,
    });
    expect(next.notes.map((n) => n.id)).toEqual(['n3', 'n2']);
  });

  it('ends the log exactly at its last note', async () => {
    const { read } = reader(log(4));
    const page = await collectPage({
      limit: 4,
      before: null,
      batch: 5,
      maxScan: 500,
      read,
      keep: everything,
    });
    expect(page.notes).toHaveLength(4);
    expect(page.nextCursor).toBeNull();
  });

  it('keeps reading batches until enough notes match', async () => {
    const { read, calls } = reader(log(10));
    const odd = async (rows: Note[]) => rows.filter((n) => Number(n.id.slice(1)) % 2 === 1);
    const page = await collectPage({
      limit: 3,
      before: null,
      batch: 4,
      maxScan: 500,
      read,
      keep: odd,
    });
    expect(page.notes.map((n) => n.id)).toEqual(['n9', 'n7', 'n5']);
    expect(calls).toHaveLength(2);
    expect(page.nextCursor).toBe(page.notes[2]?.created_at);
  });

  it('hands back what it has after looking through maxScan notes', async () => {
    const all = log(10);
    const { read } = reader(all);
    const page = await collectPage({
      limit: 3,
      before: null,
      batch: 2,
      maxScan: 4,
      read,
      keep: async () => [],
    });
    expect(page.notes).toEqual([]);
    expect(page.nextCursor).toBe(all[3]?.created_at);
  });

  it('reads nothing more once the log runs out', async () => {
    const { read } = reader(log(3));
    const page = await collectPage({
      limit: 5,
      before: null,
      batch: 5,
      maxScan: 500,
      read,
      keep: async () => [],
    });
    expect(page).toEqual({ notes: [], nextCursor: null });
  });
});

describe('latestComments', () => {
  it('keeps the newest and counts the rest', () => {
    expect(latestComments([1, 2, 3, 4, 5], 2)).toEqual({ shown: [4, 5], earlier: 3 });
    expect(latestComments([1, 2], 10)).toEqual({ shown: [1, 2], earlier: 0 });
  });
});

describe('foldPage', () => {
  type Slice = LogSlice<Note, string, string, string>;
  const slice = (notes: Note[], nextCursor: string | null, tag: string): Slice => ({
    notes,
    attachments: {},
    replies: Object.fromEntries(notes.map((n) => [n.id, [`${tag}:${n.id}`]])),
    reactions: {},
    threads: Object.fromEntries(notes.map((n) => [n.id, { events: 1, earlier: 0 }])),
    nextCursor,
  });
  const all = log(6); // n6 … n1
  const at = (id: string) => all.find((n) => n.id === id)?.created_at ?? '';
  const pick = (...ids: string[]) => all.filter((n) => ids.includes(n.id));
  const ids = (s: Slice) => s.notes.map((n) => n.id);

  it('replace takes the page as the log', () => {
    const next = foldPage(
      slice(pick('n2', 'n1'), null, 'old'),
      slice(pick('n6', 'n5'), at('n5'), 'new'),
      'replace'
    );
    expect(ids(next)).toEqual(['n6', 'n5']);
    expect(next.nextCursor).toBe(at('n5'));
    expect(next.replies.n2).toBeUndefined();
  });

  it('append adds the next page and moves the cursor', () => {
    const next = foldPage(
      slice(pick('n6', 'n5'), at('n5'), 'old'),
      slice(pick('n4', 'n3'), at('n3'), 'new'),
      'append'
    );
    expect(ids(next)).toEqual(['n6', 'n5', 'n4', 'n3']);
    expect(next.nextCursor).toBe(at('n3'));
    expect(next.replies.n6).toEqual(['old:n6']);
  });

  it('refresh replaces the top, drops what is gone, and keeps the deeper pages', () => {
    const current = slice(pick('n6', 'n5', 'n4', 'n3', 'n2'), at('n2'), 'old');
    // n5 was deleted; the refreshed top now reaches down to n3.
    const next = foldPage(current, slice(pick('n6', 'n4', 'n3'), at('n3'), 'new'), 'refresh');
    expect(ids(next)).toEqual(['n6', 'n4', 'n3', 'n2']);
    expect(next.replies.n6).toEqual(['new:n6']);
    expect(next.replies.n2).toEqual(['old:n2']);
    expect(next.replies.n5).toBeUndefined();
    expect(next.nextCursor).toBe(at('n2'));
  });

  it('refresh of a fully loaded log leaves it fully loaded', () => {
    const current = slice(pick('n3', 'n2', 'n1'), null, 'old');
    const next = foldPage(current, slice(pick('n3', 'n2'), at('n2'), 'new'), 'refresh');
    expect(ids(next)).toEqual(['n3', 'n2', 'n1']);
    expect(next.nextCursor).toBeNull();
  });

  it('refresh that reaches the end drops every loaded note it lacks', () => {
    const current = slice(pick('n3', 'n2', 'n1'), null, 'old');
    const next = foldPage(current, slice(pick('n3'), null, 'new'), 'refresh');
    expect(ids(next)).toEqual(['n3']);
  });

  it('leaves a thread that is loaded whole alone', () => {
    const current = slice(pick('n6', 'n5'), at('n5'), 'old');
    delete current.threads.n6;
    const next = foldPage(
      current,
      slice(pick('n6', 'n5'), at('n5'), 'new'),
      'refresh',
      new Set(['n6'])
    );
    expect(next.replies.n6).toEqual(['old:n6']);
    expect(next.threads.n6).toBeUndefined();
    expect(next.replies.n5).toEqual(['new:n5']);
  });
});
