// Which stored files Pyre Agent may look at for whom: the same rules as the
// photos it may show (an admin-only note its author and the admins, a task
// its board, each source its page), never a staged upload, and only ever a
// short-lived signed link from the right bucket.

import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import type { DashboardAccess } from '@/lib/auth/access';
import { MEDIA_LINK_TTL_SECONDS, mediaForAgent } from './media';

type Row = Record<string, unknown>;

const signed: { bucket: string; path: string; ttl: number }[] = [];

function fakeDb(tables: Record<string, Row[]>): SupabaseClient {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const b = {
      select: () => b,
      eq: (c: string, v: unknown) => {
        rows = rows.filter((r) => r[c] === v);
        return b;
      },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    };
    return b;
  };
  const storage = {
    from: (bucket: string) => ({
      createSignedUrl: async (path: string, ttl: number) => {
        signed.push({ bucket, path, ttl });
        return { data: { signedUrl: `https://db.example/${bucket}/${path}?token=t` }, error: null };
      },
    }),
  };
  return { from, storage } as unknown as SupabaseClient;
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const file = (n: number, parent: Row, extra: Row = {}): Row => ({
  id: uuid(n),
  storage_path: `p/${n}.jpg`,
  file_name: `${n}.jpg`,
  mime_type: 'image/jpeg',
  size_bytes: 1000,
  kind: 'photo',
  created_at: '2026-12-10T17:00:00Z',
  ...parent,
  ...extra,
});

const db = fakeDb({
  shift_note_attachments: [
    file(
      2,
      { note_id: uuid(20) },
      { kind: 'video', mime_type: 'video/mp4', file_name: 'leak.mov' }
    ),
    file(3, { note_id: uuid(21) }),
    file(6, { note_id: null }),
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
      body: 'Private',
      author_email: 'lee@x.co',
      admin_only: true,
    },
  ],
  board_attachments: [file(8, { card_id: uuid(40) }), file(9, { card_id: uuid(41) })],
  board_cards: [
    { id: uuid(40), title: 'Fix the valve', board_id: uuid(50) },
    { id: uuid(41), title: 'Secret plan', board_id: uuid(51) },
  ],
  boards: [
    { id: uuid(50), slug: 'repairs', name: 'Repairs' },
    { id: uuid(51), slug: 'owners', name: 'Owners' },
  ],
  sop_media: [
    file(1, { title: 'Breaker panel', kind: 'image', status: 'ready' }),
    file(10, { title: 'Draft', kind: 'image', status: 'uploading' }),
  ],
});

const reader = (pages: string[], email = 'sam@x.co', isAdmin = false) => ({
  email,
  access: { isAdmin, pages, source: 'db' } as DashboardAccess,
});

const notes = reader(['/admin/shift-notes']);

describe('mediaForAgent', () => {
  it('signs a note file the person can see, briefly, from its own bucket', async () => {
    signed.length = 0;
    const out = await mediaForAgent(db, notes, { source: 'shift_notes', id: uuid(2) });
    expect(out).toMatchObject({
      mediaId: uuid(2),
      fileName: 'leak.mov',
      mimeType: 'video/mp4',
      kind: 'video',
      about: 'the shift note of 2026-12-10: "Valve leaks"',
      url: `/admin/shift-notes#note-${uuid(20)}`,
      signedUrl: 'https://db.example/shift-note-media/p/2.jpg?token=t',
    });
    expect(signed).toEqual([
      { bucket: 'shift-note-media', path: 'p/2.jpg', ttl: MEDIA_LINK_TTL_SECONDS },
    ]);
  });

  it('keeps an admin-only note to its author and the admins', async () => {
    expect(await mediaForAgent(db, notes, { source: 'shift_notes', id: uuid(3) })).toMatchObject({
      status: 404,
    });
    expect(
      await mediaForAgent(db, reader(['/admin/shift-notes'], 'lee@x.co'), {
        source: 'shift_notes',
        id: uuid(3),
      })
    ).toMatchObject({ mediaId: uuid(3) });
    expect(
      await mediaForAgent(db, reader(['/admin/shift-notes'], 'boss@x.co', true), {
        source: 'shift_notes',
        id: uuid(3),
      })
    ).toMatchObject({ mediaId: uuid(3) });
  });

  it('never opens a staged upload', async () => {
    expect(
      await mediaForAgent(db, reader(['/admin/shift-notes'], 'boss@x.co', true), {
        source: 'shift_notes',
        id: uuid(6),
      })
    ).toMatchObject({ status: 404 });
  });

  it('refuses a source whose page the person lacks', async () => {
    expect(await mediaForAgent(db, notes, { source: 'tasks', id: uuid(8) })).toMatchObject({
      status: 403,
    });
  });

  it('follows the board a task file is on', async () => {
    const boards = reader(['board:repairs']);
    expect(await mediaForAgent(db, boards, { source: 'tasks', id: uuid(8) })).toMatchObject({
      about: 'the task "Fix the valve" on Repairs',
    });
    expect(await mediaForAgent(db, boards, { source: 'tasks', id: uuid(9) })).toMatchObject({
      status: 404,
    });
  });

  it('opens only ready SOP library files', async () => {
    const sops = reader(['/admin/sops']);
    expect(await mediaForAgent(db, sops, { source: 'sops', id: uuid(1) })).toMatchObject({
      about: 'the SOP library (Breaker panel)',
    });
    expect(await mediaForAgent(db, sops, { source: 'sops', id: uuid(10) })).toMatchObject({
      status: 404,
    });
  });

  it('asks for a source and a uuid', async () => {
    expect(await mediaForAgent(db, notes, { id: uuid(2) })).toHaveProperty('error');
    expect(await mediaForAgent(db, notes, { source: 'shift_notes', id: 'x' })).toHaveProperty(
      'error'
    );
  });
});
