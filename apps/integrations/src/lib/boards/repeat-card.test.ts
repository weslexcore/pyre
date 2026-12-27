import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./store', () => ({ loadColumns: async () => [{ id: 'todo', kind: 'open' }] }));
vi.mock('./create-card', () => ({ loadBoardFields: async () => [] }));
vi.mock('./events', () => ({ logBoardEvent: vi.fn() }));

import type { BoardCardRow } from '@/lib/db';
import { restartRepeat } from './repeat-card';

const FINISHED = {
  id: 'card',
  board_id: 'board',
  column_id: 'done',
  due_date: '2026-12-25',
  repeat_every: 1,
  repeat_unit: 'week',
  completed_at: '2026-12-23T15:00:00.000Z',
  assignee_emails: [],
  properties: {},
  remind_at: '2026-12-24T14:00:00.000Z',
  remind_emails: ['jo@pyre.example'],
  reminded_at: null,
} as unknown as BoardCardRow;

/** What the restart writes to the card. */
async function written(card: BoardCardRow): Promise<Partial<BoardCardRow>> {
  let patch: Partial<BoardCardRow> = {};
  const builder = {
    select: () => builder,
    update: (next: Partial<BoardCardRow>) => {
      patch = next;
      return builder;
    },
    eq: () => builder,
    not: () => builder,
    single: async () => ({ data: { ...card, ...patch }, error: null }),
    data: [],
  };
  const db = { from: () => builder } as unknown as SupabaseClient;
  await restartRepeat(db, card, 'wes@pyre.example', '2026-12-23');
  return patch;
}

describe('restartRepeat', () => {
  it('drops a reminder still waiting: the work it was about is done', async () => {
    expect(await written(FINISHED)).toMatchObject({
      completed_at: null,
      due_date: '2027-01-01',
      remind_at: null,
      remind_emails: [],
    });
  });

  it('leaves one that already went off as the record of when', async () => {
    const patch = await written({ ...FINISHED, reminded_at: '2026-12-24T14:00:01.000Z' });
    expect(patch).not.toHaveProperty('remind_at');
  });
});
