import { useEffect } from "react";
import { queryClient } from "./queryClient";
import { candlesQuery, emptyAfter, sheetFeed, useHlSymbols, type Feed } from "./terminal";

import { homePosition } from "./home-position";
import { openingInterval } from "./position-frame";

export function positionFeed(symbol: string, pair: boolean, names: string[] | undefined, loading: boolean) {
  return pair ? { feed: "binance" as const, symbol } : sheetFeed(symbol, names, loading);
}

type Market = Parameters<typeof homePosition>[0] & { market: string; href: string; order?: boolean };
type Read = { feed: Feed; symbol: string; tf: string; fallback?: string };
export function positionReads(rows: Market[], names: string[] | undefined, loading: boolean, now = Date.now()) {
  const unique = new Map<string, Read>();
  for (const row of rows) {
    const sym = row.market.toUpperCase();
    const pair = row.href.startsWith("/terminal/");
    const at = positionFeed(sym, pair, names, loading);
    if (!at) continue;
    const plan = homePosition(row, !!row.order);
    const tf = plan ? openingInterval(plan.from ? plan.from * 1000 : null, plan, now) : "15m";
    const key = candlesQuery(at.symbol, tf, at.feed).queryKey[0];
    const fallback = !pair && at.feed === "binance" ? sym : undefined;
    if (!unique.has(key) || fallback) unique.set(key, { ...at, tf, fallback });
  }
  return [...unique.values()];
}

const warm = (symbol: string, tf: string, feed: Feed) => {
  const query = candlesQuery(symbol, tf, feed);
  const state = queryClient.getQueryState(query.queryKey);
  if (state?.status === "error" && Date.now() - state.errorUpdatedAt < 60_000) return;
  return queryClient.prefetchQuery({
    ...query, staleTime: 90_000, retry: false,
    structuralSharing: (old, next) => emptyAfter(old, next) ? old : next,
  });
};

export async function warmPosition(read: Read, active: () => boolean) {
  if (!active()) return;
  await warm(read.symbol, read.tf, read.feed);
  const key = candlesQuery(read.symbol, read.tf, read.feed).queryKey;
  if (active() && read.fallback && !queryClient.getQueryData<{candles: unknown[]}>(key)?.candles?.length) {
    await warm(read.fallback, read.tf, "sheet");
  }
}

const visible = () => document.visibilityState === "visible";
export function usePositionBars(enabled: boolean, positions: Market[], orders: Market[]) {
  const names = useHlSymbols(enabled);
  // Marks change frequently. Only a different set of candle keys should restart the queue.
  const plan = JSON.stringify(enabled ? positionReads([
    ...positions, ...orders.filter(o => o.pending), ...orders.filter(o => !o.pending).map(o => ({...o, order:true})),
  ], names.data, !names.isFetched).slice(0,12) : []);
  useEffect(() => {
    if (plan === "[]") return;
    let off = false, running = false;
    const active = () => !off && visible();
    const run = async () => {
      if (running || !active()) return;
      running = true;
      try {
        for (const read of JSON.parse(plan) as Read[]) {
          if (!active()) break;
          await warmPosition(read, active);
        }
      } finally { running = false; }
    };
    const first = window.setTimeout(run, 400);
    const refresh = window.setInterval(run, 4 * 60_000);
    document.addEventListener("visibilitychange", run);
    return () => {
      off = true;
      clearTimeout(first);
      clearInterval(refresh);
      document.removeEventListener("visibilitychange", run);
    };
  }, [plan]);
}

// Hover and keyboard focus can jump the queue, including markets beyond the cap.
export function warmRow(row: Market, order: boolean) {
  if (!visible() || !queryClient.getQueryData<{terminal?:boolean}>(["/api/session"])?.terminal) return;
  const names = queryClient.getQueryState<string[]>(["/api/terminal/hl-symbols"]);
  const [read] = positionReads([{...row, order}], names?.data, !names || names.dataUpdateCount + names.errorUpdateCount === 0);
  if (read) void warmPosition(read, visible);
}
