// Which photos Pyre Agent may show whom: each source follows its page, an
// admin-only note its author and the admins, a task its board; and what it is
// handed is markdown that draws them.

import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import type { DashboardAccess } from '@/lib/auth/access';
import { photoEmbed, photoSources, photosForAgent } from './photos';

type Row = Record<string, unknown>;

/** Just enough of supabase-js: filters over arrays. */
function fakeDb(tables: Record<string, Row[]>): SupabaseClient {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const keep = (test: (row: Row) => boolean) => {
      rows = rows.filter(test);
      return b;
    };
    const b = {
      select: () => b,
      eq: (c: string, v: unknown) => keep((r) => r[c] === v),
      in: (c: string, v: unknown[]) => keep((r) => v.includes(r[c])),
      not: (c: string) => keep((r) => r[c] != null),
      gte: (c: string, v: string) => keep((r) => Date.parse(String(r[c])) >= Date.parse(v)),
      lt: (c: string, v: string) => keep((r) => Date.parse(String(r[c])) < Date.parse(v)),
      order: () => b,
      limit: (n: number) => {
        rows = rows.slice(0, n);
        return b;
      },
      // biome-ignore lint/suspicious/noThenProperty: a thenable query, like supabase-js
      then: (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null }),
    };
    return b;
  };
  return { from } as unknown as SupabaseClient;
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const file = (n: number, parent: Row, day: string): Row => ({
  id: uuid(n),
  kind: 'photo',
  mime_type: 'image/jpeg',
  created_at: `2026-12-${day}T17:00:00Z`,
  ...parent,
});

const db = fakeDb({
  sop_media: [
    {
      id: uuid(1),
      title: 'Breaker [panel]',
      file_name: 'panel.jpg',
      kind: 'image',
      status: 'ready',
      created_at: '2026-12-01T17:00:00Z',
    },
  ],
  shift_note_attachments: [
    file(2, { note_id: uuid(20) }, '10'),
    file(3, { note_id: uuid(21) }, '11'),
    file(4, { note_id: uuid(20), kind: 'video' }, '12'),
    file(5, { note_id: uuid(20), mime_type: 'image/heic' }, '12'),
    file(6, { note_id: null }, '12'),
  ],
  shift_notes: [
    {
      id: uuid(20),
      note_date: '2026-12-10',
      body: 'Valve leaks',
      author_email: 'lee@x.co',
      admin_only: false,
    },
    {
      id: uuid(21),
      note_date: '2026-12-11',
      body: 'Valve, privately',
      author_email: 'lee@x.co',
      admin_only: true,
    },
  ],
  lost_found_attachments: [file(7, { item_id: uuid(30) }, '13')],
  lost_found_items: [
    { id: uuid(30), title: 'Black bottle', description: 'dented', reference: 'LF-2026-0001' },
  ],
  board_attachments: [file(8, { card_id: uuid(40) }, '14'), file(9, { card_id: uuid(41) }, '15')],
  board_cards: [
    { id: uuid(40), title: 'Fix the valve', board_id: uuid(50) },
    { id: uuid(41), title: 'Secret valve plan', board_id: uuid(51) },
  ],
  boards: [
    { id: uuid(50), slug: 'repairs', name: 'Repairs' },
    { id: uuid(51), slug: 'owners', name: 'Owners' },
  ],
});

const reader = (pages: string[], email = 'sam@x.co', isAdmin = false) => ({
  email,
  access: { isAdmin, pages, source: 'db' } as DashboardAccess,
});

async function srcs(who: ReturnType<typeof reader>, input: Record<string, unknown>) {
  const out = (await photosForAgent(db, who, input)) as { photos: { embed: string }[] };
  return out.photos.map((photo) => /\]\((\S+)\)$/.exec(photo.embed)?.[1]);
}

describe('photosForAgent', () => {
  it('searches only the sources whose page the person holds', async () => {
    const who = reader(['/admin/lost-found', 'board:repairs']);
    expect(photoSources(who.access)).toEqual(['lost_found', 'tasks']);
    expect(await srcs(who, {})).toEqual([
      `/api/admin/board-media?id=${uuid(8)}`,
      `/api/admin/lost-found-media?id=${uuid(7)}`,
    ]);
    expect(await photosForAgent(db, who, { source: 'shift_notes' })).toMatchObject({ status: 403 });
    expect(photoSources(reader(['/admin/schedule']).access)).toEqual([]);
  });

  it('keeps an admin-only note to its author, and leaves out what cannot be drawn', async () => {
    const pages = ['/admin/shift-notes'];
    const open = `/api/admin/shift-note-media?id=${uuid(2)}`;
    const closed = `/api/admin/shift-note-media?id=${uuid(3)}`;
    expect(await srcs(reader(pages), { query: 'valve' })).toEqual([open]);
    expect(await srcs(reader(pages, 'lee@x.co'), { query: 'valve' })).toEqual([closed, open]);
    expect(await srcs(reader(pages, 'boss@x.co', true), { query: 'valve' })).toEqual([
      closed,
      open,
    ]);
  });

  it('narrows by words, one record, and dates', async () => {
    const who = reader(['/admin/sops', '/admin/lost-found']);
    expect(await srcs(who, { query: 'dented bottle' })).toHaveLength(1);
    expect(await srcs(who, { query: 'red bottle' })).toEqual([]);
    expect(await srcs(who, { source: 'lost_found', id: uuid(30) })).toHaveLength(1);
    expect(await srcs(who, { source: 'lost_found', id: uuid(31) })).toEqual([]);
    expect(await srcs(who, { to: '2026-12-05' })).toEqual([`/api/admin/sop-images/${uuid(1)}`]);
    expect(await photosForAgent(db, who, { id: uuid(30) })).toHaveProperty('error');
  });

  it('writes a description that cannot close its own brackets', () => {
    expect(photoEmbed('Breaker [panel]\nleft', '/x')).toBe('![Breaker panel left](/x)');
    expect(photoEmbed('[]', '/x')).toBe('![Photo](/x)');
  });
});
