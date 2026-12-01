// Pyre Agent's checklist-run read: the run log as /admin/sops/runs shows it
// to the same person — every run for an admin, runs of the SOPs they may read
// for everyone else — narrowed by window, checklist, status, person and gaps,
// and named by display name, never by email. Runs against an in-memory fake
// of the few PostgREST calls the read makes.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const STAFF = [
  { email: 'sam@pyresauna.com', display_name: 'Sam Lee', is_admin: false, is_shift_lead: false },
  { email: 'wes@pyresauna.com', display_name: 'Wes Moon', is_admin: false, is_shift_lead: true },
  { email: 'ana@pyresauna.com', display_name: 'Ana Ruiz', is_admin: true, is_shift_lead: false },
  {
    email: 'sammy@pyresauna.com',
    display_name: 'Sammy Fox',
    is_admin: false,
    is_shift_lead: false,
  },
];

vi.mock('@/lib/auth/access', () => ({ listStaff: async () => STAFF }));
vi.mock('@/lib/schedule/duties', () => ({
  loadDutyCatalog: async () => [],
  loadDutyTrainingRows: async () => [],
}));
vi.mock('@/lib/schedule/pay-schedule', () => ({ getPaySchedule: async () => null }));

const {
  checklistRunsRead,
  matchSops,
  parseRunsInput,
  plainItem,
  readChecklistRuns,
  resolvePersonEmails,
  runState,
  DEFAULT_RUNS,
  MAX_RUNS,
  MAX_DETAIL_RUNS,
} = await import('./checklists');

// --- A tiny in-memory PostgREST ---

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>) {
  const calls: { table: string; op: string; args: unknown[] }[] = [];
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    let single = false;
    const builder = {
      select: () => builder,
      eq: (col: string, v: unknown) => {
        calls.push({ table, op: 'eq', args: [col, v] });
        rows = rows.filter((r) => r[col] === v);
        return builder;
      },
      in: (col: string, vs: unknown[]) => {
        calls.push({ table, op: 'in', args: [col, vs] });
        rows = rows.filter((r) => vs.includes(r[col]));
        return builder;
      },
      gte: (col: string, v: string) => {
        rows = rows.filter((r) => String(r[col]) >= v);
        return builder;
      },
      lt: (col: string, v: string) => {
        rows = rows.filter((r) => String(r[col]) < v);
        return builder;
      },
      is: (col: string, v: null) => {
        rows = rows.filter((r) => (r[col] ?? null) === v);
        return builder;
      },
      or: () => builder,
      order: (col: string, opts?: { ascending?: boolean }) => {
        const dir = opts?.ascending === false ? -1 : 1;
        rows.sort((a, b) => (String(a[col]) < String(b[col]) ? -dir : dir));
        return builder;
      },
      limit: (n: number) => {
        rows = rows.slice(0, n);
        return builder;
      },
      maybeSingle: () => {
        single = true;
        return builder;
      },
      // biome-ignore lint/suspicious/noThenProperty: a thenable query, like PostgREST's
      then: (resolve: (v: unknown) => unknown) =>
        resolve({ data: single ? (rows[0] ?? null) : rows.map((r) => ({ ...r })), error: null }),
    };
    return builder;
  };
  // biome-ignore lint/suspicious/noExplicitAny: the fake stands in for SupabaseClient
  return { db: { from } as any, calls };
}

// --- Fixtures ---

const EVERYONE = ['staff', 'shift_lead', 'admin'];

function sop(id: string, slug: string, title: string, extra: Row = {}): Row {
  return {
    id,
    slug,
    title,
    category: 'Front desk',
    archived: false,
    view_roles: EVERYONE,
    edit_roles: ['admin'],
    view_emails: [],
    edit_emails: [],
    current_version: 1,
    content_md: '',
    ...extra,
  };
}

const OPENING_MD =
  '# Opening\n- [ ] Unlock doors\n- [ ] Turn on **heaters**\n- [!] Check [water](/x)\n- [ ] Fold towels';
const CLOSING_MD = '- [ ] Wipe benches\n- [ ] Lock up\n- [ ] Empty bins';

const SOPS: Row[] = [
  sop('s-open', 'opening', 'Opening Checklist', { content_md: OPENING_MD }),
  sop('s-close', 'closing', 'Closing Checklist', { content_md: CLOSING_MD }),
  sop('s-deep', 'deep-clean', 'Deep Clean', { view_roles: ['shift_lead', 'admin'] }),
  sop('s-fin', 'cash-count', 'Cash Count', {
    view_roles: ['admin'],
    view_emails: ['sam@pyresauna.com'],
  }),
  sop('s-old', 'old-opening', 'Old Opening', { archived: true }),
];

