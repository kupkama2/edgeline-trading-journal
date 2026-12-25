/**
 * The last price and the 24-hour change of any number of markets: one request a venue (one a builder book on
 * Hyperliquid) however long the list is, asked of the exchanges' public addresses by the browser itself.
 */
import { useCallback, useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import type { ListMarket } from "@/lib/watchlists";

const env = (import.meta as any).env ?? {};
export const HL_HTTP: string = env.VITE_HYPERLIQUID_HTTP ?? "https://api.hyperliquid.xyz";
export const BINANCE_HTTP: string = env.VITE_BINANCE_FUTURES_HTTP ?? "https://fapi.binance.com";

export type Quote = { last: number; change: number | null };
type Quotes = Record<string, Quote>;

const quote = (last: unknown, before: unknown): Quote | null => {
  const [l, b] = [Number(last), Number(before)];
  return Number.isFinite(l) && l > 0 ? { last: l, change: b > 0 ? ((l - b) / b) * 100 : null } : null;
};
/** Hyperliquid's `metaAndAssetCtxs`: names and figures in two columns. A builder book's names come with its prefix. */
export function hlQuotes(v: any, dex: string): Quotes {
  const out: Quotes = {};
  (Array.isArray(v?.[0]?.universe) ? v[0].universe : []).forEach((a: any, i: number) => {
    const c = v[1]?.[i];
    const q = c && !a?.isDelisted ? quote(c.midPx ?? c.markPx, c.prevDayPx) : null;
    if (q) out[dex && !String(a.name).includes(":") ? `${dex}:${a.name}` : String(a.name)] = q;
  });
  return out;
}
export function binanceQuotes(v: any): Quotes {
  const out: Quotes = {};
  for (const r of Array.isArray(v) ? v : []) {
    const q = quote(r?.lastPrice, r?.openPrice);
    if (q) out[String(r.symbol)] = q;
  }
  return out;
}

async function ask(url: string, body?: unknown): Promise<any> {
  const res = await fetch(url, { ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}), credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${new URL(url).host}: ${res.status}`);
  return res.json();
}

/** Every quote of the venues these markets are on, read again while the page is in view. */
export function useQuotes(markets: readonly (ListMarket | null)[]): (m: ListMarket | null) => Quote | null {
  // The venues asked, as one text: the same ones keep the same questions.
  const from = Array.from(new Set(markets.flatMap((m) => (m?.feed === "binance" ? ["binance"] : m?.feed === "hyperliquid" ? [`hl:${m.charted.includes(":") ? m.charted.split(":")[0] : ""}`] : []))))
    .sort()
    .join();
  const reads = useQueries({
    queries: (from ? from.split(",") : []).map((v) => ({
      queryKey: ["quotes", v],
      queryFn: async () => (v === "binance" ? binanceQuotes(await ask(`${BINANCE_HTTP}/fapi/v1/ticker/24hr`)) : hlQuotes(await ask(`${HL_HTTP}/info`, { type: "metaAndAssetCtxs", ...(v.length > 3 ? { dex: v.slice(3) } : {}) }), v.slice(3))),
      // Binance sends every market's day at once, some hundred kilobytes: asked half as often.
      refetchInterval: v === "binance" ? 30_000 : 15_000,
      staleTime: 10_000,
      retry: 1,
    })),
  });
  const stamp = reads.map((r) => r.dataUpdatedAt).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const all = useMemo(() => Object.assign({}, ...reads.map((r) => r.data ?? {})) as Quotes, [from, stamp]);
  return useCallback((m) => (m ? all[m.charted] ?? null : null), [all]);
}
