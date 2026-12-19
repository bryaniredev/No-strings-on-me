// Offline support: network first (so updates arrive immediately), cache as fallback.
const CACHE = 'nsom-v5';
const CORE = [
  './', 'index.html', 'css/app.css', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
  'js/main.js', 'js/app.js', 'js/anim.js', 'js/audio.js', 'js/editor.js', 'js/exporter.js', 'js/geom.js',
  'js/history.js', 'js/icons.js', 'js/imageio.js', 'js/library.js', 'js/lipsync.js', 'js/menu.js',
  'js/model.js', 'js/mouth.js', 'js/panels.js', 'js/player.js', 'js/project.js', 'js/render.js',
  'js/samples.js', 'js/scene.js', 'js/storage.js', 'js/timeline.js', 'js/toolbar.js', 'js/ui.js',
  'js/voice.js', 'js/present.js', 'js/tools/index.js', 'js/tools/draw.js', 'js/tools/rig.js', 'js/tools/puppet.js', 'js/tools/curve.js', 'js/tools/eyestool.js', 'js/eyes.js',
  'js/brows.js',
  'js/tools/browstool.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match('index.html'))),
  );
});