const VERSIONS: Row[] = [
  { sop_id: 's-open', version: 1, content_md: OPENING_MD },
  { sop_id: 's-close', version: 1, content_md: CLOSING_MD },
];

function check(index: number, text: string, by: string, at: string, skipped = false) {
  return { item_index: index, item_text: text, checked_by: by, checked_at: at, skipped };
}

function run(id: string, sopId: string, extra: Row): Row {
  return {
    id,
    sop_id: sopId,
    sop_version: 1,
    task_count: 3,
    status: 'completed',
    started_by: 'wes@pyresauna.com',
    ended_by: null,
    ended_at: null,
    sop_run_checks: [],
    ...extra,
  };
}

function allDone(by: string, at: string) {
  return [0, 1, 2].map((i) => check(i, `Item ${i + 1}`, by, at));
}

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

const RUNS: Row[] = [
  // Last night's closing: completed by Wes, one item skipped by Sam.
  run(ID(1), 's-close', {
    started_at: '2026-11-30T23:30:00.000Z',
    ended_at: '2026-12-01T00:10:00.000Z',
    ended_by: 'wes@pyresauna.com',
    sop_run_checks: [
      check(0, 'Wipe benches', 'wes@pyresauna.com', '2026-11-30T23:40:00.000Z'),
      check(1, 'Lock up', 'wes@pyresauna.com', '2026-12-01T00:10:00.000Z'),
      check(2, 'Empty bins', 'sam@pyresauna.com', '2026-11-30T23:50:00.000Z', true),
    ],
  }),
  // Saturday's opening: left unfinished by Sam, one done, one skipped, two never done.
  run(ID(2), 's-open', {
    task_count: 4,
    status: 'abandoned',
    started_by: 'sam@pyresauna.com',
    started_at: '2026-11-28T14:00:00.000Z',
    ended_at: '2026-11-29T05:00:00.000Z',
    sop_run_checks: [
      check(0, 'Unlock doors', 'sam@pyresauna.com', '2026-11-28T14:01:00.000Z'),
      check(1, 'Turn on **heaters**', 'sam@pyresauna.com', '2026-11-28T14:02:00.000Z', true),
    ],
  }),
  // A deep clean three weeks ago, by Wes.
  run(ID(3), 's-deep', {
    started_at: '2026-11-10T15:00:00.000Z',
    ended_by: 'wes@pyresauna.com',
    sop_run_checks: allDone('wes@pyresauna.com', '2026-11-10T15:30:00.000Z'),
  }),
  // Today's opening, still open.
  run(ID(4), 's-open', {
    task_count: 4,
    status: 'in_progress',
    started_by: 'sam@pyresauna.com',
    started_at: '2026-12-01T13:00:00.000Z',
    sop_run_checks: [check(0, 'Unlock doors', 'sam@pyresauna.com', '2026-12-01T13:00:00.000Z')],
  }),
  // A closing left open from Sunday (stale): reads as left unfinished.
  run(ID(5), 's-close', {
    status: 'in_progress',
    started_by: 'ana@pyresauna.com',
    started_at: '2026-11-29T23:00:00.000Z',
    sop_run_checks: [check(0, 'Wipe benches', 'ana@pyresauna.com', '2026-11-29T23:05:00.000Z')],
  }),
  // A cash count only admins and Sam (named) may read.
  run(ID(6), 's-fin', {
    started_by: 'ana@pyresauna.com',
    started_at: '2026-11-30T20:00:00.000Z',
    sop_run_checks: allDone('ana@pyresauna.com', '2026-11-30T20:10:00.000Z'),
  }),
  // A run of an archived SOP: admins only.
  run(ID(7), 's-old', {
    started_by: 'ana@pyresauna.com',
    started_at: '2026-11-30T12:00:00.000Z',
    sop_run_checks: allDone('ana@pyresauna.com', '2026-11-30T12:10:00.000Z'),
  }),
];

const NOW = new Date('2026-12-01T17:00:00.000Z'); // noon Eastern, Tue Dec 1

const SAM = {
  email: 'sam@pyresauna.com',
  access: { isAdmin: false, pages: ['/admin/sops'], source: 'db' as const },
};
const WES = {
  email: 'Wes@PyreSauna.com',
  access: { isAdmin: false, pages: ['/admin/sops'], source: 'db' as const },
};
const ANA = {
  email: 'ana@pyresauna.com',
  access: { isAdmin: true, pages: ['/admin/sops'], source: 'db' as const },
};

