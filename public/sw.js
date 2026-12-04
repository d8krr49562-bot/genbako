// 現場帳 Service Worker：一度開いたら、電波がない所でもアプリが開けるようにする
const CACHE = "genbacho-app-v1";
const CORE = ["/", "/manifest.json", "/MPLUS1p-Regular.ttf"];

// index.html に書かれている /assets/... のファイルを全部しまっておく
async function cacheAppShell(cache, htmlText) {
  const assets = Array.from(new Set((htmlText.match(/\/assets\/[^"'\s>]+/g) || [])));
  await Promise.all(assets.map((u) => cache.add(u).catch(() => {})));
  return assets;
}
// 古いバージョンのファイルを消す
async function pruneAssets(cache, keepAssets) {
  const keys = await cache.keys();
  await Promise.all(keys.map((req) => {
    const path = new URL(req.url).pathname;
    if (path.startsWith("/assets/") && !keepAssets.includes(path)) return cache.delete(req);
    return null;
  }));
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(CORE.map((u) => cache.add(u).catch(() => {})));
    try {
      const res = await fetch("/", { cache: "no-store" });
      if (res.ok) {
        const text = await res.clone().text();
        await cache.put("/", res);
        await cacheAppShell(cache, text);
      }
    } catch (e) { /* 電波がない時は次回 */ }
    self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Supabaseなど外部への通信はそのまま

  // 画面(HTML)：まずネットから最新を取り、だめならしまってある物を使う
  if (req.mode === "navigate") {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const res = await fetch(req, { cache: "no-store" });
        if (res.ok) {
          const text = await res.clone().text();
          await cache.put("/", res.clone());
          cacheAppShell(cache, text).then((assets) => pruneAssets(cache, assets)).catch(() => {});
        }
        return res;
      } catch (e) {
        return (await cache.match("/")) || Response.error();
      }
    })());
    return;
  }

  // プログラム・フォントなど：しまってある物があればすぐ使う
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req);
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res.ok && (url.pathname.startsWith("/assets/") || url.pathname.endsWith(".ttf"))) cache.put(req, res.clone());
      return res;
    } catch (e) {
      return Response.error();
    }
  })());
});
