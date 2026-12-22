// Push notifications: the second switch per kind (push) on the preferences
// API and panel, the device endpoints, and Pyre Agent's push op. The e2e run
// has no VAPID keys, so push itself is off: these pin down what people and
// the agent are told then, and that the inbox half still works. Sending to a
// real push service is covered by the unit tests (lib/notifications/push).

import { DESKTOP_ONLY_TAG, uniqueTag } from '@pyre/e2e-utils';
import { pyreOp } from './pyre-agent-helpers';
import { ADMIN, STAFF } from './roles';
import { expect, open, test } from './test';

test.describe('push preferences', () => {
  // One person's switches are shared by every browser project: change them
  // in one run only, and only for the kind this spec owns.
  test('push can be switched off per kind, required kinds included', {
    tag: DESKTOP_ONLY_TAG,
  }, async ({ as }) => {
    const staff = await as(STAFF);
    try {
      const ok = await staff.put('/api/admin/notification-prefs', {
        data: { pushMuted: ['mention', 'sop_updated'] },
      });
      expect(ok.status(), await ok.text()).toBe(200);
      expect(await ok.json()).toMatchObject({ pushMuted: ['mention', 'sop_updated'] });

      const prefs = (await (await staff.get('/api/admin/notification-prefs')).json()) as {
        muted: string[];
        pushMuted: string[];
        push: { configured: boolean; publicKey: string | null; devices: unknown[] };
      };
      expect(prefs.pushMuted).toEqual(['mention', 'sop_updated']);
      expect(prefs.push).toEqual({ configured: false, publicKey: null, devices: [] });

      // Saving one list leaves the other alone.
      const inbox = await staff.put('/api/admin/notification-prefs', {
        data: { muted: ['agent_alert'] },
      });
      expect(await inbox.json()).toMatchObject({
        muted: ['agent_alert'],
        pushMuted: ['mention', 'sop_updated'],
      });

      const bad = await staff.put('/api/admin/notification-prefs', {
        data: { pushMuted: ['not_a_kind'] },
      });
      expect(bad.status()).toBe(400);
    } finally {
      await staff.put('/api/admin/notification-prefs', { data: { muted: [], pushMuted: [] } });
    }
  });

  test('devices cannot be added while push is not set up', async ({ as }) => {
    const staff = await as(STAFF);
    const response = await staff.put('/api/admin/push-subscriptions', {
      data: {
        subscription: {
          endpoint: 'https://push.example/abc',
          keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA', auth: 'tBHItJI5svbpez7KI4CCXg' },
        },
      },
    });
    expect(response.status()).toBe(503);
  });

  test.describe('the panel', () => {
    test.use({ storageState: STAFF.storageState as string });

    test('says push is not set up and offers only the inbox switches', async ({ page }) => {
      await open(page, '/admin/notifications#notification-prefs');
      await expect(page.getByRole('heading', { name: 'What reaches you' })).toBeVisible();
      await expect(
        page.getByText("Push notifications aren't set up on this site yet.")
      ).toBeVisible();
      await expect(page.getByRole('switch', { name: 'SOP updates in your inbox' })).toBeVisible();
      await expect(page.getByRole('switch', { name: /as push notifications$/ })).toHaveCount(0);
    });
  });
});

// The admin's alert switch is shared by every browser project, and one test
// turns it off: run these once, one after the other.
test.describe('Pyre Agent push', { tag: DESKTOP_ONLY_TAG }, () => {
  test.describe.configure({ mode: 'serial' });

  test('an alert lands in the inbox, says nothing was pushed, and is not sent twice', async ({
    request,
    db,
  }, testInfo) => {
    const sessionId = uniqueTag(testInfo, 'push-session');
    const title = uniqueTag(testInfo, 'Three items are low');
    try {
      const first = await pyreOp(
        request,
        ADMIN.email,
        'push',
        { title, body: 'Towels, oil and cups.', url: '/admin/inventory' },
        sessionId
      );
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(first.body).toMatchObject({
        sent: true,
        inbox: true,
        push: false,
        url: '/admin/inventory',
      });
      expect(String(first.body.note)).toContain('not set up');

      const { data: rows } = await db
        .from('staff_notifications')
        .select('kind, title, body, href, recipient_email')
        .eq('source_type', 'pyre_agent')
        .eq('source_id', sessionId);
      expect(rows).toEqual([
        {
          kind: 'agent_alert',
          title,
          body: 'Towels, oil and cups.',
          href: '/admin/inventory',
          recipient_email: ADMIN.email.toLowerCase(),
        },
      ]);

      const replay = await pyreOp(
        request,
        ADMIN.email,
        'push',
        { title, body: 'Towels, oil and cups.', url: '/admin/inventory' },
        sessionId
      );
      expect(replay.body).toMatchObject({ alreadySent: true });

      const outside = await pyreOp(
        request,
        ADMIN.email,
        'push',
        { title: 'Elsewhere', url: 'https://example.com' },
        sessionId
      );
      expect(outside.status).toBe(400);
    } finally {
      await db.from('staff_notifications').delete().eq('source_id', sessionId);
    }
  });

  test('switching alerts off means nothing is sent, and the agent is told', async ({
    request,
    as,
    db,
  }, testInfo) => {
    const sessionId = uniqueTag(testInfo, 'push-off-session');
    const admin = await as(ADMIN);
    try {
      await admin.put('/api/admin/notification-prefs', { data: { muted: ['agent_alert'] } });
      const result = await pyreOp(request, ADMIN.email, 'push', { title: 'Done' }, sessionId);
      expect(result.body).toMatchObject({ sent: false, inbox: false, push: false });
      const { count } = await db
        .from('staff_notifications')
        .select('id', { count: 'exact', head: true })
        .eq('source_id', sessionId);
      expect(count).toBe(0);
    } finally {
      await admin.put('/api/admin/notification-prefs', { data: { muted: [] } });
      await db.from('staff_notifications').delete().eq('source_id', sessionId);
    }
  });
});
