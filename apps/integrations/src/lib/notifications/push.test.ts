import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sent: { endpoint: string; payload: string }[] = [];
const gone = new Set<string>();

vi.mock('web-push', () => ({
  default: {
    sendNotification: async (sub: { endpoint: string }, payload: string) => {
      if (gone.has(sub.endpoint)) {
        throw Object.assign(new Error('Gone'), { statusCode: 410 });
      }
      sent.push({ endpoint: sub.endpoint, payload });
      return { statusCode: 201 };
    },
  },
}));

const { pushNotifications, pushTest } = await import('./push');
const { payloadFor } = await import('./push-shared');

/** Rows per table; every query chain resolves to the table's rows. */
function fakeDb(tables: Record<string, unknown[]>) {
  const calls: { table: string; op: string; args: unknown }[] = [];
  const chain = (table: string, op: string) => {
    const query = Promise.resolve({ data: tables[table] ?? [], error: null }) as Promise<unknown> &
      Record<string, unknown>;
    for (const m of ['in', 'eq', 'order', 'limit', 'range']) {
      query[m] = (...args: unknown[]) => {
        calls.push({ table, op: `${op}.${m}`, args });
        return query;
      };
    }
    return query;
  };
  const db = {
    from: (table: string) => ({
      select: () => chain(table, 'select'),
      update: (values: unknown) => {
        calls.push({ table, op: 'update', args: values });
        return chain(table, 'update');
      },
      delete: () => {
        calls.push({ table, op: 'delete', args: null });
        return chain(table, 'delete');
      },
    }),
  };
  return { db: db as unknown as Parameters<typeof pushNotifications>[0], calls };
}

const device = (id: string, user_email: string, endpoint: string) => ({
  id,
  user_email,
  endpoint,
  p256dh: 'key',
  auth: 'auth',
  failure_count: 0,
});

const row = (recipient_email: string) => ({
  recipient_email,
  kind: 'sop_updated' as const,
  title: 'SOP changed',
  body: 'Closing checklist',
  href: '/admin/sops/1',
  source_type: 'sop',
  source_id: '1',
});

describe('pushNotifications', () => {
  beforeEach(() => {
    sent.length = 0;
    gone.clear();
    vi.stubEnv('VAPID_PUBLIC_KEY', 'pub');
    vi.stubEnv('VAPID_PRIVATE_KEY', 'priv');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('does nothing without keys', async () => {
    vi.stubEnv('VAPID_PUBLIC_KEY', '');
    const { db, calls } = fakeDb({});
    const out = await pushNotifications(
      db,
      'sop_updated',
      new Map([['a@x.y', payloadFor(row('a@x.y'))]])
    );
    expect(out.configured).toBe(false);
    expect(calls).toEqual([]);
  });

  it('pushes to every device of those who want the kind, and drops gone devices', async () => {
    gone.add('https://push/a2');
    const { db, calls } = fakeDb({
      staff_notification_prefs: [
        { user_email: 'b@x.y', muted_kinds: [], push_muted_kinds: ['sop_updated'] },
      ],
      staff_push_subscriptions: [
        device('d1', 'a@x.y', 'https://push/a1'),
        device('d2', 'a@x.y', 'https://push/a2'),
      ],
    });
    const out = await pushNotifications(
      db,
      'sop_updated',
      new Map([
        ['a@x.y', payloadFor(row('a@x.y'))],
        ['b@x.y', payloadFor(row('b@x.y'))],
      ])
    );
    expect(sent.map((s) => s.endpoint)).toEqual(['https://push/a1']);
    expect(JSON.parse(sent[0].payload)).toMatchObject({
      title: 'SOP changed',
      url: '/admin/sops/1',
    });
    expect(out.people.get('a@x.y')).toEqual({ devices: 2, delivered: 1, wanted: true });
    expect(out.people.get('b@x.y')).toEqual({ devices: 0, delivered: 0, wanted: false });
    const deleted = calls.find(
      (c) => c.table === 'staff_push_subscriptions' && c.op === 'delete.in'
    );
    expect(deleted?.args).toEqual(['id', ['d2']]);
  });

  it('never throws when storage fails', async () => {
    const db = {
      from: () => {
        throw new Error('down');
      },
    } as unknown as Parameters<typeof pushNotifications>[0];
    const out = await pushNotifications(
      db,
      'mention',
      new Map([['a@x.y', payloadFor(row('a@x.y'))]])
    );
    expect(out.configured).toBe(true);
  });

  it('sends a test to every device whatever the switches say', async () => {
    const { db } = fakeDb({
      staff_push_subscriptions: [device('d1', 'a@x.y', 'https://push/a1')],
    });
    expect(await pushTest(db, 'A@x.y')).toEqual({ configured: true, devices: 1, delivered: 1 });
  });
});
