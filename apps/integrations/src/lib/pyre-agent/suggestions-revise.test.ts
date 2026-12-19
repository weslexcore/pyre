// Pyre Agent revising a pending suggestion on the feedback of the person in
// the chat ("Chat about this"): who may have it revised, what is kept, and
// that it is saved as their own working copy.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageAccess } from '@/components/admin/adminTools';
import type { AgentSuggestionRow } from '@/lib/db';

const rows = new Map<string, AgentSuggestionRow>();
const edits: { id: string; payload: unknown; by: string }[] = [];
let editAnswer: { ok: false; status: 422; error: string } | null = null;

vi.mock('@/lib/settings/store', () => ({ getSetting: async () => true }));
vi.mock('@/lib/suggestions/store', () => ({
  insertSuggestions: vi.fn(),
  loadSuggestion: async (_db: unknown, id: string) => rows.get(id) ?? null,
}));
vi.mock('@/lib/suggestions/approve', () => ({
  editSuggestion: async (_db: unknown, id: string, input: { payload: unknown; by: string }) => {
    if (editAnswer) return editAnswer;
    edits.push({ id, ...input });
    const row = rows.get(id) as AgentSuggestionRow;
    return {
      ok: true,
      suggestion: { ...row, edited_payload: input.payload, edited_by: input.by },
    };
  },
}));

vi.mock('@/lib/boards/people', () => ({
  listAssignable: async () => [
    { email: 'wes@pyresauna.com', name: 'Wes Moon' },
    { email: 'sam@pyresauna.com', name: 'Sam Lee' },
    { email: 'sam.r@pyresauna.com', name: 'Sam Rivera' },
  ],
}));
vi.mock('@/lib/auth/access', () => ({
  listStaff: async () => [
    { id: 'aaaaaaaa-0000-4000-8000-000000000001', email: 'wes@pyresauna.com' },
    { id: 'aaaaaaaa-0000-4000-8000-000000000002', email: 'Sam@PyreSauna.com' },
    { id: 'aaaaaaaa-0000-4000-8000-000000000003', email: 'sam.r@pyresauna.com' },
  ],
}));

const { mergeRevision, reviseFromConversation } = await import('./suggestions');

const ID = '9d1e2f3a-4b5c-4d6e-8f70-112233445566';
const ADMIN: PageAccess = { isAdmin: true, pages: [] };
const STAFF: PageAccess = { isAdmin: false, pages: ['/admin/ask'] };
const DB = {} as never;

function seed(extra: Partial<AgentSuggestionRow> = {}): void {
  rows.set(ID, {
    id: ID,
    kind: 'board_card.create',
    status: 'pending',
    payload: {
      board: 'goals',
      columnKey: null,
      title: 'Replace left tub filter',
      notesMd: 'Water is cloudy.',
      dueDate: '2026-09-27',
      assigneeEmails: ['wes@pyresauna.com'],
      properties: {},
    },
    edited_payload: null,
    ...extra,
  } as AgentSuggestionRow);
}

beforeEach(() => {
  rows.clear();
  edits.length = 0;
  editAnswer = null;
});

describe('mergeRevision', () => {
  it('replaces the fields sent and keeps the rest', () => {
    expect(mergeRevision({ a: 1, b: [1, 2], c: 'x' }, { b: [3] })).toEqual({
      a: 1,
      b: [3],
      c: 'x',
    });
  });

  it('starts from nothing when the stored form is not an object', () => {
    expect(mergeRevision(null, { a: 1 })).toEqual({ a: 1 });
    expect(mergeRevision(['x'], { a: 1 })).toEqual({ a: 1 });
  });
});

