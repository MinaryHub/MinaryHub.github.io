// Minary Studio PWA Service Worker — network-first for pages/data, cache-fallback for offline
const CACHE = 'minary-studio-pwa-v16';
const CORE = [
  './',
  './manifest.webmanifest',
  './logo.svg',
  './logo.webp',
  './icon-192.png',
  './icon-512.png',
  './favicon-32.png',
  './apple-touch-icon.png',
  './contact.js',
  './comments.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(CORE).catch(() => {})).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // 외부 API(GitHub, 통계, 댓글 Apps Script 등)는 서비스 워커 캐시를 거치지 않음
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/webapps/')) return;

  // JSON 데이터: 네트워크 우선, 오프라인 시 같은 JSON 캐시만 반환 (HTML 폴백 금지)
  if (url.pathname.endsWith('.json')) {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || new Response('{"error":"offline"}', {
          status: 503,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        }))),
    );
    return;
  }

  // 페이지(HTML): 네트워크 우선, 오프라인 시 캐시 또는 루트 페이지 폴백
  if (req.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('/')) {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('./'))),
    );
    return;
  }

  // 정적 리소스(아이콘·스크립트·스크린샷): 캐시 우선 + 백그라운드 갱신
  e.respondWith(
    caches.match(req).then((cached) => {
      const fresh = fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || fresh;
    }),
  );
});