function db() {
  return fakeDb({ sops: SOPS, sop_runs: RUNS, sop_versions: VERSIONS });
}

// biome-ignore lint/suspicious/noExplicitAny: test reads the loose result shape
async function read(reader: typeof SAM, input: Record<string, unknown> = {}): Promise<any> {
  return readChecklistRuns(db().db, reader, input, NOW);
}

const ids = (result: { runs: { id: string }[] }) => result.runs.map((r) => r.id);

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

describe('checklistRunsRead grant', () => {
  it('is the SOP page grant', () => {
    expect(
      checklistRunsRead.canRead({ isAdmin: false, pages: ['/admin/sops'], source: 'db' })
    ).toBe(true);
    expect(
      checklistRunsRead.canRead({ isAdmin: false, pages: ['/admin/schedule'], source: 'db' })
    ).toBe(false);
    expect(checklistRunsRead.canRead({ isAdmin: true, pages: [], source: 'db' })).toBe(false);
  });
});

describe('parseRunsInput', () => {
  const today = '2026-12-01';
  it('defaults to the last 7 days, all statuses, the default limit', () => {
    expect(parseRunsInput({}, today)).toMatchObject({
      id: null,
      from: '2026-11-25',
      to: today,
      status: 'all',
      sop: '',
      person: '',
      gaps: false,
      detail: false,
      limit: DEFAULT_RUNS,
    });
  });
  it('looks at today only for open runs and 90 days for a named checklist', () => {
    expect(parseRunsInput({ status: 'open' }, today)).toMatchObject({ from: today, to: today });
    expect(parseRunsInput({ sop: 'deep clean' }, today)).toMatchObject({
      from: '2026-09-03',
      to: today,
    });
  });
  it('falls back on junk and caps limits and windows', () => {
    const q = parseRunsInput(
      { status: 'banana', from: 'yesterday', limit: 1e9, id: 'not-a-uuid', gaps: 'yes' },
      today
    );
    expect(q).toMatchObject({
      status: 'all',
      from: '2026-11-25',
      limit: MAX_RUNS,
      id: null,
      gaps: false,
    });
    expect(parseRunsInput({ limit: -4 }, today).limit).toBe(1);
    expect(parseRunsInput({ from: '2026-01-01', to: '2026-12-01' }, today)).toMatchObject({
      from: '2026-01-01',
      to: '2026-04-02',
    });
    expect(parseRunsInput({ status: 'Abandoned' }, today).status).toBe('unfinished');
    expect(parseRunsInput({ status: 'done' }, today).status).toBe('completed');
    expect(parseRunsInput({ sop: 'x'.repeat(500) }, today).sop).toHaveLength(80);
  });
  it('an id or detail switches to item-level detail with a tighter limit', () => {
    expect(parseRunsInput({ id: ID(2) }, today)).toMatchObject({
      id: ID(2),
      detail: true,
      limit: 3,
    });
    expect(parseRunsInput({ detail: true, limit: 50 }, today).limit).toBe(MAX_DETAIL_RUNS);
  });
});

describe('matchSops', () => {
  const sops = SOPS as unknown as Parameters<typeof matchSops>[0];
  const staff = { role: 'staff' as const, email: 'sam@pyresauna.com' };
  it('matches a slug, or every word against title/slug/section', () => {
    expect(matchSops(sops, staff, 'closing').map((s) => s.id)).toEqual(['s-close']);
    expect(matchSops(sops, staff, 'the opening checklist').map((s) => s.id)).toEqual(['s-open']);
    expect(matchSops(sops, staff, 'cash-count').map((s) => s.id)).toEqual(['s-fin']);
    expect(matchSops(sops, staff, 'clos').map((s) => s.id)).toEqual(['s-close']);
  });
  it('never names an SOP the viewer cannot read', () => {
    expect(matchSops(sops, staff, 'deep clean')).toEqual([]);
    expect(
      matchSops(sops, { role: 'shift_lead', email: 'wes@pyresauna.com' }, 'deep clean')
    ).toHaveLength(1);
    expect(matchSops(sops, staff, '').map((s) => s.id)).toEqual(['s-open', 's-close', 's-fin']);
    expect(
      matchSops(sops, { role: 'admin', email: '' }, 'opening checklist').map((s) => s.id)
    ).toEqual(['s-open', 's-old']);
  });
});

