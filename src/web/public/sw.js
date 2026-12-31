const CACHE = 'pocketclaude-static-v2';

const STATIC = [
  '/favicon.svg',
  '/styles.css',
  '/styles-mobile.css',
  '/vendor/xterm/xterm.css',
  '/vendor/xterm/xterm.min.js',
  '/vendor/xterm-addon-fit/xterm-addon-fit.min.js',
  '/vendor/xterm-addon-web-links/xterm-addon-web-links.min.js',
  '/vendor/qrcode.min.js',
  '/provider-specs.js',
  '/terminal.js',
  '/instance-colors.js',
  '/app.js',
  '/schedules.js',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(STATIC)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // Only cache same-origin GET requests for static files
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Never cache API, SSE, or WebSocket upgrade requests
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws/') || url.pathname === '/events') return;

  e.respondWith(
    caches.match(e.request).then(cached => {
      if (cached) return cached;
      return fetch(e.request).then(res => {
        if (res.ok && STATIC.some(p => url.pathname === p)) {
          const clone = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, clone));
        }
        return res;
      });
    })
  );
});
