// Service worker: keeps a copy of the app's own files (not your data) on
// the device, so the app's code can still load when the server can't be
// reached. It never caches /api/* (your data is always live). Note: the app
// itself still needs the server to finish starting up.
//
// Browsers only run service workers on HTTPS (or localhost), so on plain
// http://<tailscale-ip>:3000 this file is dormant; it starts working once
// Intray is served over HTTPS (Tailscale Serve).
//
// The rules, and why:
// - The page itself (navigations): NETWORK FIRST. Each update ships a new
//   index.html pointing at new hashed files, so serving a cached page first
//   would show the previous version after every update (or a blank page if
//   its files are gone). The cached copy is used only when the network
//   fails, i.e. offline.
// - Only the real app page is cached. The server marks its login page
//   `Cache-Control: no-store`, and anything marked no-store, redirected,
//   or not a 200 is never cached, so the login page can't take the app's
//   place after a session expires.
// - /assets/* (hashed by Vite, never change): CACHE FIRST. When a newer
//   page is cached, its assets are fetched and the old ones deleted.
// - Other files (icons, manifest): network first, cache as fallback.
//
// This file itself is fetched fresh by the browser on each visit, so a
// change here takes effect without any version bump in the app.

const CACHE = 'intray-v2';
const SHELL_KEY = '/';

function cacheable(response) {
  if (!response || response.status !== 200 || response.type !== 'basic' || response.redirected) return false;
  const cc = response.headers.get('Cache-Control') || '';
  return !/no-store/i.test(cc);
}

// Makes the cached /assets/* files match the cached page: fetches any it
// refers to that aren't cached yet (so it can open offline straight after
// an update) and deletes the ones it no longer refers to.
async function syncAssets(cache, pageResponse) {
  const html = await pageResponse.text();
  const wanted = new Set(html.match(/\/assets\/[^"'\s)]+/g) || []);
  const have = new Set();
  for (const req of await cache.keys()) {
    const path = new URL(req.url).pathname;
    if (!path.startsWith('/assets/')) continue;
    if (wanted.has(path)) have.add(path);
    else await cache.delete(req);
  }
  for (const path of wanted) {
    if (have.has(path)) continue;
    try {
      const res = await fetch(path);
      if (cacheable(res)) await cache.put(path, res);
    } catch {
      // Offline or the file is gone; it'll be fetched when the page asks.
    }
  }
}

async function savePage(response) {
  if (!cacheable(response)) return;
  const cache = await caches.open(CACHE);
  await cache.put(SHELL_KEY, response.clone());
  await syncAssets(cache, response);
}

self.addEventListener('install', (event) => {
  // Best effort: cache the app page now if we're logged in (if not, the
  // server answers with the no-store login page and nothing is cached).
  event.waitUntil(
    fetch(SHELL_KEY, { credentials: 'same-origin', cache: 'no-cache' })
      .then(savePage)
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  // Drop caches from older versions of this file (intray-shell-v1 could
  // hold a cached login page or an outdated app page).
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function pageRequest(request) {
  try {
    const response = await fetch(request);
    // Don't hold up the page while saving it.
    savePage(response.clone()).catch(() => {});
    return response;
  } catch (err) {
    const cached = await caches.match(SHELL_KEY);
    if (cached) return cached;
    throw err;
  }
}

async function assetRequest(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (cacheable(response)) cache.put(request, response.clone()).catch(() => {});
  return response;
}

async function otherRequest(request) {
  try {
    const response = await fetch(request);
    if (cacheable(response)) {
      const cache = await caches.open(CACHE);
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (err) {
    const cached = await caches.match(request);
    if (cached) return cached;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // live data: never cached
  if (url.pathname === '/sw.js') return;

  if (request.mode === 'navigate') {
    event.respondWith(pageRequest(request));
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith(assetRequest(request));
  } else {
    event.respondWith(otherRequest(request));
  }
});
