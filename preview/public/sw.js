/* PlaySave Service Worker (PLA-58 + PLA-63).
 *
 * 1. Serves on-device cached feed videos at /__pb_vcache/<key>.mp4 directly from
 *    IndexedDB ("playsave-video-cache-v1") with full HTTP 200 & 206 byte-range
 *    support so <video> plays instantly on weak LTE and 100% offline.
 * 2. Caches the app shell (network-first for HTML so deploys are never stale;
 *    cache-first for content-hashed /assets/*) so opening PlaySave offline loads
 *    the app and plays cached clips instead of a dead offline screen.
 * 3. Never intercepts /api/* or cross-origin requests.
 */
var SHELL_CACHE = 'playsave-shell-v2';
var OFFLINE_URL = '/offline.html';
var VCACHE_PREFIX = '/__pb_vcache/';
var IDB_NAME = 'playsave-video-cache-v1';
var IDB_BLOBS = 'blobs';

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then(function (c) {
        return Promise.all([
          c.add(new Request(OFFLINE_URL, { cache: 'reload' })).catch(function () {}),
          c.add(new Request('/', { cache: 'reload' })).catch(function () {})
        ]);
      })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys
          .filter(function (k) {
            return (k.indexOf('playsave-offline-') === 0 || k.indexOf('playsave-shell-') === 0) && k !== SHELL_CACHE;
          })
          .map(function (k) { return caches.delete(k); })
      );
    }).then(function () { return self.clients.claim(); })
  );
});

function openVideoDb() {
  return new Promise(function (resolve) {
    try {
      var req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
        if (!db.objectStoreNames.contains(IDB_BLOBS)) db.createObjectStore(IDB_BLOBS, { keyPath: 'key' });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { resolve(null); };
    } catch (e) {
      resolve(null);
    }
  });
}

function readCachedBlob(key) {
  return openVideoDb().then(function (db) {
    if (!db) return null;
    return new Promise(function (resolve) {
      try {
        var tx = db.transaction(IDB_BLOBS, 'readonly');
        var req = tx.objectStore(IDB_BLOBS).get(key);
        req.onsuccess = function () {
          var rec = req.result;
          resolve(rec && rec.blob ? rec.blob : null);
        };
        req.onerror = function () { resolve(null); };
      } catch (e) {
        resolve(null);
      }
    });
  });
}

function serveCachedVideo(request, key) {
  return readCachedBlob(key).then(function (blob) {
    if (!blob) {
      return new Response('Not cached', { status: 404, headers: { 'Content-Type': 'text/plain' } });
    }
    var total = blob.size;
    var contentType = blob.type || 'video/mp4';
    var rangeHeader = request.headers.get('range');

    if (request.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(total),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, max-age=3600'
        }
      });
    }

    if (rangeHeader) {
      var m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (m) {
        var start = m[1] ? parseInt(m[1], 10) : 0;
        var end = m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1;
        if (!m[1] && m[2]) {
          // Suffix range: bytes=-N
          var suffix = parseInt(m[2], 10);
          start = Math.max(0, total - suffix);
          end = total - 1;
        }
        if (isNaN(start) || isNaN(end) || start > end || start >= total) {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': 'bytes */' + total }
          });
        }
        var chunk = blob.slice(start, end + 1, contentType);
        return new Response(chunk, {
          status: 206,
          statusText: 'Partial Content',
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(end - start + 1),
            'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'private, max-age=3600'
          }
        });
      }
    }

    return new Response(blob, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(total),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=3600'
      }
    });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET' && req.method !== 'HEAD') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 1. On-device cached MP4 clips
  if (url.pathname.indexOf(VCACHE_PREFIX) === 0) {
    var key = decodeURIComponent(url.pathname.slice(VCACHE_PREFIX.length).replace(/\.mp4$/i, ''));
    event.respondWith(serveCachedVideo(req, key));
    return;
  }

  // Never intercept API endpoints
  if (url.pathname.indexOf('/api/') === 0 || url.pathname === '/tw-video') return;

  // 2. Navigation: network-first (always fresh deploy when online), fall back to cached shell offline
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then(function (res) {
          if (res && res.ok) {
            var copy = res.clone();
            caches.open(SHELL_CACHE).then(function (c) { c.put('/', copy).catch(function () {}); });
          }
          return res;
        })
        .catch(function () {
          return caches.open(SHELL_CACHE).then(function (c) {
            return c.match('/').then(function (hit) {
              return hit || c.match(OFFLINE_URL).then(function (off) { return off || Response.error(); });
            });
          });
        })
    );
    return;
  }

  // 3. Immutable hashed Vite assets: cache-first
  if (url.pathname.indexOf('/assets/') === 0) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(function (c) {
        return c.match(req).then(function (hit) {
          if (hit) return hit;
          return fetch(req).then(function (res) {
            if (res && res.ok) c.put(req, res.clone()).catch(function () {});
            return res;
          });
        });
      })
    );
    return;
  }

  // 4. Same-origin static files (fonts, icons, bundled sample clips): network-first with cache fallback
  if (/\.(woff2|png|svg|jpg|jpeg|webp|css|js|mp4)$/i.test(url.pathname)) {
    event.respondWith(
      fetch(req)
        .then(function (res) {
          if (res && res.ok && res.status === 200) {
            var copy = res.clone();
            caches.open(SHELL_CACHE).then(function (c) { c.put(req, copy).catch(function () {}); });
          }
          return res;
        })
        .catch(function () {
          return caches.open(SHELL_CACHE).then(function (c) {
            return c.match(req).then(function (hit) { return hit || Response.error(); });
          });
        })
    );
  }
});
