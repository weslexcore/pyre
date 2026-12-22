// Pyre Agent's suggestions read: deciders (admins, the Suggestions page) see
// the whole queue as the inbox does; anyone else only what they asked Pyre
// Agent for, as their chat shows it. Filters narrow either; no address leaves.

import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSuggestionRow } from '@/lib/db';

const ROSTER: Record<string, string> = {
  'ana@pyresauna.com': 'Ana Ruiz',
  'sam@pyresauna.com': 'Sam Lee',
  'wes@pyresauna.com': 'Wes Moon',
};

vi.mock('@/lib/sops/people', () => ({
  getPeopleNames: async (emails: Iterable<string>) => {
    const out: Record<string, string> = {};
    for (const e of emails) if (ROSTER[e]) out[e] = ROSTER[e];
    return out;
  },
}));
vi.mock('@/lib/suggestions/sources', () => ({
  SUGGESTION_SOURCES: {
    shift_note: {
      loadMany: async (_db: unknown, ids: string[]) =>
        new Map(
          ids.map((id) => [
            id,
            {
              type: 'shift_note',
              id,
              text: 'Out of eucalyptus oil, told wes@pyresauna.com',
              hash: 'h-new',
              label: "Sam Lee's shift note (Nov 30)",
              href: `/admin/shift-notes#note-${id}`,
              closed: false,
              author: 'sam@pyresauna.com',
              recordedAt: '2026-11-30T20:00:00Z',
            },
          ])
        ),
    },
    pyre_agent: {
      loadMany: async (_db: unknown, ids: string[]) =>
        new Map(
          ids.map((id) => [
            id,
            {
              type: 'pyre_agent',
              id,
              text: 'Can you update the opening SOP?',
              hash: 'h1',
              label: "Wes Moon's Pyre Agent chat (Nov 29)",
              href: `/admin/ask?c=${id}`,
              closed: false,
              author: 'wes@pyresauna.com',
              recordedAt: '2026-11-29T20:00:00Z',
            },
          ])
        ),
    },
  },
}));
vi.mock('@/lib/suggestions/store', () => ({
  resolveLinks: async (_db: unknown, rows: AgentSuggestionRow[]) => ({
    results: Object.fromEntries(
      rows
        .filter((r) => r.status === 'approved')
        .map((r) => [r.id, { label: 'Opening checklist', href: '/admin/sops/opening' }])
    ),
    targets: {},
  }),
}));

const {
  SUGGESTIONS_READ,
  canSee,
  filterSuggestions,
  isMine,
  parseSuggestionsInput,
  shapeList,
  suggestionDetail,
  cleanPayload,
  fullPayload,
  DEFAULT_LIMIT,
  MAX_LIMIT,
} = await import('./suggestions');

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

let seq = 0;
function row(extra: Partial<AgentSuggestionRow> = {}): AgentSuggestionRow {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    run_id: 'run-note',
    position: 0,
    kind: 'board_card.create',
    status: 'pending',
    source_type: 'shift_note',
    source_id: '11111111-0000-4000-8000-000000000001',
    source_hash: 'h-old',
    payload: { title: 'Order eucalyptus oil', assigneeEmails: ['wes@pyresauna.com'] },
    edited_payload: null,
    edited_by: null,
    edited_at: null,
    rationale: 'The note says the oil ran out.',
    confidence: 0.8,
    target_type: null,
    target_id: null,
    result_type: null,
    result_id: null,
    applied_payload: null,
    decided_by: null,
    decided_at: null,
    decision_note: null,
    error: null,
    agent_session_id: null,
    created_at: '2026-11-30T21:00:00Z',
    updated_at: '2026-11-30T21:00:00Z',
    ...extra,
  };
}

