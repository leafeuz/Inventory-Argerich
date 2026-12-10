// Service worker: guarda la app en el teléfono para que abra sin señal.
// Subir VERSION cada vez que cambie un archivo de la app.
var VERSION = 'inv-v2-1';
var ARCHIVOS = [
  './', 'index.html', 'app.js', 'app.css', 'config.js', 'manifest.webmanifest',
  'logoargerich.jpeg', 'icon-192.png', 'icon-512.png', 'vendor/html5-qrcode-2.3.8.min.js'
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) { return c.addAll(ARCHIVOS); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return; // API de Google: siempre a la red
  // Red primero (para recibir actualizaciones), caché si no hay señal.
  e.respondWith(
    fetch(e.request).then(function (r) {
      if (r && r.ok) { var copia = r.clone(); caches.open(VERSION).then(function (c) { c.put(e.request, copia); }); }
      return r;
    }).catch(function () {
      return caches.match(e.request, { ignoreSearch: true }).then(function (r) { return r || caches.match('index.html'); });
    })
  );
});
