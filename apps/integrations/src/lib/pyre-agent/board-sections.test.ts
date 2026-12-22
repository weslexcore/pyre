import { describe, expect, it, vi } from 'vitest';
import type { BoardRow, BoardSectionRow } from '@/lib/db';

vi.mock('@/lib/db', () => ({ getDb: () => null }));

const OPS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GROWTH = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

let sections: Partial<BoardSectionRow>[] = [];
let boards: Partial<BoardRow>[] = [];

vi.mock('@/lib/boards/store', () => ({
  loadSections: async () => sections,
  loadBoards: async () => boards,
}));

const { checkSectionChange, replaySectionChange, sectionMoveBody } = await import(
  './board-sections'
);
const { readRequest } = await import('./actions');

const MANAGER = { isAdmin: false, pages: ['/admin/boards'] };
const STAFF = { isAdmin: false, pages: ['/admin/boards/rentals'] };
const db = {} as never;

function reset() {
  sections = [
    { id: OPS, name: 'Operations', sort_order: 0 },
    { id: GROWTH, name: 'Growth', sort_order: 1 },
  ];
  boards = [
    { id: 'b1', slug: 'cleaning', name: 'Cleaning', section_id: OPS, sort_order: 10 },
    { id: 'b2', slug: 'rentals', name: 'Rentals', section_id: null, sort_order: 10 },
    { id: 'b3', slug: 'events', name: 'Events', section_id: GROWTH, sort_order: 10 },
    { id: 'b4', slug: 'partners', name: 'Partners', section_id: GROWTH, sort_order: 20 },
  ];
}

describe('checkSectionChange', () => {
  it('creates a section and files a board into it, by name', async () => {
    reset();
    const result = await checkSectionChange(db, MANAGER, {
      createSections: ['Revenue'],
      moves: [{ board: 'rentals', section: 'revenue' }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal.details).toEqual(['New section: Revenue', 'Move Rentals to revenue']);
    expect(result.proposal.steps).toEqual([
      { method: 'POST', path: '/api/admin/board-sections', body: { name: 'Revenue' } },
      {
        method: 'PUT',
        path: '/api/admin/board-order',
        body: {},
        resolveSectionMove: { board: 'rentals', section: 'revenue' },
      },
    ]);
    // What actions.ts stores reads back as the same steps.
    expect(readRequest({ request: { steps: result.proposal.steps } })?.steps).toHaveLength(2);
  });

  it('renames, and takes a board out of every section', async () => {
    reset();
    const result = await checkSectionChange(db, MANAGER, {
      renameSections: [{ section: 'Growth', name: 'Marketing' }],
      moves: [{ board: 'cleaning', section: null }],
    });
    expect(result.ok && result.proposal.steps.map((s) => s.method)).toEqual(['PATCH', 'PUT']);
    expect(result.ok && result.proposal.details[1]).toBe(
      'Move Cleaning from Operations out of its section'
    );
  });

  it('refuses people who do not manage the boards, and what cannot be done', async () => {
    reset();
    expect(await checkSectionChange(db, STAFF, { createSections: ['X'] })).toMatchObject({
      ok: false,
    });
    expect(await checkSectionChange(db, MANAGER, {})).toMatchObject({ ok: false });
    expect(await checkSectionChange(db, MANAGER, { createSections: ['growth'] })).toMatchObject({
      ok: false,
      error: 'There is already a section called "growth"',
    });
    expect(
      await checkSectionChange(db, MANAGER, { moves: [{ board: 'rentals', section: 'Nowhere' }] })
    ).toMatchObject({ ok: false });
    expect(
      await checkSectionChange(db, MANAGER, { moves: [{ board: 'missing', section: 'Growth' }] })
    ).toMatchObject({ ok: false });
    // Already there: nothing to do.
    expect(
      await checkSectionChange(db, MANAGER, { moves: [{ board: 'events', section: 'Growth' }] })
    ).toMatchObject({ ok: false, error: 'That would not change anything' });
  });
});

describe('sectionMoveBody', () => {
  it('lists the boards already in the section, then the moved one', async () => {
    reset();
    expect(await sectionMoveBody(db, { board: 'cleaning', section: 'growth' })).toEqual({
      sectionId: GROWTH,
      boardIds: ['b3', 'b4', 'b1'],
    });
    expect(await sectionMoveBody(db, { board: 'cleaning', section: null })).toEqual({
      sectionId: null,
      boardIds: ['b2', 'b1'],
    });
    expect(await sectionMoveBody(db, { board: 'cleaning', section: 'Gone' })).toBeNull();
  });
});

describe('replaySectionChange', () => {
  it('runs each call, the moves worked out when they run, and reports what failed', async () => {
    reset();
    const calls: unknown[] = [];
    const outcome = await replaySectionChange(
      db,
      [
        { method: 'POST', path: '/api/admin/board-sections', body: { name: 'Revenue' } },
        {
          method: 'PUT',
          path: '/api/admin/board-order',
          body: {},
          resolveSectionMove: { board: 'rentals', section: 'Operations' },
        },
        {
          method: 'PUT',
          path: '/api/admin/board-order',
          body: {},
          resolveSectionMove: { board: 'gone', section: 'Operations' },
        },
      ],
      async (step) => {
        calls.push(step.body);
        return { status: 200, body: {} };
      }
    );
    expect(calls).toEqual([{ name: 'Revenue' }, { sectionId: OPS, boardIds: ['b1', 'b2'] }]);
    expect(outcome).toEqual({ ok: true, failed: ['moving gone'] });
  });
});
