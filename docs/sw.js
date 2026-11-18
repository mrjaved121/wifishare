// Keeps the app usable with no internet: answer from the cache at once, refresh the cache in the background.
const CACHE = 'wifishare-v2';
const INBOX = 'wifishare-inbox';
const FILES = ['./', 'index.html', 'app.js', 'store.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-180.png', 'vendor/jsQR.js', 'vendor/qrcode.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== INBOX).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Files sent to WiFiShare from the Android share menu arrive as a form post.
// They are parked in a cache; the page picks them up and sends them once a phone is connected.
async function receiveShare(request) {
  const form = await request.formData(), inbox = await caches.open(INBOX), stamp = Date.now();
  let i = 0;
  for (const f of form.getAll('files')) {
    if (typeof f === 'string') continue;
    await inbox.put('inbox/' + stamp + '-' + (i++), new Response(f, {
      headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name || 'file') }
    }));
  }
  const text = [form.get('title'), form.get('text'), form.get('url')].filter(v => typeof v === 'string' && v).join('\n');
  if (text) await inbox.put('inbox/' + stamp + '-text', new Response(text, { headers: { 'x-kind': 'text' } }));
  return Response.redirect('./', 303);
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (e.request.method === 'POST' && url.pathname.endsWith('/share')) {
    e.respondWith(receiveShare(e.request));
    return;
  }
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request).then(res => {
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    });
    if (!cached) return fresh;
    fresh.catch(() => {});
    return cached;
  }));
});
