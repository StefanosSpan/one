// Notifications of the staff screens (waiter screen and admin app) when the phone is locked or the app is closed
// (see server/push.js). The super admin app uses the same worker with the scope /super (see /super-sw.js).
const SCOPE_PATH = new URL(self.registration.scope).pathname;
const HOME = SCOPE_PATH.startsWith('/super') ? '/super' : '/staff/waiter';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { body: e.data?.text() || '' }; }
  e.waitUntil(self.registration.showNotification(m.title || 'Kalimenu', {
    body: m.body || '', tag: m.tag, renotify: !!m.tag, icon: '/brand/icon-192.png', badge: '/brand/badge-96.png',
    vibrate: [200, 100, 200], timestamp: m.at || Date.now(), data: { url: m.url || HOME },
  }));
});

// A tap opens the screen the notification is about (the waiter screen, the admin app at its reservations, or the
// super admin's requests), bringing forward a screen of this app that is already open.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || HOME, self.location.origin);
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
      .filter((c) => new URL(c.url).pathname.startsWith(SCOPE_PATH));
    const same = open.find((c) => new URL(c.url).pathname === url.pathname);
    if (same) {
      if (url.search && new URL(same.url).search !== url.search) await same.navigate?.(url.href).catch(() => {});
      return same.focus();
    }
    // Another staff screen of this phone (e.g. the admin app on the waiter screen) moves to the right one.
    const other = open[0];
    if (other?.navigate) {
      const moved = await other.navigate(url.href).catch(() => null);
      if (moved) return moved.focus();
    }
    return self.clients.openWindow(url.href);
  })());
});