describe('reviseFromConversation', () => {
  it("saves the change as the person's own edit, people and ids untouched", async () => {
    seed();
    const result = await reviseFromConversation(DB, ADMIN, {
      id: ID,
      changes: { dueDate: '2026-10-02', title: 'Replace the filter' },
      by: 'sam@pyresauna.com',
    });
    expect(result).toMatchObject({
      ok: true,
      suggestion: { id: ID, kind: 'board_card.create', status: 'pending' },
    });
    expect(edits).toEqual([
      {
        id: ID,
        by: 'sam@pyresauna.com',
        payload: expect.objectContaining({
          title: 'Replace the filter',
          dueDate: '2026-10-02',
          notesMd: 'Water is cloudy.',
          assigneeEmails: ['wes@pyresauna.com'],
        }),
      },
    ]);
  });

  it('builds on an earlier edit, not on the original', async () => {
    seed({ edited_payload: { title: 'Hand edited', notesMd: 'Mine.' } as never });
    await reviseFromConversation(DB, ADMIN, {
      id: ID,
      changes: { notesMd: 'Shorter.' },
      by: 'a@b.co',
    });
    expect(edits[0]?.payload).toEqual({ title: 'Hand edited', notesMd: 'Shorter.' });
  });

  it('refuses someone who does not decide it, a decided one, and an unknown id', async () => {
    seed();
    const change = { id: ID, changes: { title: 'x' }, by: 'sam@pyresauna.com' };
    expect(await reviseFromConversation(DB, STAFF, change)).toMatchObject({
      ok: false,
      status: 403,
    });
    seed({ status: 'approved' });
    expect(await reviseFromConversation(DB, ADMIN, change)).toMatchObject({
      ok: false,
      status: 409,
    });
    rows.clear();
    expect(await reviseFromConversation(DB, ADMIN, change)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(edits).toHaveLength(0);
  });

  it('takes people as names or staff ids and saves their addresses', async () => {
    seed();
    await reviseFromConversation(DB, ADMIN, {
      id: ID,
      changes: { assigneeEmails: ['Sam Lee', 'aaaaaaaa-0000-4000-8000-000000000003', 'wes'] },
      by: 'a@b.co',
    });
    expect(edits[0]?.payload).toMatchObject({
      assigneeEmails: ['sam@pyresauna.com', 'sam.r@pyresauna.com', 'wes@pyresauna.com'],
      title: 'Replace left tub filter',
    });
  });

  it('saves nothing when a name is unknown or could be two people', async () => {
    seed();
    const twoSams = await reviseFromConversation(DB, ADMIN, {
      id: ID,
      changes: { assigneeEmails: ['Sam'], title: 'x' },
      by: 'a@b.co',
    });
    expect(twoSams).toMatchObject({ ok: false, status: 422 });
    expect(twoSams.ok ? '' : twoSams.error).toMatch(/Sam Lee or Sam Rivera.*Nothing was saved/);
    const nobody = await reviseFromConversation(DB, ADMIN, {
      id: ID,
      changes: { assigneeEmails: ['Jordan'] },
      by: 'a@b.co',
    });
    expect(nobody.ok ? '' : nobody.error).toMatch(/Nobody on the roster is called "Jordan"/);
    expect(edits).toHaveLength(0);
  });

  it('leaves a field alone that is not a list of people for that kind', async () => {
    seed({ kind: 'sop.create', payload: { title: 'T', slug: 't' } as never });
    await reviseFromConversation(DB, ADMIN, {
      id: ID,
      changes: { assigneeEmails: ['Sam Lee'] },
      by: 'a@b.co',
    });
    expect(edits[0]?.payload).toMatchObject({ assigneeEmails: ['Sam Lee'] });
  });

  it('refuses an empty change and passes a shape error back', async () => {
    seed();
    expect(
      await reviseFromConversation(DB, ADMIN, { id: ID, changes: {}, by: 'a@b.co' })
    ).toMatchObject({ ok: false, status: 400 });
    editAnswer = { ok: false, status: 422, error: 'title must be 1–200 characters' };
    const refused = await reviseFromConversation(DB, ADMIN, {
      id: ID,
      changes: { title: '' },
      by: 'a@b.co',
    });
    expect(refused).toMatchObject({ ok: false, status: 422 });
    expect(refused.ok ? '' : refused.error).toMatch(/title must be.*Nothing was saved/);
  });
});
