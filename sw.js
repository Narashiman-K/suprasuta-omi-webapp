// Lets the web app be installed. Pages always come from the network; nothing is cached here.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response('<p style="font:16px sans-serif;padding:24px">You are offline. Recordings already in the app are safe; open it again when you are back online.</p>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
