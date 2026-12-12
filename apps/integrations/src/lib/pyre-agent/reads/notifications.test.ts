// Pyre Agent's inbox read: the asker's own live notifications, as
// /admin/notifications shows them — unread first, nobody else's, no admin
// override — narrowed by state, kind, date and words, with whoever caused
// each named by display name, never by email.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const STAFF = [
  { email: 'sam@pyresauna.com', display_name: 'Sam Lee', is_admin: false, is_shift_lead: false },
  { email: 'ana@pyresauna.com', display_name: 'Ana Ruiz', is_admin: true, is_shift_lead: false },
];

vi.mock('@/lib/auth/access', () => ({ listStaff: async () => STAFF }));
vi.mock('@/lib/schedule/duties', () => ({
  loadDutyCatalog: async () => [],
  loadDutyTrainingRows: async () => [],
}));

const {
  DEFAULT_NOTIFICATIONS,
  MAX_NOTIFICATIONS,
  myNotificationsRead,
  parseKind,
  parseNotificationsInput,
  readMyNotifications,
} = await import('./notifications');

type Row = Record<string, unknown>;

/** The handful of PostgREST calls the read makes, in memory (`or` is left to the read's own live check). */
function fakeDb(rows: Row[]) {
  const calls: { op: string; args: unknown[] }[] = [];
  const from = (table: string) => {
    let out = table === 'staff_notifications' ? [...rows] : [];
    const builder = {
      select: () => builder,
      eq: (col: string, v: unknown) => {
        calls.push({ op: 'eq', args: [col, v] });
        out = out.filter((r) => r[col] === v);
        return builder;
      },
      is: (col: string, v: null) => {
        out = out.filter((r) => (r[col] ?? null) === v);
        return builder;
      },
      or: () => builder,
      order: () => {
        out.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
        return builder;
      },
      limit: (n: number) => {
        out = out.slice(0, n);
        return builder;
      },
      // biome-ignore lint/suspicious/noThenProperty: a thenable query, like PostgREST's
      then: (resolve: (v: unknown) => unknown) => resolve({ data: out, error: null }),
    };
    return builder;
  };
  // biome-ignore lint/suspicious/noExplicitAny: the fake stands in for SupabaseClient
  return { db: { from } as any, calls };
}

const NOW = new Date('2026-12-01T17:00:00.000Z');

function note(id: string, extra: Row): Row {
  return {
    id,
    recipient_email: 'sam@pyresauna.com',
    kind: 'admin_message',
    title: `Note ${id}`,
    body: '',
    href: '/admin/messages',
    source_type: 'x',
    source_id: id,
    actor_email: null,
    read_at: null,
    dismissed_at: null,
    expires_at: null,
    created_at: '2026-11-30T15:00:00.000Z',
    ...extra,
  };
}

const ROWS: Row[] = [
  note('n1', {
    kind: 'mention',
    title: 'Ana mentioned you on a shift note',
    body: 'Can you   check the sauna B heater?',
    actor_email: 'ANA@pyresauna.com',
    href: '/admin/shift-notes?date=2026-11-30',
    created_at: '2026-11-30T22:00:00.000Z',
  }),
  note('n2', {
    kind: 'schedule_change',
    title: 'Your Saturday shift moved',
    read_at: '2026-11-30T23:00:00.000Z',
    actor_email: 'gone@pyresauna.com',
    created_at: '2026-12-01T12:00:00.000Z',
  }),
  note('n3', {
    kind: 'sop_updated',
    title: 'Closing Checklist was edited',
    created_at: '2026-11-20T15:00:00.000Z',
  }),
  note('n4', { title: 'Dismissed', dismissed_at: '2026-11-30T16:00:00.000Z' }),
  note('n5', { title: 'Expired', expires_at: '2026-11-30T00:00:00.000Z' }),
  note('n6', {
    recipient_email: 'ana@pyresauna.com',
    title: 'Not yours',
    kind: 'agent_suggestion',
  }),
  note('n7', {
    title: 'Odd link',
    href: 'https://evil.example/phish',
    created_at: '2026-11-25T15:00:00.000Z',
  }),
];

const SAM = {
  email: 'Sam@PyreSauna.com',
  access: { isAdmin: false, pages: [], source: 'db' as const },
};
const ANA = {
  email: 'ana@pyresauna.com',
  access: { isAdmin: true, pages: [], source: 'db' as const },
};

// biome-ignore lint/suspicious/noExplicitAny: test reads the loose result shape
type Loose = any;

async function read(
  reader: typeof SAM,
  input: Record<string, unknown> = {},
  rows = ROWS
): Promise<Loose> {
  return readMyNotifications(fakeDb(rows).db, reader, input, NOW);
}

const ids = (r: { notifications: { id: string }[] }) => r.notifications.map((n) => n.id);

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

describe('myNotificationsRead grant', () => {
  it('every dashboard user has an inbox', () => {
    expect(myNotificationsRead.canRead({ isAdmin: false, pages: [], source: 'db' })).toBe(true);
    expect(
      myNotificationsRead.canRead({ isAdmin: true, pages: ['/admin/sops'], source: 'env' })
    ).toBe(true);
  });
});

