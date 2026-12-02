// 只快取靜態外殼；Supabase API 一律走網路
const C = 'fin-shell-v15';   // 改版時同步改 app.js 的 APP_VERSION、version.json、各檔的 ?v=
const SHELL = ['./', './index.html', './app.js?v=15', './invoice-import.js?v=15', './nl-parse.js?v=15', './config.js?v=15', './manifest.webmanifest', './icon.svg'];
// version.json 一律走網路、不快取（用來判斷有沒有新版）
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.endsWith('/version.json')) return;
  // cache: 'no-cache'：每次都向伺服器確認是否有新版（GitHub Pages 預設讓瀏覽器快取 10 分鐘，會讓新頁面配到舊程式）
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => { const cp = r.clone(); caches.open(C).then(c => c.put(e.request, cp)); return r; })
    .catch(() => caches.match(e.request)));
});