const RUNS = new Map([
  ['run-note', { id: 'run-note', requested_by: null, trigger: 'auto' as const }],
  ['run-wes', { id: 'run-wes', requested_by: 'wes@pyresauna.com', trigger: 'manual' as const }],
  ['run-ana', { id: 'run-ana', requested_by: 'ana@pyresauna.com', trigger: 'manual' as const }],
]);

const ADMIN = { email: 'ana@pyresauna.com', canDecide: true, isAdmin: true };
const DECIDER = { email: 'sam@pyresauna.com', canDecide: true, isAdmin: false };
const WES = { email: 'wes@pyresauna.com', canDecide: false, isAdmin: false };

const task = row();
const sopEdit = row({
  kind: 'sop.edit',
  run_id: 'run-wes',
  source_type: 'pyre_agent',
  source_id: 'sess_wes',
  payload: { slug: 'opening', title: 'Opening checklist', hunks: [] },
  status: 'approved',
  decided_by: 'ana@pyresauna.com',
  decided_at: '2026-11-30T23:00:00Z',
  decision_note: 'Thanks — cc sam@pyresauna.com',
  result_type: 'sop_version',
  result_id: 'v2',
  created_at: '2026-11-29T21:00:00Z',
});
const newSop = row({
  kind: 'sop.create',
  run_id: 'run-wes',
  source_type: 'pyre_agent',
  source_id: 'sess_wes',
  payload: { title: 'Towel folding', category: 'Ops', contentMd: 'x'.repeat(5000) },
  created_at: '2026-11-25T21:00:00Z',
});
const count = row({
  kind: 'inventory.count',
  payload: {
    itemId: '22222222-0000-4000-8000-000000000002',
    itemName: 'Eucalyptus oil',
    inStock: 0,
    countedBy: 'sam@pyresauna.com',
  },
  status: 'dismissed',
  decided_by: 'gone@pyresauna.com',
  decided_at: '2026-12-01T01:00:00Z',
  created_at: '2026-11-30T21:05:00Z',
});
const old = row({ status: 'superseded' });
const ROWS = [task, sopEdit, newSop, count, old];

const CTX = {
  people: ROSTER,
  runs: RUNS,
  sources: new Map(),
  links: { results: {}, targets: {} },
};

describe('canRead', () => {
  it('lets in deciders and anyone on Pyre Agent', () => {
    expect(SUGGESTIONS_READ.canRead({ isAdmin: true, pages: [], source: 'db' })).toBe(true);
    expect(
      SUGGESTIONS_READ.canRead({ isAdmin: false, pages: ['/admin/suggestions'], source: 'db' })
    ).toBe(true);
    expect(SUGGESTIONS_READ.canRead({ isAdmin: false, pages: ['/admin/ask'], source: 'db' })).toBe(
      true
    );
    expect(
      SUGGESTIONS_READ.canRead({ isAdmin: false, pages: ['/admin/schedule'], source: 'db' })
    ).toBe(false);
  });
});

describe('visibility', () => {
  it('shows deciders every live suggestion, never a superseded one', () => {
    expect(canSee(task, RUNS.get('run-note'), DECIDER)).toBe(true);
    expect(canSee(old, RUNS.get('run-note'), ADMIN)).toBe(false);
  });

  it('shows anyone else only the suggestions they asked for', () => {
    expect(canSee(task, RUNS.get('run-note'), WES)).toBe(false);
    expect(canSee(sopEdit, RUNS.get('run-wes'), WES)).toBe(true);
    expect(canSee(sopEdit, RUNS.get('run-ana'), WES)).toBe(false);
    const all = parseSuggestionsInput({ status: 'all' });
    expect(filterSuggestions(ROWS, RUNS, WES, all).map((r) => r.id)).toEqual([
      sopEdit.id,
      newSop.id,
    ]);
    expect(filterSuggestions(ROWS, RUNS, ADMIN, all)).toHaveLength(4);
  });

  it('"mine" is what I asked for, decided or edited', () => {
    expect(isMine(sopEdit, RUNS.get('run-wes'), WES)).toBe(true);
    expect(isMine(sopEdit, RUNS.get('run-wes'), ADMIN)).toBe(true);
    expect(isMine(task, RUNS.get('run-note'), ADMIN)).toBe(false);
    expect(isMine(row({ edited_by: 'Sam@PyreSauna.com' }), RUNS.get('run-note'), DECIDER)).toBe(
      true
    );
    const mine = parseSuggestionsInput({ status: 'all', mine: true });
    expect(filterSuggestions(ROWS, RUNS, ADMIN, mine).map((r) => r.id)).toEqual([sopEdit.id]);
  });
});

