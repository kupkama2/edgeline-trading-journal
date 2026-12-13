/*
 * The app shell, kept on the phone: nothing else.
 *
 * What is cached is the page that starts the app (index.html), the built
 * scripts and styles under /assets (named by their hash, so a name never
 * changes what it holds), the icons and the manifest. That is enough for the
 * home-screen icon to open at once, and to show the app's frame when the
 * network is slow.
 *
 * What is never cached: anything under /api (trades, prices, positions,
 * the session), the relay, other sites (fonts, price feeds), and anything
 * that is not a plain GET. Those go to the network as if there were no
 * worker at all: this file does not even answer for them.
 *
 * The build writes its own stamp over BUILD below (script/build.ts), so each
 * deploy is a new worker, and the new worker drops the caches of the old one.
 */
const BUILD = "__BUILD__";
const CACHE = `edgeline-shell-${BUILD}`;
const SHELL = ["./", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png"];

/** Whether a request is part of the shell. Everything else is left to the network, untouched. */
function shellKind(request) {
  if (request.method !== "GET") return null;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return null;
  const path = url.pathname;
  if (path.startsWith("/api/") || path === "/api" || path.startsWith("/relay")) return null;
  if (request.mode === "navigate") return path === "/" || path === "/index.html" ? "page" : null;
  if (path.startsWith("/assets/")) return "asset";
  if (path === "/manifest.webmanifest" || path.startsWith("/icons/")) return "static";
  return null;
}

/** The hashed files the page names, read from index.html, so the first offline open has its scripts. */
function assetsIn(html) {
  const found = new Set();
  for (const m of html.matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+)"/g)) found.add(m[1]);
  return [...found];
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(SHELL);
      const page = await cache.match("./");
      if (page) await cache.addAll(assetsIn(await page.text())).catch(() => {});
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name.startsWith("edgeline-shell-") && name !== CACHE) await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const kind = shellKind(event.request);
  if (!kind) return;
  if (kind === "page") {
    // The network first, so a deploy is seen at once; the kept copy only when the network does not answer.
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const fresh = await fetch(event.request);
          if (fresh.ok) await cache.put("./", fresh.clone());
          return fresh;
        } catch (err) {
          const kept = await cache.match("./");
          if (kept) return kept;
          throw err;
        }
      })(),
    );
    return;
  }
  // A hashed asset, an icon or the manifest: the kept copy, else the network, kept for next time.
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const kept = await cache.match(event.request);
      if (kept) return kept;
      const fresh = await fetch(event.request);
      if (fresh.ok && fresh.type === "basic") await cache.put(event.request, fresh.clone());
      return fresh;
    })(),
  );
});
