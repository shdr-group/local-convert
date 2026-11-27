// Service worker: offline support without ever pinning a stale app forever.
//
// - App shell (HTML, CSS, our JS): network first, cache as fallback. A new
//   deployment is picked up on the next online load.
// - vendor/ (third-party libraries in version-named folders, never changed in
//   place): cache first, cached the first time a converter needs them.
// Only same-origin GET requests are handled; nothing else is ever fetched.

const VERSION = '1.1.0';
const SHELL_CACHE = `lc-shell-${VERSION}`;
const VENDOR_CACHE = 'lc-vendor-v1';

const SHELL = [
  './',
  'index.html',
  'style.css',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/shdr-mark.png',
  'src/app.js',
  'src/worker.js',
  'src/formats.js',
  'src/registry.js',
  'src/run.js',
  'src/i18n.js',
  'src/util.js',
  'src/libs.js',
  'src/dom.js',
  'src/lib/encoding.js',
  'src/lib/html.js',
  'src/lib/inspect.js',
  'src/lib/raster.js',
  'src/lib/table-text.js',
  'src/lib/xml.js',
  'src/converters/index.js',
  'src/converters/image.js',
  'src/converters/heic.js',
  'src/converters/tiff.js',
  'src/converters/pdf-tools.js',
  'src/converters/pdf-render.js',
  'src/converters/table.js',
  'src/converters/text.js',
  'src/converters/data.js',
  'src/converters/docx.js',
  'src/converters/archive.js',
  'src/converters/media.js',
  'src/scan/ui.js',
  'src/scan/client.js',
  'src/scan/worker.js',
  'src/scan/process.js',
  'src/scan/detect.js',
  'src/scan/geometry.js',
  'src/scan/filters.js',
  'src/scan/layout.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // Cache what is available; a missing optional file must not break installation.
    await Promise.all(SHELL.map((path) => cache.add(new Request(path, { cache: 'reload' })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('lc-shell-') && key !== SHELL_CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

const isVendor = (url) => url.pathname.includes('/vendor/');

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.headers.has('range')) return; // media range requests go to the network

  if (isVendor(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(VENDOR_CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && res.status === 200) cache.put(req, res.clone()).catch(() => {});
      return res;
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    try {
      const res = await fetch(req, { cache: 'no-cache' });
      if (res.ok && res.status === 200) cache.put(req, res.clone()).catch(() => {});
      return res;
    } catch (err) {
      const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' });
      if (hit) return hit;
      if (req.mode === 'navigate') {
        const shell = await cache.match('index.html') || await cache.match('./');
        if (shell) return shell;
      }
      throw err;
    }
  })());
});
