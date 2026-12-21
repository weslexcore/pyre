import { describe, expect, it, vi } from 'vitest';
import type { MemoryRow } from './memories';

vi.mock('@/lib/db', () => ({ getDb: () => null }));

const MINE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const THEIRS = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SAM = 'sam@pyresauna.com';

let rows: MemoryRow[] = [];

function row(id: string, owner: string, content: string): MemoryRow {
  return {
    id,
    owner_email: owner,
    content,
    source: 'person',
    created_at: '2026-12-20T10:00:00Z',
    updated_at: '2026-12-20T10:00:00Z',
  };
}

/** Just enough of the query builder: eq filters, then a list or one row. */
function fakeDb() {
  return {
    from: () => {
      const filters: [keyof MemoryRow, string][] = [];
      const matching = () => rows.filter((r) => filters.every(([k, v]) => r[k] === v));
      const query = {
        select: () => query,
        order: () => query,
        eq: (key: keyof MemoryRow, value: string) => {
          filters.push([key, value]);
          return query;
        },
        limit: async () => ({ data: matching(), error: null }),
        maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
      };
      return query;
    },
  } as never;
}

const {
  checkMemoryCreate,
  checkMemoryDelete,
  checkMemoryUpdate,
  parseMemoryContent,
  MAX_MEMORIES,
} = await import('./memories');
const { readRequest } = await import('./actions');
const { appliesWithoutAsking, ACTION_KINDS, MEMORY_ACTION_KINDS } = await import('./types');

describe('parseMemoryContent', () => {
  it('keeps one tidy line', () => {
    expect(parseMemoryContent('  Prefers\n bullet   points ')).toEqual({
      ok: true,
      content: 'Prefers bullet points',
    });
  });

  it('refuses blank, too long, and not text', () => {
    expect(parseMemoryContent('   ').ok).toBe(false);
    expect(parseMemoryContent('x'.repeat(501)).ok).toBe(false);
    expect(parseMemoryContent(42).ok).toBe(false);
  });
});

describe('checkMemoryCreate', () => {
  it('stores the call the settings page makes, marked as the agent', async () => {
    rows = [];
    const result = await checkMemoryCreate(fakeDb(), SAM, { content: 'Works Saturday mornings' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal.summary).toBe('Remember: Works Saturday mornings');
    expect(result.proposal.steps).toEqual([
      {
        method: 'POST',
        path: '/api/admin/agent-memories',
        body: { content: 'Works Saturday mornings', source: 'agent' },
      },
    ]);
    // What actions.ts stores reads back as the same steps.
    expect(readRequest({ request: { steps: result.proposal.steps } })?.steps).toHaveLength(1);
  });

  it('refuses one they already have, in any case', async () => {
    rows = [row(MINE, SAM, 'Works Saturday mornings')];
    const result = await checkMemoryCreate(fakeDb(), SAM, { content: 'works saturday MORNINGS' });
    expect(result).toMatchObject({ ok: false });
  });

  it('refuses past the limit', async () => {
    rows = Array.from({ length: MAX_MEMORIES }, (_, i) =>
      row(`${i}`.padStart(8, '0') + MINE.slice(8), SAM, `Fact ${i}`)
    );
    const result = await checkMemoryCreate(fakeDb(), SAM, { content: 'One more' });
    expect(result).toMatchObject({ ok: false });
  });
});

describe('checkMemoryUpdate and checkMemoryDelete', () => {
  it('rewrite and forget their own memory by id', async () => {
    rows = [row(MINE, SAM, 'Works Saturday mornings')];
    const update = await checkMemoryUpdate(fakeDb(), SAM, {
      id: MINE,
      content: 'Works Sunday mornings',
    });
    expect(update.ok).toBe(true);
    if (update.ok) {
      expect(update.proposal.details).toEqual([
        'Was: Works Saturday mornings',
        'Now: Works Sunday mornings',
      ]);
      expect(update.proposal.steps[0]).toMatchObject({
        method: 'PATCH',
        query: { id: MINE },
        body: { content: 'Works Sunday mornings', source: 'agent' },
      });
    }
    const forget = await checkMemoryDelete(fakeDb(), SAM, { id: MINE });
    expect(forget.ok).toBe(true);
    if (forget.ok) {
      expect(forget.proposal.steps).toEqual([
        { method: 'DELETE', path: '/api/admin/agent-memories', query: { id: MINE }, body: {} },
      ]);
    }
  });

  it("never reach someone else's", async () => {
    rows = [row(THEIRS, 'alex@pyresauna.com', 'Leads Tuesday shifts')];
    expect(
      await checkMemoryUpdate(fakeDb(), SAM, { id: THEIRS, content: 'Leads nothing' })
    ).toMatchObject({ ok: false });
    expect(await checkMemoryDelete(fakeDb(), SAM, { id: THEIRS })).toMatchObject({ ok: false });
  });

  it('refuse a rewrite that changes nothing', async () => {
    rows = [row(MINE, SAM, 'Works Saturday mornings')];
    expect(
      await checkMemoryUpdate(fakeDb(), SAM, { id: MINE, content: 'Works Saturday mornings' })
    ).toMatchObject({ ok: false });
  });
});

describe('memory kinds and auto-approve', () => {
  it('are proposal kinds that ask until auto-approve is on, and not after', () => {
    for (const kind of MEMORY_ACTION_KINDS) {
      expect(ACTION_KINDS).toContain(kind);
      expect(appliesWithoutAsking({ autoApprove: false, alwaysAsk: [] }, kind)).toBe(false);
      expect(appliesWithoutAsking({ autoApprove: true, alwaysAsk: [] }, kind)).toBe(true);
      expect(appliesWithoutAsking({ autoApprove: true, alwaysAsk: [kind] }, kind)).toBe(false);
    }
  });
});