describe('parseSuggestionsInput', () => {
  it('defaults to what is waiting, 25 rows', () => {
    expect(parseSuggestionsInput({})).toMatchObject({
      id: null,
      status: 'pending',
      kinds: null,
      source: null,
      mine: false,
      limit: DEFAULT_LIMIT,
    });
  });

  it('falls back on junk and clamps the limit', () => {
    expect(
      parseSuggestionsInput({
        status: 'nope',
        kind: 'rocket',
        source: 'email',
        limit: 1e6,
        id: 'abc',
        from: '30/11',
      })
    ).toMatchObject({
      status: 'pending',
      kinds: null,
      source: null,
      limit: MAX_LIMIT,
      id: null,
      from: null,
    });
    expect(parseSuggestionsInput({ limit: -3 }).limit).toBe(1);
    expect(parseSuggestionsInput({ mine: 'true' }).mine).toBe(true);
    expect(parseSuggestionsInput({ mine: 'no' }).mine).toBe(false);
  });

  it('takes exact kinds and friendly groups', () => {
    expect(parseSuggestionsInput({ kind: 'sop' }).kinds).toEqual(['sop.edit', 'sop.create']);
    expect(parseSuggestionsInput({ kind: ['hours', 'inventory.count'] }).kinds).toEqual([
      'shift_assignment.update',
      'inventory.count',
    ]);
    expect(parseSuggestionsInput({ kind: 'TASK' }).kinds).toEqual([
      'board_card.create',
      'board_card.comment',
    ]);
  });
});

describe('filters', () => {
  const all = (extra: Record<string, unknown>) =>
    filterSuggestions(ROWS, RUNS, ADMIN, parseSuggestionsInput({ status: 'all', ...extra })).map(
      (r) => r.id
    );

  it('by status', () => {
    expect(
      filterSuggestions(ROWS, RUNS, ADMIN, parseSuggestionsInput({})).map((r) => r.id)
    ).toEqual([task.id, newSop.id]);
    expect(all({ status: 'decided' })).toEqual([count.id, sopEdit.id]);
    expect(all({ status: 'dismissed' })).toEqual([count.id]);
    // 'applying' is still waiting.
    const applying = row({ status: 'applying' });
    expect(filterSuggestions([applying], RUNS, ADMIN, parseSuggestionsInput({}))).toHaveLength(1);
  });

  it('by kind, source, words and Eastern date window', () => {
    expect(all({ kind: 'sop' })).toEqual([sopEdit.id, newSop.id]);
    expect(all({ source: 'shift_note' })).toEqual([count.id, task.id]);
    expect(all({ query: 'eucalyptus' })).toEqual([count.id, task.id]);
    expect(all({ query: 'opening checklist' })).toEqual([sopEdit.id]);
    // 2026-11-29 21:00Z is 16:00 Eastern on the 29th.
    expect(all({ from: '2026-11-29', to: '2026-11-29' })).toEqual([sopEdit.id]);
    expect(all({ from: '2026-11-30' })).toEqual([count.id, task.id]);
  });
});

