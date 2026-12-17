// Сохраняет приложение на телефоне, чтобы оно открывалось и без интернета.
// Страница — сначала из сети (чтобы приходили обновления), остальное — из кэша.
// Меняйте номер, когда меняются файлы без хэша в имени (capture-worklet.js, иконки).
const CACHE = 'voice-tab-v3';
// Нейросети лежат в отдельном кэше и не стираются при обновлении приложения
// (модель разделения весит 57 МБ — незачем скачивать её заново).
const MODELS = 'voice-tab-models-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) =>
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== MODELS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  ),
);

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req).then((r) => r || caches.match('./'))),
    );
    return;
  }
  const bucket = new URL(req.url).pathname.includes('/models/') ? MODELS : CACHE;
  e.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ||
        fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(bucket).then((c) => c.put(req, copy));
          }
          return res;
        }),
    ),
  );
});
