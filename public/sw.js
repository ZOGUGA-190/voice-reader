// Offline support. App files: cached as they are used. Voice model files are cached by
// transformers.js itself, so we only add what it does not cache: the ONNX runtime (from jsDelivr)
// and the small per-voice files.
const VERSION = 'v1';
const APP = `app-${VERSION}`;
const RUNTIME = `runtime-${VERSION}`;
const SHELL = ['./', './index.html', './manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(APP).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => ![APP, RUNTIME].includes(k) && !k.startsWith('transformers')).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const cacheFirst = async (req, cacheName) => {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
};

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') {
      // Fresh app when online, cached app when offline.
      e.respondWith(
        fetch(req)
          .then((res) => {
            caches.open(APP).then((c) => c.put('./index.html', res.clone()));
            return res;
          })
          .catch(() => caches.match('./index.html')),
      );
      return;
    }
    // Built assets have content hashes in their names, so cache-first is safe.
    e.respondWith(cacheFirst(req, APP));
    return;
  }

  const isRuntime = url.hostname === 'cdn.jsdelivr.net' && /onnxruntime|transformers/.test(url.pathname);
  const isVoice = url.hostname === 'huggingface.co' && url.pathname.includes('/voices/');
  if (isRuntime || isVoice) e.respondWith(cacheFirst(req, RUNTIME));
});