describe('resolvePersonEmails', () => {
  it('resolves me, a full name, a first name, and refuses ambiguity', () => {
    expect(resolvePersonEmails(STAFF, 'me', 'sam@pyresauna.com')).toMatchObject({ label: 'you' });
    const wes = resolvePersonEmails(STAFF, 'wes', 'sam@pyresauna.com');
    expect('emails' in wes && [...(wes.emails ?? [])]).toEqual(['wes@pyresauna.com']);
    expect(resolvePersonEmails(STAFF, 'Sam Lee', '')).toMatchObject({ label: 'Sam Lee' });
    expect(resolvePersonEmails(STAFF, 'sam', '')).toMatchObject({
      error: expect.stringContaining('Sammy Fox'),
    });
    expect(resolvePersonEmails(STAFF, 'zed', '')).toMatchObject({ error: expect.any(String) });
    expect(resolvePersonEmails(STAFF, 'anyone', '')).toEqual({ emails: null, label: null });
  });
});

describe('runState', () => {
  it('reads an open run from an earlier studio day as left unfinished', () => {
    expect(runState({ status: 'in_progress', started_at: '2026-11-29T23:00:00.000Z' }, NOW)).toBe(
      'left unfinished'
    );
    expect(runState({ status: 'in_progress', started_at: '2026-12-01T13:00:00.000Z' }, NOW)).toBe(
      'open'
    );
  });
  it('strips inline markdown from item text', () => {
    expect(plainItem('Turn on **heaters** and check [water](/admin/water)')).toBe(
      'Turn on heaters and check water'
    );
  });
});

describe('readChecklistRuns visibility', () => {
  it('a plain grant sees runs of the SOPs they may read, named grants included', async () => {
    const result = await read(SAM);
    expect(ids(result)).toEqual([ID(4), ID(1), ID(6), ID(5), ID(2)]);
    expect(result.scope).toBe('the checklists you can read');
  });
  it('a shift lead sees their role’s SOPs but not a document named for someone else', async () => {
    expect(ids(await read(WES))).toEqual([ID(4), ID(1), ID(5), ID(2)]);
    expect(ids(await read(WES, { sop: 'deep clean' }))).toEqual([ID(3)]);
  });
  it('an admin sees every run, archived documents included, without narrowing on sop_id', async () => {
    const fake = db();
    const result = (await readChecklistRuns(fake.db, ANA, {}, NOW)) as {
      runs: { id: string }[];
      scope: string;
    };
    expect(ids(result)).toEqual([ID(4), ID(1), ID(6), ID(7), ID(5), ID(2)]);
    expect(result.scope).toBe('every checklist');
    expect(fake.calls.some((c) => c.table === 'sop_runs' && c.op === 'in')).toBe(false);
  });
  it('a checklist the person cannot read reads as no match, with what they can read', async () => {
    const result = await read(SAM, { sop: 'deep clean' });
    expect(result.runs).toEqual([]);
    expect(result.note).toContain('No checklist you can read');
    expect(result.checklists).toEqual(['Cash Count', 'Closing Checklist', 'Opening Checklist']);
  });
  it('a run of an unreadable SOP is not found by id', async () => {
    expect(await read(SAM, { id: ID(3) })).toEqual({ error: 'Run not found', status: 404 });
    expect(await read(SAM, { id: ID(7) })).toMatchObject({ status: 404 });
    expect((await read(ANA, { id: ID(7) })).run.checklist).toBe('Old Opening');
  });
});

