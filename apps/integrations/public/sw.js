// The dashboard's service worker: it only shows push notifications and
// opens them. It does not cache or intercept any request, so it cannot serve
// a stale page. Registered by the notification preferences panel
// (lib/client/push) with scope /admin/, when someone turns push on.
//
// Each push is a JSON payload from lib/notifications/push-shared (payloadFor):
// { title, body, url, tag, kind }. The tag makes a newer notice about the
// same thing replace the older one on the device.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Pyre';
  const url = typeof data.url === 'string' && data.url.startsWith('/admin') ? data.url : '/admin/notifications';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : '',
      tag: typeof data.tag === 'string' && data.tag ? data.tag : undefined,
      renotify: !!data.tag,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = (event.notification.data && event.notification.data.url) || '/admin/notifications';
  const target = new URL(path, self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // Reuse an open dashboard tab: take it to the page and bring it forward.
      for (const client of windows) {
        if (new URL(client.url).pathname.startsWith('/admin') && 'focus' in client) {
          try {
            const moved = 'navigate' in client ? await client.navigate(target) : client;
            return (moved || client).focus();
          } catch {
            return client.focus();
          }
        }
      }
      return self.clients.openWindow(target);
    })()
  );
});

// The push service rotated this browser's subscription: store the new one,
// with the same server key, so notifications keep arriving.
self.addEventListener('pushsubscriptionchange', (event) => {
  const old = event.oldSubscription;
  const key = old && old.options ? old.options.applicationServerKey : null;
  if (!key) return;
  event.waitUntil(
    (async () => {
      const subscription =
        event.newSubscription ||
        (await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        }));
      await fetch('/api/admin/push-subscriptions', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: subscription.toJSON() }),
      });
      if (old && old.endpoint !== subscription.endpoint) {
        await fetch('/api/admin/push-subscriptions', {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: old.endpoint }),
        });
      }
    })().catch(() => {})
  );
});
