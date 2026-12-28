/* دوايا صيدليات — offline shell worker (v5).
 *
 * Owner rule: online = latest live version + live data; offline = the
 * last version opened online, same login, live things wait for the net.
 *
 * Shell only: this worker caches the app shell ('/') and its hashed
 * /assets/* chunks + brand/manifest. It NEVER caches API, Firestore,
 * Auth, chat, Rx, orders or any other private response — those are
 * cross-origin or non-GET and are left completely alone. The read-only
 * offline data summary lives encrypted in IndexedDB (offlineSnapshot.ts),
 * not here.
 *
 * v5 adds standard Web Push (iPhone Home Screen app / browsers): the
 * server sends a generic { title, body, path, tag } payload only — no
 * patient name, items, chat or prescription content — and a tap opens
 * a same-origin path inside this app.
 */

const CACHE_PREFIX = 'dawaya-pharmacy-shell-';
const SHELL_CACHE = CACHE_PREFIX + 'v5';
const NAV_TIMEOUT_MS = 2500;

function isCacheableShell(res) {
  return Boolean(res && res.status === 200 && res.type === 'basic' && !res.redirected);
}

/* The origin sends no-store on '/' so browsers always revalidate online;
 * Cache Storage is our deliberate last-opened copy, so store a rebuilt
 * response without the no-store header. */
async function storable(res) {
  const headers = new Headers(res.headers);
  headers.delete('cache-control');
  headers.delete('content-length');
  headers.delete('content-encoding');
  return new Response(await res.clone().text(), { status: 200, headers });
}

async function fetchWithTimeout(request, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/* Precache the shell and exactly the hashed assets it references, so the
 * first online open already leaves a complete last-opened version. */
async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  const res = await fetch(new Request('./', { cache: 'no-store' }));
  if (!isCacheableShell(res)) return;
  const html = await res.clone().text();
  await cache.put('./', await storable(res));
  const urls = new Set([
    './manifest.webmanifest',
    './theme-init.js',
    './brand/dawaya-icon.svg',
    './brand/dawaya-icon-192.png',
    './brand/dawaya-icon-512.png',
    './brand/dawaya-icon-maskable-512.png',
  ]);
  const assetRe = /(?:src|href)="(\.?\/?assets\/[^"]+\.(?:js|css))"/g;
  let match;
  while ((match = assetRe.exec(html)) !== null) {
    urls.add('./' + match[1].replace(/^\.?\//, ''));
  }
  await Promise.all([...urls].map(async (u) => {
    try {
      if (await cache.match(u, { ignoreSearch: true })) return;
      const assetRes = await fetch(new Request(u, { cache: 'force-cache' }));
      if (assetRes && assetRes.status === 200 && assetRes.type === 'basic') {
        await cache.put(u, assetRes.clone());
      }
    } catch { /* one asset must not block the shell */ }
  }));
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheShell().catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== SHELL_CACHE)
          .map((k) => caches.delete(k)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data && event.data.type === 'PRECACHE_SHELL_ASSETS') {
    event.waitUntil(precacheShell().catch(() => {}));
  }
  if (event.data && event.data.type === 'CACHE_RUNTIME_ASSETS' && Array.isArray(event.data.urls)) {
    const urls = event.data.urls.filter((u) => {
      try {
        const url = new URL(u, self.location.origin);
        return url.origin === self.location.origin
          && url.pathname.includes('/assets/')
          && /\.(js|css)$/i.test(url.pathname);
      } catch { return false; }
    });
    event.waitUntil((async () => {
      const cache = await caches.open(SHELL_CACHE);
      await Promise.all(urls.map(async (u) => {
        try {
          if (await cache.match(u, { ignoreSearch: true })) return;
          const res = await fetch(new Request(u, { cache: 'force-cache' }));
          if (res && res.status === 200 && res.type === 'basic') await cache.put(u, res.clone());
        } catch { /* offline: keep what we have */ }
      }));
    })());
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Cross-origin (Firestore, Auth, dawaya.online APIs, fonts) and any
  // same-origin API path: never intercepted, never cached.
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname.endsWith('/sw.js')) return;

  // Navigation: network-first so online always opens the latest version;
  // on timeout/offline, the last saved shell (same origin, same login).
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      try {
        const fresh = await fetchWithTimeout(
          new Request(req.url, { cache: 'no-store', credentials: 'same-origin' }),
          NAV_TIMEOUT_MS,
        );
        if (isCacheableShell(fresh)) {
          event.waitUntil((async () => {
            try {
              await cache.put('./', await storable(fresh.clone()));
              await precacheShell();
            } catch { /* saved shell stays as-is */ }
          })());
          return fresh;
        }
        if (fresh) return fresh;
      } catch { /* offline/slow: fall through to the saved shell */ }
      const saved = await cache.match('./');
      return saved || Response.error();
    })());
    return;
  }

  // Hashed build assets: immutable, cache-first.
  if (url.pathname.includes('/assets/') && /\.(js|css)$/i.test(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(req);
      if (res && res.status === 200 && res.type === 'basic') {
        event.waitUntil(cache.put(req, res.clone()).catch(() => {}));
      }
      return res;
    })());
    return;
  }

  // Brand/manifest/theme-init: stale-while-revalidate.
  if (url.pathname.startsWith('/brand/') || url.pathname.endsWith('manifest.webmanifest') || url.pathname.endsWith('/theme-init.js')) {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const hit = await cache.match(req, { ignoreSearch: true });
      const refresh = fetch(req).then(async (res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          await cache.put(req, res.clone()).catch(() => {});
        }
        return res;
      }).catch(() => null);
      if (hit) {
        event.waitUntil(refresh);
        return hit;
      }
      return (await refresh) || Response.error();
    })());
  }
});

