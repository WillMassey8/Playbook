/* PlaySave offline fallback (PLA-58).
 * Only job: when a page load fails because the phone is offline, show a small
 * "You're offline" page instead of the browser's error page.
 * - Network first for page loads; nothing is served from cache while online,
 *   so deploys and updates are never stale.
 * - Only /offline.html is cached. App files, API calls and feed clips
 *   (X / IG / FB video) are never cached or intercepted.
 */
var CACHE = 'playsave-offline-v1';
var OFFLINE_URL = '/offline.html';

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (c) { return c.add(new Request(OFFLINE_URL, { cache: 'reload' })); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k.indexOf('playsave-offline-') === 0 && k !== CACHE; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET' || req.mode !== 'navigate') return; // everything else goes straight to the network
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    fetch(req).catch(function () {
      return caches.open(CACHE).then(function (c) { return c.match(OFFLINE_URL); }).then(function (hit) {
        return hit || Response.error();
      });
    })
  );
});