describe('shaping', () => {
  it('keeps list lines short, names people, and leaks no address', () => {
    const matched = filterSuggestions(ROWS, RUNS, WES, parseSuggestionsInput({ status: 'all' }));
    const out = shapeList(matched, WES, CTX, 1, false);
    expect(out).toMatchObject({
      count: 2,
      truncated: true,
      byKind: { 'SOP edit': 1, 'New SOP': 1 },
    });
    expect(out.suggestions[0]).toMatchObject({
      kind: 'SOP edit',
      summary: 'Edit SOP: Opening checklist',
      status: 'approved',
      decidedBy: 'Ana Ruiz',
      decided: '2026-11-30',
      askedFor: 'Wes Moon',
      yours: true,
      url: '/admin/ask?c=sess_wes',
    });
    expect(out.suggestions[0]).not.toHaveProperty('rationale');
    expect(JSON.stringify(out)).not.toMatch(EMAIL);
  });

  it('flags kinds only an admin can approve', () => {
    const [line] = shapeList([newSop], DECIDER, CTX, 5, false).suggestions;
    expect(line.adminApprovalOnly).toBe(true);
    expect(suggestionDetail(newSop, DECIDER, CTX).note).toMatch(/Only an admin/);
    expect(suggestionDetail(newSop, ADMIN, CTX)).not.toHaveProperty('note');
  });

  it('gives the full suggestion with names in place of addresses', () => {
    const d = suggestionDetail(count, ADMIN, CTX);
    expect(d).toMatchObject({ decidedBy: 'someone not on the roster', status: 'dismissed' });
    expect(d.details).toEqual({ itemName: 'Eucalyptus oil', inStock: 0, countedBy: 'Sam Lee' });
    const t = suggestionDetail(task, ADMIN, CTX);
    expect(t.details).toEqual({ title: 'Order eucalyptus oil', assigneeEmails: ['Wes Moon'] });
    expect(suggestionDetail(sopEdit, WES, CTX).decisionNote).toBe('Thanks — cc Sam Lee');
    expect(JSON.stringify([d, t])).not.toMatch(EMAIL);
  });

  it('cuts long payload text and lists', () => {
    const out = cleanPayload(
      { contentMd: 'x'.repeat(5000), tags: Array.from({ length: 30 }, (_, i) => `t${i}`) },
      {}
    ) as {
      contentMd: string;
      tags: string[];
    };
    expect(out.contentMd.length).toBeLessThanOrEqual(800);
    expect(out.tags).toHaveLength(21);
    expect(out.tags.at(-1)).toBe('…10 more');
    expect(cleanPayload('mail x@y.com', {})).toBe('mail [email removed]');
  });

  it('gives a suggestion whole to be revised: uncut, ids kept, still no address', () => {
    const cardId = '9d1e2f3a-4b5c-4d6e-8f70-112233445566';
    const out = fullPayload(
      {
        cardId,
        contentMd: 'x'.repeat(5000),
        tags: Array.from({ length: 30 }, (_, i) => `t${i}`),
        by: 'x@y.com',
        empty: '',
      },
      {}
    ) as { cardId: string; contentMd: string; tags: string[]; by: string; empty: string };
    expect(out.cardId).toBe(cardId);
    expect(out.contentMd).toHaveLength(5000);
    expect(out.tags).toHaveLength(30);
    expect(out.by).toBe('[email removed]');
    expect(out.empty).toBe('');
    expect(suggestionDetail(task, ADMIN, CTX, true).details).toMatchObject({
      title: 'Order eucalyptus oil',
      assigneeEmails: ['Wes Moon'],
    });
    expect(parseSuggestionsInput({ id: cardId, full: true }).full).toBe(true);
    expect(parseSuggestionsInput({}).full).toBe(false);
  });
});

// --- The read against an in-memory PostgREST ---