describe('parseNotificationsInput', () => {
  it('defaults to every live row, any kind, the default limit', () => {
    expect(parseNotificationsInput({})).toEqual({
      state: 'all',
      kinds: [],
      from: null,
      to: null,
      query: '',
      limit: DEFAULT_NOTIFICATIONS,
    });
  });
  it('cleans junk and caps', () => {
    const q = parseNotificationsInput({
      state: 'whatever',
      kind: ['mentions', 'Schedule', 'bogus', 'sop_updated', 7],
      from: '2026-12-01',
      to: '2026-11-01',
      limit: 5000,
      query: `  ${'x'.repeat(200)} `,
    });
    expect(q).toMatchObject({
      state: 'all',
      kinds: ['mention', 'schedule_change', 'sop_updated'],
      from: '2026-11-01',
      to: '2026-12-01',
      limit: MAX_NOTIFICATIONS,
    });
    expect(q.query).toHaveLength(80);
    expect(parseNotificationsInput({ unread: true }).state).toBe('unread');
    expect(parseNotificationsInput({ limit: 0 }).limit).toBe(1);
    expect(parseNotificationsInput({ from: 'last week' }).from).toBeNull();
  });
  it('reads a kind by key, chip label or plain word', () => {
    expect(parseKind('mention')).toBe('mention');
    expect(parseKind('Low stock')).toBe('inventory_low');
    expect(parseKind('shift-notes')).toBe('shift_note_reply');
    expect(parseKind('Pyre Agent')).toBe('agent_routine');
    expect(parseKind('Lost & found')).toBe('lost_found_claim');
    expect(parseKind('claims')).toBe('lost_found_claim');
    expect(parseKind('lost-found')).toBe('lost_found_claim');
    expect(parseKind('nope')).toBeNull();
  });
});

describe('readMyNotifications scope', () => {
  it('reads only the asker’s own live rows, unread first', async () => {
    const fake = fakeDb(ROWS);
    // biome-ignore lint/suspicious/noExplicitAny: loose result
    const result: any = await readMyNotifications(fake.db, SAM, {}, NOW);
    expect(fake.calls).toContainEqual({ op: 'eq', args: ['recipient_email', 'sam@pyresauna.com'] });
    expect(ids(result)).toEqual(['n1', 'n7', 'n3', 'n2']);
    expect(result).toMatchObject({
      unreadCount: 3,
      totalLive: 4,
      count: 4,
      matched: 4,
      truncated: false,
      url: '/admin/notifications',
    });
    expect(result.byKind).toEqual([
      { kind: 'admin_message', label: 'Admin messages', total: 1, unread: 1 },
      { kind: 'mention', label: 'Mentions', total: 1, unread: 1 },
      { kind: 'sop_updated', label: 'SOP updates', total: 1, unread: 1 },
      { kind: 'schedule_change', label: 'Schedule changes', total: 1, unread: 0 },
    ]);
  });
  it('an admin gets no override: only their own inbox', async () => {
    expect(ids(await read(ANA))).toEqual(['n6']);
  });
  it('shapes a row compactly with Eastern date and time', async () => {
    const result = await read(SAM);
    expect(result.notifications[0]).toEqual({
      id: 'n1',
      kind: 'mention',
      label: 'Mention',
      title: 'Ana mentioned you on a shift note',
      detail: 'Can you check the sauna B heater?',
      unread: true,
      from: 'Ana Ruiz',
      date: '2026-11-30',
      weekday: 'Mon',
      time: '5:00 PM',
      url: '/admin/shift-notes?date=2026-11-30',
    });
  });
});

describe('readMyNotifications filters', () => {
  it('state', async () => {
    const unread = await read(SAM, { state: 'unread' });
    expect(ids(unread)).toEqual(['n1', 'n7', 'n3']);
    expect(unread.url).toBe('/admin/notifications?unread=1');
    expect(ids(await read(SAM, { state: 'read' }))).toEqual(['n2']);
  });
  it('kind', async () => {
    const mentions = await read(SAM, { kind: 'mentions' });
    expect(ids(mentions)).toEqual(['n1']);
    expect(mentions.url).toBe('/admin/notifications?type=mention');
    expect(ids(await read(SAM, { kind: ['sop', 'schedule'] }))).toEqual(['n3', 'n2']);
    // An unknown kind falls back to every kind.
    expect(ids(await read(SAM, { kind: 'zzz' }))).toHaveLength(4);
  });
  it('Eastern date window', async () => {
    expect(ids(await read(SAM, { from: '2026-11-30' }))).toEqual(['n1', 'n2']);
    expect(ids(await read(SAM, { to: '2026-11-25' }))).toEqual(['n7', 'n3']);
    expect(ids(await read(SAM, { from: '2026-11-30', to: '2026-11-30' }))).toEqual(['n1']);
  });
  it('words in the title or detail', async () => {
    expect(ids(await read(SAM, { query: 'heater' }))).toEqual(['n1']);
    expect(ids(await read(SAM, { query: 'closing edited' }))).toEqual(['n3']);
  });
  it('limit and truncation', async () => {
    const result = await read(SAM, { limit: 1 });
    expect(result).toMatchObject({ count: 1, matched: 4, truncated: true, unreadCount: 3 });
    expect(ids(result)).toEqual(['n1']);
  });
});

describe('privacy', () => {
  it('never returns an email, even for an actor off the roster', async () => {
    const result = await read(SAM, { state: 'read' });
    expect(result.notifications[0].from).toBe('someone not on the roster');
    for (const input of [{}, { state: 'read' }, { kind: 'mention' }]) {
      expect(JSON.stringify(await read(SAM, input))).not.toContain('@');
    }
  });
  it('drops a link that is not a dashboard path', async () => {
    const result = await read(SAM);
    expect(result.notifications.find((n: { id: string }) => n.id === 'n7').url).toBeNull();
  });
  it('refuses a session with no email', async () => {
    expect(await read({ ...SAM, email: '' })).toMatchObject({ status: 400 });
  });
});
