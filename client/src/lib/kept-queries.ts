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
    if (e.type !== "updated" || e.action.type !== "success" || !isKept(e.query.queryKey)) return;
    try {
      const raw = JSON.stringify({ at: e.query.state.dataUpdatedAt || Date.now(), data: e.query.state.data });
      if (raw.length <= MAX_BYTES) localStorage.setItem(storeKey(e.query.queryKey), raw);
    } catch {
      /* full or refused: shown fresh next time */
    }
  });
}

/** Sign-out: nothing of the account stays in this browser. */
export function forgetKeptQueries(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX)) localStorage.removeItem(k);
    }
  } catch {
    /* nothing to clear */
  }
}

/** For the kept queries: shown at once from the browser, refreshed when older than this. */
export const KEPT_FRESH_MS = 60_000;
export const KEPT_GC_MS = MAX_AGE;
