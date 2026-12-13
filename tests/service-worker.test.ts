import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

/**
 * The service worker keeps the app's own files and nothing else.
 *
 * Trading data must never sit in a cache on the phone: a position, a price or
 * the session read from yesterday's copy would be worse than no answer at all.
 * The worker is loaded here in a sandbox with a fake `self`, and its fetch
 * handler is asked about requests of every kind: it may answer only for the
 * page, the hashed assets, the icons and the manifest.
 */
const ROOT = path.resolve(__dirname, "..");
const SOURCE = fs.readFileSync(path.join(ROOT, "client", "public", "sw.js"), "utf-8");
const ORIGIN = "https://journal.example";

type Listener = (event: any) => void;

function loadWorker() {
  const listeners: Record<string, Listener> = {};
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener: (type: string, fn: Listener) => (listeners[type] = fn),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  // An empty cache and no network: the handler's answer is not looked at here, only whether it gave one.
  const cache = { match: async () => undefined, put: async () => {}, addAll: async () => {} };
  const caches = { open: async () => cache, keys: async () => [], delete: async () => true };
  vm.runInNewContext(SOURCE, { self, URL, caches, fetch: () => Promise.reject(new Error("offline")) });
  return listeners;
}

/** Whether the worker took the request (called respondWith) or left it to the network. */
function answers(url: string, init: { method?: string; mode?: string } = {}): boolean {
  const { fetch } = loadWorker();
  let took = false;
  fetch({
    request: { url, method: init.method ?? "GET", mode: init.mode ?? "cors" },
    respondWith: (answer: Promise<unknown>) => {
      took = true;
      answer.catch(() => {});
    },
  });
  return took;
}

describe("service worker", () => {
  it("never answers for the API, whatever the request looks like", () => {
    for (const p of ["/api/trades", "/api/session", "/api/terminal/positions", "/api/calls/desk", "/api/auth/google", "/api"]) {
      expect(answers(`${ORIGIN}${p}`), p).toBe(false);
      expect(answers(`${ORIGIN}${p}`, { mode: "navigate" }), `${p} navigate`).toBe(false);
    }
  });

  it("leaves writes, the relay, other sites and other pages alone", () => {
    expect(answers(`${ORIGIN}/assets/index-abc.js`, { method: "POST" })).toBe(false);
    expect(answers(`${ORIGIN}/relay/frame.html`)).toBe(false);
    expect(answers(`${ORIGIN}/relay/frame.html`, { mode: "navigate" })).toBe(false);
    expect(answers(`${ORIGIN}/tour.html`, { mode: "navigate" })).toBe(false);
    expect(answers("https://fonts.gstatic.com/s/font.woff2")).toBe(false);
    expect(answers("https://api.hyperliquid.xyz/info")).toBe(false);
  });

  it("answers for the app shell: the page, the hashed assets, the icons and the manifest", () => {
    expect(answers(`${ORIGIN}/`, { mode: "navigate" })).toBe(true);
    expect(answers(`${ORIGIN}/index.html`, { mode: "navigate" })).toBe(true);
    expect(answers(`${ORIGIN}/assets/index-abc123.js`)).toBe(true);
    expect(answers(`${ORIGIN}/assets/index-abc123.css`)).toBe(true);
    expect(answers(`${ORIGIN}/icons/icon-192.png`)).toBe(true);
    expect(answers(`${ORIGIN}/manifest.webmanifest`)).toBe(true);
  });

  it("is stamped by the build, so each deploy drops the last one's cache", () => {
    expect(SOURCE).toContain('"__BUILD__"');
    expect(fs.readFileSync(path.join(ROOT, "script", "build.ts"), "utf-8")).toContain('replace("__BUILD__"');
  });

  it("the manifest opens the app full screen with icons that exist", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "client", "public", "manifest.webmanifest"), "utf-8"));
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("/#/");
    const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes);
    expect(sizes).toEqual(expect.arrayContaining(["192x192", "512x512"]));
    expect(manifest.icons.some((i: { purpose?: string }) => i.purpose === "maskable")).toBe(true);
    for (const icon of manifest.icons) expect(fs.existsSync(path.join(ROOT, "client", "public", icon.src)), icon.src).toBe(true);
  });
});
