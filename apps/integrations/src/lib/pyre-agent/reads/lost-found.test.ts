// Pyre Agent's Lost & Found read: everyone with the page reads the whole log,
// filtered to what the question needs, and nothing a guest gave us (their
// address, member id) or a staff address ever comes back.

import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import type {
  LostFoundAttachmentRow,
  LostFoundEventRow,
  LostFoundItemRow,
  LostFoundNoticeRow,
} from '@/lib/db';

vi.mock('@/lib/sops/people', () => ({
  getPeopleNames: async (emails: Iterable<string>) => {
    const roster: Record<string, string> = {
      'sam@pyresauna.com': 'Sam Lee',
      'ana@pyresauna.com': 'Ana Ruiz',
    };
    const out: Record<string, string> = {};
    for (const e of emails) if (roster[e]) out[e] = roster[e];
    return out;
  },
}));

const {
  LOST_FOUND_READ,
  itemDetail,
  parseLostFoundInput,
  shapeList,
  statusesFor,
  scrub,
  DEFAULT_LIMIT,
  MAX_LIMIT,
} = await import('./lost-found');

const NOW = Date.parse('2026-12-01T17:00:00Z');

let seq = 0;
function item(extra: Partial<LostFoundItemRow> = {}): LostFoundItemRow {
  seq += 1;
  const id = `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
  return {
    id,
    reference: `LF-2026-${String(seq).padStart(4, '0')}`,
    status: 'unclaimed',
    title: 'Black water bottle',
    description: 'Hydro Flask, sticker of a fern',
    found_at: '2026-11-28T23:30:00Z',
    left_window_start: '2026-11-28T17:30:00Z',
    left_window_end: '2026-11-28T23:30:00Z',
    chosen_session_ids: ['m1', 'm2'],
    storage_location: 'front desk bin',
    owner_member_id: '12345',
    owner_name: null,
    owner_email: null,
    owner_confirmed: false,
    donate_after: '2026-12-28T23:30:00Z',
    claimed_by_email: null,
    claimed_by_name: null,
    claimed_at: null,
    picked_up_at: null,
    picked_up_by: null,
    picked_up_note: null,
    donated_at: null,
    donated_by: null,
    logged_by: 'sam@pyresauna.com',
    logged_by_name: 'Sam',
    created_at: '2026-11-28T23:31:00Z',
    updated_at: '2026-11-28T23:31:00Z',
    ...extra,
  };
}

const PEOPLE = { 'sam@pyresauna.com': 'Sam Lee', 'ana@pyresauna.com': 'Ana Ruiz' };
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

// --- A tiny in-memory PostgREST, enough for the read's queries ---

type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>) {
  const calls: { table: string; ops: [string, ...unknown[]][] }[] = [];
  const from = (table: string) => {
    const ops: [string, ...unknown[]][] = [];
    calls.push({ table, ops });
    let rows = [...(tables[table] ?? [])];
    let single = false;
    const b = {
      select: () => b,
      eq: (c: string, v: unknown) => {
        ops.push(['eq', c, v]);
        rows = rows.filter((r) => r[c] === v);
        return b;
      },
      in: (c: string, v: unknown[]) => {
        ops.push(['in', c, v]);
        rows = rows.filter((r) => v.includes(r[c]));
        return b;
      },
      gte: (c: string, v: string) => {
        ops.push(['gte', c, v]);
        rows = rows.filter((r) => Date.parse(String(r[c])) >= Date.parse(v));
        return b;
      },
      lt: (c: string, v: string) => {
        ops.push(['lt', c, v]);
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
  return { db: { from } as unknown as SupabaseClient, calls };
}

const READER = {
  email: 'sam@pyresauna.com',
  access: { isAdmin: false, pages: ['/admin/lost-found'], source: 'db' as const },
};

describe('canRead', () => {
  it('is the page grant (or the manage key that implies it), and nothing else', () => {
    expect(
      LOST_FOUND_READ.canRead({ isAdmin: false, pages: ['/admin/lost-found'], source: 'db' })
    ).toBe(true);
    expect(
      LOST_FOUND_READ.canRead({ isAdmin: false, pages: ['lost-found:manage'], source: 'db' })
    ).toBe(true);
    expect(
      LOST_FOUND_READ.canRead({ isAdmin: false, pages: ['/admin/incidents'], source: 'db' })
    ).toBe(false);
    // Admin is not a page: an admin without the grant does not read the log.
    expect(LOST_FOUND_READ.canRead({ isAdmin: true, pages: [], source: 'db' })).toBe(false);
  });
});

describe('parseLostFoundInput', () => {
  it('defaults to what is on hand, 25 rows', () => {
    const input = parseLostFoundInput({});
    expect(input).toMatchObject({
      id: null,
      status: 'on_hand',
      limit: DEFAULT_LIMIT,
      asked: 'any',
    });
    expect(input.query).toEqual([]);
  });

  it('searches every status when the question names a thing', () => {
    expect(parseLostFoundInput({ query: '  Black  water bottle ' })).toMatchObject({
      status: 'all',
      query: ['black', 'water', 'bottle'],
    });
    expect(parseLostFoundInput({ query: 'bottle', status: 'claims' }).status).toBe('claims');
  });

  it('falls back on junk and clamps the limit', () => {
    const input = parseLostFoundInput({
      status: 'lost',
      limit: 5000,
      from: 'yesterday',
      donateBy: 42,
      asked: 'maybe',
      id: 'DROP TABLE',
    });
    expect(input).toMatchObject({
      status: 'on_hand',
      limit: MAX_LIMIT,
      from: null,
      donateBy: null,
      asked: 'any',
      id: null,
    });
    expect(parseLostFoundInput({ limit: 0 }).limit).toBe(1);
    expect(parseLostFoundInput({ limit: '7' }).limit).toBe(7);
    expect(parseLostFoundInput({ query: 'x'.repeat(500) }).query[0].length).toBeLessThanOrEqual(
      100
    );
  });

  it('takes an id or a case number, and swaps a backwards window', () => {
    expect(parseLostFoundInput({ id: 'lf-2026-0042' }).id).toBe('LF-2026-0042');
    expect(parseLostFoundInput({ reference: 'LF-2026-7' }).id).toBe('LF-2026-7');
    const uuid = '0a0a0a0a-0000-4000-8000-000000000001';
    expect(parseLostFoundInput({ id: uuid }).id).toBe(uuid);
    expect(parseLostFoundInput({ from: '2026-12-01', to: '2026-11-01' })).toMatchObject({
      from: '2026-11-01',
      to: '2026-12-01',
    });
  });

  it('maps status groups to the page tabs', () => {
    expect(statusesFor('on_hand')).toEqual([
      'unclaimed',
      'claim_pending',
      'claimed',
      'due_for_donation',
    ]);
    expect(statusesFor('claims')).toEqual(['claim_pending', 'claimed']);
    expect(statusesFor('closed')).toEqual(['picked_up', 'donated', 'discarded']);
    expect(statusesFor('donated')).toEqual(['donated']);
    expect(statusesFor('all')).toBeNull();
  });
});

describe('shapeList', () => {
  const bottle = item({
    owner_email: 'guest@gmail.com',
    owner_name: 'Jo Guest',
    owner_confirmed: true,
    status: 'claimed',
  });
  const towel = item({ title: 'Grey towel', description: 'monogram; call jo@example.com' });
  const ring = item({ title: 'Silver ring', description: null, storage_location: 'safe' });
  const counts = { photos: { [bottle.id]: 2 }, asked: { [bottle.id]: 3, [towel.id]: 1 } };

  it('matches every word against title, description and storage spot', () => {
    const input = parseLostFoundInput({ query: 'fern bottle' });
    const out = shapeList([bottle, towel, ring], counts, PEOPLE, input, NOW, false);
    expect(out.items.map((i) => i.id)).toEqual([bottle.id]);
    expect(parseLostFoundInput({ query: 'safe' }).query).toEqual(['safe']);
    expect(
      shapeList(
        [bottle, towel, ring],
        counts,
        PEOPLE,
        parseLostFoundInput({ query: 'safe' }),
        NOW,
        false
      ).count
    ).toBe(1);
  });

  it('filters on whether guests were asked', () => {
    const asked = shapeList(
      [bottle, towel, ring],
      counts,
      PEOPLE,
      parseLostFoundInput({ asked: 'asked' }),
      NOW,
      false
    );
    expect(asked.items.map((i) => i.id)).toEqual([bottle.id, towel.id]);
    const notAsked = shapeList(
      [bottle, towel, ring],
      counts,
      PEOPLE,
      parseLostFoundInput({ asked: 'not_asked' }),
      NOW,
      false
    );
    expect(notAsked.items.map((i) => i.id)).toEqual([ring.id]);
  });

  it('limits, counts and flags truncation', () => {
    const out = shapeList(
      [bottle, towel, ring],
      counts,
      PEOPLE,
      parseLostFoundInput({ limit: 2 }),
      NOW,
      false
    );
    expect(out).toMatchObject({ count: 3, truncated: true });
    expect(out.items).toHaveLength(2);
    expect(shapeList([ring], counts, PEOPLE, parseLostFoundInput({}), NOW, true).truncated).toBe(
      true
    );
  });

  it('keeps rows short, with counts, a link and no addresses', () => {
    const out = shapeList([bottle, towel], counts, PEOPLE, parseLostFoundInput({}), NOW, false);
    const [b, t] = out.items;
    expect(b).toMatchObject({
      reference: bottle.reference,
      status: 'Claimed',
      photos: 2,
      guestsAsked: 3,
      owner: 'Jo Guest (they told us it is theirs)',
      loggedBy: 'Sam Lee',
      url: `/admin/lost-found/${bottle.id}`,
      found: '2026-11-28 18:30',
    });
    expect(b).not.toHaveProperty('description');
    expect(t).toMatchObject({ donateOn: '2026-12-28', daysUntilDonation: 28 });
    expect(JSON.stringify(out)).not.toMatch(EMAIL);
    expect(JSON.stringify(out)).not.toContain('12345');
  });
});

describe('itemDetail', () => {
  const it1 = item({
    status: 'picked_up',
    claimed_by_email: 'guest@gmail.com',
    claimed_by_name: 'Jo Guest',
    claimed_at: '2026-11-29T15:00:00Z',
    picked_up_at: '2026-11-30T15:00:00Z',
    picked_up_by: 'ana@pyresauna.com',
    picked_up_note: 'ID checked; she also emailed from jo@example.com',
  });
  const attachments: Pick<LostFoundAttachmentRow, 'kind'>[] = [
    { kind: 'photo' },
    { kind: 'photo' },
    { kind: 'video' },
  ];
  const notices: Pick<
    LostFoundNoticeRow,
    'session_id' | 'session_name' | 'session_starts_at' | 'sent_at' | 'response'
  >[] = [
    {
      session_id: 's1',
      session_name: 'Social Sauna 6pm',
      session_starts_at: '2026-11-28T23:00:00Z',
      sent_at: '2026-11-29T01:00:00Z',
      response: 'claimed',
    },
    {
      session_id: 's1',
      session_name: 'Social Sauna 6pm',
      session_starts_at: '2026-11-28T23:00:00Z',
      sent_at: '2026-11-29T01:00:00Z',
      response: 'not_mine',
    },
    {
      session_id: 's2',
      session_name: 'Silent 4pm',
      session_starts_at: '2026-11-28T21:00:00Z',
      sent_at: '2026-11-29T01:00:00Z',
      response: null,
    },
    {
      session_id: null,
      session_name: null,
      session_starts_at: null,
      sent_at: '2026-11-29T02:00:00Z',
      response: null,
    },
  ];
  const events: Pick<LostFoundEventRow, 'action' | 'actor' | 'note' | 'created_at'>[] = [
    {
      action: 'created',
      actor: 'sam@pyresauna.com',
      note: null,
      created_at: '2026-11-28T23:31:00Z',
    },
    { action: 'claim_received', actor: 'guest', note: null, created_at: '2026-11-29T15:00:00Z' },
    {
      action: 'picked_up',
      actor: 'gone@pyresauna.com',
      note: 'handed back',
      created_at: '2026-11-30T15:00:00Z',
    },
  ];

  it('summarises who was asked by session, never by guest', () => {
    const d = itemDetail(it1, attachments, notices, events, PEOPLE, NOW);
    expect(d.media).toEqual({ photos: 2, videos: 1, other: 0 });
    expect(d.asked).toMatchObject({
      guests: 4,
      knownOwner: 1,
      claimedIt: 1,
      saidNotMine: 1,
      noReply: 2,
    });
    expect(d.asked.sessions).toEqual([
      { session: 'Social Sauna 6pm', startsAt: '2026-11-28 18:00', asked: 2 },
      { session: 'Silent 4pm', startsAt: '2026-11-28 16:00', asked: 1 },
    ]);
    expect(d.sessionsPicked).toBe(2);
  });

  it('names staff, the claimant and the sweep, and leaks no address', () => {
    const d = itemDetail(it1, attachments, notices, events, PEOPLE, NOW);
    expect(d.claim).toEqual({ by: 'Jo Guest', at: '2026-11-29 10:00' });
    expect(d.pickup?.handedBackBy).toBe('Ana Ruiz');
    expect(d.pickup?.note).toContain('[email removed]');
    expect(d.trail.map((t) => t.by)).toEqual(['Sam Lee', 'a guest (claim link)', 'a staff member']);
    expect(d).not.toHaveProperty('donateOn');
    expect(JSON.stringify(d)).not.toMatch(EMAIL);
  });

  it('scrubs addresses from free text', () => {
    expect(scrub('call Jo.G@Example.org today')).toBe('call [email removed] today');
    expect(scrub('')).toBeNull();
  });
});

describe('read', () => {
  const kept = item({
    title: 'Black water bottle',
    status: 'unclaimed',
    donate_after: '2026-12-03T23:30:00Z',
  });
  const flagged = item({
    title: 'Blue scarf',
    status: 'due_for_donation',
    donate_after: '2026-11-25T00:00:00Z',
  });
  const later = item({ title: 'Hat', status: 'unclaimed', donate_after: '2026-12-20T00:00:00Z' });
  const gone = item({
    title: 'Black water bottle',
    status: 'picked_up',
    picked_up_at: '2026-11-30T15:00:00Z',
    found_at: '2026-11-20T15:00:00Z',
  });
  const tables = {
    lost_found_items: [kept, flagged, later, gone] as unknown as Row[],
    lost_found_attachments: [{ item_id: kept.id, kind: 'photo', storage_path: 'secret/path.jpg' }],
    lost_found_notices: [
      {
        item_id: kept.id,
        email: 'guest@gmail.com',
        session_id: null,
        session_name: null,
        session_starts_at: null,
        sent_at: '2026-11-29T00:00:00Z',
        response: null,
      },
    ],
    lost_found_events: [],
  };

  it('finds a thing across statuses, newest first', async () => {
    const { db } = fakeDb(tables);
    const out = (await LOST_FOUND_READ.read(db, READER, { query: 'black bottle' })) as {
      items: { id: string }[];
      canManage: boolean;
    };
    expect(out.items.map((i) => i.id)).toEqual([kept.id, gone.id]);
    expect(out.canManage).toBe(false);
  });

  it('lists the Furbish run: still unclaimed and due by the date', async () => {
    const { db } = fakeDb(tables);
    const out = (await LOST_FOUND_READ.read(db, READER, { donateBy: '2026-12-06' })) as {
      items: { id: string }[];
    };
    expect(out.items.map((i) => i.id).sort()).toEqual([kept.id, flagged.id].sort());
  });

  it('reads one item by case number without photo paths or guest addresses', async () => {
    const { db } = fakeDb(tables);
    const out = await LOST_FOUND_READ.read(db, READER, { id: kept.reference.toLowerCase() });
    expect(out).toHaveProperty('item.reference', kept.reference);
    expect(out).toHaveProperty('item.media.photos', 1);
    const text = JSON.stringify(out);
    expect(text).not.toContain('secret/path');
    expect(text).not.toMatch(EMAIL);
  });

  it('says so when the item is not there', async () => {
    const { db } = fakeDb(tables);
    const out = await LOST_FOUND_READ.read(db, READER, { id: 'LF-2026-9999' });
    expect(out).toMatchObject({ status: 404 });
  });
});
