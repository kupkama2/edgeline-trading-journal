import type { QueryClient } from "@tanstack/react-query";

/**
 * Data worth showing at once on the next visit: the portfolio, net worth and each vault's record take seconds to
 * read from the chains, and a reload or a return to the page would otherwise wait for all of it. The last answer is
 * kept in this browser, shown straight away, and refreshed behind it. Cleared on sign-out.
 */
const KEPT = ["/api/portfolio", "/api/networth", "/api/portfolio/vault-stats"];
const PREFIX = "edgeline.kept.v1:";
const MAX_AGE = 24 * 3600_000;
const MAX_BYTES = 600_000;

const isKept = (key: readonly unknown[]) => typeof key[0] === "string" && KEPT.includes(key[0]) && key.length <= 2;
const storeKey = (key: readonly unknown[]) => PREFIX + JSON.stringify(key);

/** Put the kept answers back into the cache before the first render, and keep them up to date from then on. */
export function keepQueries(client: QueryClient): void {
  if (typeof localStorage === "undefined") return;
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (!k?.startsWith(PREFIX)) continue;
      try {
        const { at, data } = JSON.parse(localStorage.getItem(k) ?? "null") ?? {};
        if (typeof at !== "number" || Date.now() - at > MAX_AGE) {
          localStorage.removeItem(k);
          continue;
        }
        client.setQueryData(JSON.parse(k.slice(PREFIX.length)), data, { updatedAt: at });
      } catch {
        localStorage.removeItem(k);
      }
    }
  } catch {
    /* storage refused: nothing kept */
  }
  client.getQueryCache().subscribe((e) => {
    keepBars(client, e);
    if (e.type !== "updated" || e.action.type !== "success" || !isKept(e.query.queryKey)) return;
    try {
      const raw = JSON.stringify({ at: e.query.state.dataUpdatedAt || Date.now(), data: e.query.state.data });
      if (raw.length <= MAX_BYTES) localStorage.setItem(storeKey(e.query.queryKey), raw);
    } catch {
      /* full or refused: shown fresh next time */
    }
  });
}

/*
 * A chart's bars, kept the same way for the markets opened last: a chart opened again (after a reload, a deploy
 * or the next morning) is drawn at once from them while the current bars are read. Put back only when a chart asks
 * for them, so nothing unused sits in memory; written at most every two minutes per chart, the newest few kept.
 */
const BARS_PREFIX = "edgeline.bars.v1:";
const BARS_KEEP = 24;
const BARS_EVERY_MS = 2 * 60_000;
const barsWritten = new Map<string, number>();
const isBars = (key: readonly unknown[]) => typeof key[0] === "string" && key.length === 1 && (key[0].startsWith("/api/terminal/candles?") || /^\/api\/trades\/\d+\/candles$/.test(key[0])) && !key[0].includes("before=");

function keepBars(client: QueryClient, e: { type: string; query: { queryKey: readonly unknown[]; state: { data?: unknown; dataUpdatedAt: number } }; action?: { type: string; manual?: boolean } }): void {
  if (!isBars(e.query.queryKey)) return;
  const k = BARS_PREFIX + JSON.stringify(e.query.queryKey);
  try {
    if (e.type === "added" && e.query.state.data === undefined) {
      const raw = localStorage.getItem(k);
      if (!raw) return;
      const { at, data } = JSON.parse(raw) ?? {};
      if (typeof at !== "number" || Date.now() - at > MAX_AGE || !(data as { candles?: unknown[] })?.candles?.length) return localStorage.removeItem(k);
      const key = e.query.queryKey;
      // After the cache has finished adding it: drawn now, replaced by the read already on its way.
      queueMicrotask(() => {
        if (client.getQueryData(key) !== undefined) return;
        client.setQueryData(key, data, { updatedAt: at });
        // Out of date however it is cached: the chart that asked reads the current bars all the same.
        void client.invalidateQueries({ queryKey: key, exact: true, refetchType: "none" });
      });
      return;
    }
    // Read from the venue, not put back from here.
    if (e.type !== "updated" || e.action?.type !== "success" || e.action.manual) return;
    const now = Date.now();
    if (now - (barsWritten.get(k) ?? 0) < BARS_EVERY_MS) return;
    const data = e.query.state.data as { candles?: unknown[] } | undefined;
    if (!data?.candles?.length) return;
    const raw = JSON.stringify({ at: e.query.state.dataUpdatedAt || now, data });
    if (raw.length > MAX_BYTES) return;
    barsWritten.set(k, now);
    localStorage.setItem(k, raw);
    // The newest few charts only.
    const all: { k: string; at: number }[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const sk = localStorage.key(i);
      if (sk?.startsWith(BARS_PREFIX)) all.push({ k: sk, at: Number(/"at":(\d+)/.exec(localStorage.getItem(sk)?.slice(0, 40) ?? "")?.[1] ?? 0) });
    }
    all.sort((a, b) => b.at - a.at).slice(BARS_KEEP).forEach((x) => localStorage.removeItem(x.k));
  } catch {
    /* full or refused: read fresh next time */
  }
}

/** Sign-out: nothing of the account stays in this browser. */
export function forgetKeptQueries(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX) || k?.startsWith(BARS_PREFIX)) localStorage.removeItem(k);
    }
  } catch {
    /* nothing to clear */
  }
}

/** For the kept queries: shown at once from the browser, refreshed when older than this. */
export const KEPT_FRESH_MS = 60_000;
export const KEPT_GC_MS = MAX_AGE;