/* ---- Web Push: generic server copy, same-origin tap target only ---- */

function cleanPushText(value, fallback, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  return (text || fallback).slice(0, max);
}

/* Only a same-origin absolute path may ride a notification: no scheme,
 * no protocol-relative //host, no backslash tricks. Anything else
 * falls back to the app root. */
function safePushPath(value) {
  if (typeof value !== 'string') return '/';
  const path = value.trim();
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return '/';
  try {
    const url = new URL(path, self.location.origin);
    if (url.origin !== self.location.origin) return '/';
    return url.pathname + url.search + url.hash;
  } catch { return '/'; }
}

self.addEventListener('push', (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = {}; }
  if (!payload || typeof payload !== 'object') payload = {};
  const title = cleanPushText(payload.title, 'دوايا صيدليات', 80);
  const body = cleanPushText(payload.body, 'فيه تحديث جديد لصيدليتك. افتح التطبيق للتفاصيل.', 160);
  const tag = cleanPushText(payload.tag, 'dawaya-pharmacy', 64);
  const path = safePushPath(payload.path);
  // userVisibleOnly subscriptions must show a notification for every
  // push, even a malformed one — hence the generic fallbacks above.
  event.waitUntil(self.registration.showNotification(title, {
    body,
    tag,
    icon: './brand/dawaya-icon-192.png',
    badge: './brand/dawaya-icon-192.png',
    lang: 'ar',
    dir: 'rtl',
    data: { path },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = safePushPath(event.notification.data && event.notification.data.path);
  event.waitUntil((async () => {
    const target = new URL(path, self.location.origin).href;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      try {
        if (new URL(client.url).origin !== self.location.origin) continue;
      } catch { continue; }
      if (client.url !== target && 'navigate' in client) {
        await client.navigate(target).catch(() => {});
      }
      return client.focus();
    }
    return self.clients.openWindow(target);
  })());
});

/* Endpoint rotated by the push service: resubscribe with the same
 * options so alerts keep flowing; the app re-registers the new
 * endpoint with the server on next open (refreshPharmacyWebPush). */
self.addEventListener('pushsubscriptionchange', (event) => {
  const options = event.oldSubscription && event.oldSubscription.options;
  if (!options) return;
  event.waitUntil(self.registration.pushManager.subscribe(options).catch(() => {}));
});
