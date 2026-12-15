// Keeps a copy of the file explorer on the device, so it opens at once on later
// visits and works offline (IndexedDB itself is always local).
//
// Pages are served from the cache first. After each page load the worker checks
// the server for changed files in the background; when something changed it
// replaces the whole cached set and tells open pages, which offer a reload.
// No version number needs bumping when the files change.

const CACHE = 'idb-file-explorer';
const FILES = [
  './', 'index.html', 'filemanager.html', 'manifest.json', 'icon.png',
  'css/filemanager.css',
  'js/app.js', 'js/idb.js', 'js/bfs.js', 'js/raw.js', 'js/zip.js', 'js/zip-worker.js', 'js/features.js',
];
const urls = () => FILES.map((f) => new URL(f, self.registration.scope).href);
const MIN_CHECK_GAP = 60 * 1000;
let lastCheck = 0;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(urls().map((u) => new Request(u, { cache: 'no-cache' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  url.search = '';
  url.hash = '';
  if (!urls().includes(url.href)) return; // anything else goes to the network as usual
  event.respondWith((async () => {
    const cached = await caches.match(url.href);
    if (req.mode === 'navigate') event.waitUntil(checkForUpdate());
    return cached || fetch(req);
  })());
});

/** Fetches every file; if any differs from the cached copy, replaces them all. */
async function checkForUpdate() {
  if (Date.now() - lastCheck < MIN_CHECK_GAP) return;
  lastCheck = Date.now();
  try {
    const cache = await caches.open(CACHE);
    const fresh = await Promise.all(urls().map(async (u) => {
      const res = await fetch(u, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`${u}: ${res.status}`);
      return [u, res];
    }));
    let changed = false;
    const bodies = [];
    for (const [u, res] of fresh) {
      const body = await res.clone().arrayBuffer();
      const old = await cache.match(u);
      if (!old || !sameBytes(body, await old.arrayBuffer())) changed = true;
      bodies.push([u, res]);
    }
    if (!changed) return;
    await Promise.all(bodies.map(([u, res]) => cache.put(u, res)));
    for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage({ type: 'updated' });
  } catch {
    // offline or a file is missing: keep the cached copy
  }
}

function sameBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a), y = new Uint8Array(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}