describe('readChecklistRuns filters', () => {
  it('answers "did anyone do the closing last night?"', async () => {
    const result = await read(SAM, { sop: 'closing', from: '2026-11-30', to: '2026-11-30' });
    expect(result.runs).toHaveLength(1);
    expect(result.runs[0]).toMatchObject({
      id: ID(1),
      checklist: 'Closing Checklist',
      status: 'completed',
      startedBy: 'Wes Moon',
      endedBy: 'Wes Moon',
      date: '2026-11-30',
      weekday: 'Mon',
      startedAt: '6:30 PM',
      endedAt: '7:10 PM',
      items: { total: 3, done: 2, skipped: 1, notDone: 0 },
      checkedBy: ['Wes Moon', 'Sam Lee'],
      skippedItems: ['Empty bins'],
      url: '/admin/sops/closing',
    });
  });
  it('answers "what was skipped on Saturday’s opening?" with skipped and never-done items', async () => {
    const result = await read(SAM, { sop: 'opening', from: '2026-11-28', to: '2026-11-28' });
    expect(result.runs[0]).toMatchObject({
      id: ID(2),
      weekday: 'Sat',
      status: 'left unfinished',
      endedBy: null,
      items: { total: 4, done: 1, skipped: 1, notDone: 2 },
      skippedItems: ['Turn on heaters'],
      notDoneItems: ['Check water', 'Fold towels'],
    });
  });
  it('answers "who ran the deep clean last?" from a 90-day default', async () => {
    const result = await read(WES, { sop: 'deep clean', limit: 1 });
    expect(result.window.from).toBe('2026-09-03');
    expect(result.runs[0]).toMatchObject({ startedBy: 'Wes Moon', date: '2026-11-10' });
  });
  it('status: open is today’s open runs; unfinished includes stale open runs', async () => {
    expect(ids(await read(SAM, { status: 'open' }))).toEqual([ID(4)]);
    const unfinished = await read(SAM, { status: 'unfinished' });
    expect(ids(unfinished)).toEqual([ID(5), ID(2)]);
    expect(unfinished.runs[0]).toMatchObject({
      status: 'left unfinished',
      notDoneItems: ['Lock up', 'Empty bins'],
    });
    expect(ids(await read(SAM, { status: 'completed' }))).toEqual([ID(1), ID(6)]);
    expect(ids(await read(SAM, { status: 'finished' }))).toEqual([ID(1), ID(6), ID(5), ID(2)]);
  });
  it('person matches anyone who started, ended or checked an item', async () => {
    expect(ids(await read(SAM, { person: 'me' }))).toEqual([ID(4), ID(1), ID(2)]);
    expect(ids(await read(SAM, { person: 'Ana' }))).toEqual([ID(6), ID(5)]);
    expect(await read(SAM, { person: 'sam' })).toMatchObject({ status: 400 });
  });
  it('gaps keeps runs with something skipped or left undone', async () => {
    expect(ids(await read(SAM, { gaps: true }))).toEqual([ID(1), ID(5), ID(2)]);
  });
  it('limits and reports truncation', async () => {
    const result = await read(SAM, { limit: 2 });
    expect(result).toMatchObject({ count: 2, matched: 5, truncated: true });
    expect((await read(SAM)).truncated).toBe(false);
  });
  it('flags the runs the asker started', async () => {
    const result = await read(SAM);
    expect(result.runs.find((r: { id: string }) => r.id === ID(4)).startedByYou).toBe(true);
    expect(result.runs.find((r: { id: string }) => r.id === ID(1)).startedByYou).toBe(false);
  });
});

describe('readChecklistRuns detail', () => {
  it('reads one run item by item from its pinned snapshot', async () => {
    const result = await read(SAM, { id: ID(2) });
    expect(result.run.itemRecord).toEqual([
      { n: 1, text: 'Unlock doors', state: 'done', by: 'Sam Lee', at: '9:01 AM' },
      { n: 2, text: 'Turn on heaters', state: 'skipped', by: 'Sam Lee', at: '9:02 AM' },
      { n: 3, text: 'Check water', required: true, state: 'not done' },
      { n: 4, text: 'Fold towels', state: 'not done' },
    ]);
  });
  it('detail: true adds the record to each listed run', async () => {
    const result = await read(SAM, {
      detail: true,
      sop: 'closing',
      from: '2026-11-30',
      to: '2026-11-30',
    });
    expect(result.runs[0].itemRecord[2]).toEqual({
      n: 3,
      text: 'Empty bins',
      state: 'skipped',
      by: 'Sam Lee',
      at: '6:50 PM',
    });
  });
  it('the compact list carries no item record', async () => {
    const result = await read(SAM);
    expect(result.runs.every((r: Record<string, unknown>) => !('itemRecord' in r))).toBe(true);
  });
});

describe('privacy', () => {
  it('never returns an email', async () => {
    for (const reader of [SAM, WES, ANA]) {
      for (const input of [{}, { detail: true, limit: 10 }, { id: ID(1) }, { sop: 'nothing' }]) {
        expect(JSON.stringify(await read(reader, input))).not.toContain('@');
      }
    }
  });
  it('names someone off the roster without their email', async () => {
    const fake = fakeDb({
      sops: SOPS,
      sop_versions: VERSIONS,
      sop_runs: [
        run(ID(8), 's-close', {
          started_by: 'gone@pyresauna.com',
          started_at: '2026-11-30T20:00:00.000Z',
        }),
      ],
    });
    const result = (await readChecklistRuns(fake.db, SAM, {}, NOW)) as {
      runs: { startedBy: string }[];
    };
    expect(result.runs[0].startedBy).toBe('someone not on the roster');
  });
});