type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    let single = false;
    const b = {
      select: () => b,
      eq: (c: string, v: unknown) => {
        rows = rows.filter((r) => r[c] === v);
        return b;
      },
      in: (c: string, v: unknown[]) => {
        rows = rows.filter((r) => v.includes(r[c]));
        return b;
      },
      gte: (c: string, v: string) => {
        rows = rows.filter((r) => Date.parse(String(r[c])) >= Date.parse(v));
        return b;
      },
      lt: (c: string, v: string) => {
        rows = rows.filter((r) => Date.parse(String(r[c])) < Date.parse(v));
        return b;
      },
      order: (c: string, o: { ascending: boolean }) => {
        rows.sort((x, y) => String(x[c]).localeCompare(String(y[c])) * (o.ascending ? 1 : -1));
        return b;
      },
      limit: (n: number) => {
        rows = rows.slice(0, n);
        return b;
      },
      maybeSingle: () => {
        single = true;
        return b;
      },
      // biome-ignore lint/suspicious/noThenProperty: a thenable query, like supabase-js
      then: (resolve: (v: unknown) => unknown) =>
        resolve({ data: single ? (rows[0] ?? null) : rows, error: null }),
    };
    return b;
  };
  return { from } as unknown as SupabaseClient;
}

const TABLES = {
  agent_suggestions: ROWS as unknown as Row[],
  agent_suggestion_runs: [...RUNS.values()].map((r) => ({
    ...r,
    created_at: '2026-11-30T00:00:00Z',
  })),
};
const reader = (email: string, isAdmin: boolean, pages: string[]) => ({
  email,
  access: { isAdmin, pages, source: 'db' as const },
});

describe('read', () => {
  it('gives a decider the waiting queue with the page link', async () => {
    const out = (await SUGGESTIONS_READ.read(
      fakeDb(TABLES),
      reader('sam@pyresauna.com', false, ['/admin/suggestions']),
      {}
    )) as {
      url: string;
      suggestions: { id: string; from: string }[];
    };
    expect(out.url).toBe('/admin/suggestions');
    expect(out.suggestions.map((s) => s.id)).toEqual([task.id, newSop.id]);
    expect(out.suggestions[0].from).toBe("Sam Lee's shift note (Nov 30)");
  });

  it('gives anyone else only their own, and hides others by id', async () => {
    const wes = reader('wes@pyresauna.com', false, ['/admin/ask']);
    const list = (await SUGGESTIONS_READ.read(fakeDb(TABLES), wes, {
      status: 'all',
      mine: true,
    })) as {
      suggestions: { id: string }[];
    };
    expect(list.suggestions.map((s) => s.id)).toEqual([sopEdit.id, newSop.id]);
    expect(await SUGGESTIONS_READ.read(fakeDb(TABLES), wes, { id: task.id })).toMatchObject({
      status: 404,
    });
    const own = await SUGGESTIONS_READ.read(fakeDb(TABLES), wes, { id: sopEdit.id });
    expect(own).toHaveProperty('suggestion.made', 'Opening checklist');
    expect(own).not.toHaveProperty('suggestion.sourceExcerpt');
    const none = await SUGGESTIONS_READ.read(
      fakeDb(TABLES),
      reader('new@pyresauna.com', false, ['/admin/ask']),
      {}
    );
    expect(none).toMatchObject({ count: 0, suggestions: [] });
  });

  it('shows a decider the source excerpt, scrubbed', async () => {
    const out = await SUGGESTIONS_READ.read(fakeDb(TABLES), reader('ana@pyresauna.com', true, []), {
      id: task.id,
    });
    expect(out).toHaveProperty('suggestion.sourceExcerpt', 'Out of eucalyptus oil, told Wes Moon');
    expect(out).toHaveProperty('suggestion.sourceChangedSince', true);
    expect(JSON.stringify(out)).not.toMatch(EMAIL);
  });

  it('never returns a superseded one by id', async () => {
    const out = await SUGGESTIONS_READ.read(fakeDb(TABLES), reader('ana@pyresauna.com', true, []), {
      id: old.id,
    });
    expect(out).toMatchObject({ status: 404 });
  });
});
