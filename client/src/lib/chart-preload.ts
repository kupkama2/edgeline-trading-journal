/**
 * The chart's bars, read ahead of the first click.
 *
 * Every chart of a market reads one cached entry (see `candlesKey`), so filling that entry in the background
 * makes the first open as quick as the second. BTC, ES and NQ are read as soon as the app is up; the other
 * markets with the latest posts follow once the Call Sheet is in memory. One request at a time, each market
 * once, and only for an account with the Terminal.
 */
import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { PINNED_TICKERS, sheetTickers } from "@shared/terminal-levels";
import type { CallCtx } from "@shared/call-sheet-view";
import type { CallSheetData } from "@/lib/call-sheet";
import { queryClient } from "@/lib/queryClient";
import { prefetchTradeCandles } from "@/lib/data";
import { candlesKey, sheetFeed, useHlSymbols } from "@/lib/terminal";

/** How often the live trades' charts are read again. */
const AGAIN_MS = 10 * 60_000;
/** How many markets after the pinned three are read ahead. */
const AHEAD = 6;
/** The timeframe every Call Sheet chart opens on. */
const TF = "15m";
const done = new Set<string>();

const filled = (key: string[]) => {
  const d = queryClient.getQueryData<{ candles?: unknown[] }>(key);
  return !!d?.candles?.length;
};

export function useChartPreload() {
  const terminal = useQuery<{ terminal?: boolean }>({ queryKey: ["/api/session"] }).data?.terminal === true;
  const names = useHlSymbols(terminal);
  // Watched, never asked for: the Call Sheet is heavy, and is read when a page that needs it opens.
  const sheet = useQuery<CallSheetData>({ queryKey: ["/api/call-sheet"], enabled: false });
  const calls = sheet.data?.calls;
  const tickers = useMemo(() => {
    if (!calls?.length) return PINNED_TICKERS;
    const ctx = { calls, trades: [], candles: {}, sources: {}, hidden: new Set<string>(), tiers: {}, untracked: { trades: new Set<string>(), coaches: new Set<string>() }, now: Date.now() } as CallCtx;
    return sheetTickers(ctx)
      .map((t) => t.instrument)
      .slice(0, PINNED_TICKERS.length + AHEAD);
  }, [calls]);
  const list = tickers.join(",");
  useEffect(() => {
    if (!terminal || names.isLoading) return;
    let off = false;
    const run = async () => {
      for (const sym of list.split(",")) {
        if (off) return;
        if (done.has(sym)) continue;
        const at = sheetFeed(sym, names.data, false);
        if (!at) continue;
        done.add(sym);
        const key = candlesKey(at.symbol, TF, at.feed);
        await queryClient.prefetchQuery({ queryKey: key });
        // What Binance does not have (a stock, a currency pair) is read from the sheet's own source, as the chart does.
        if (at.feed === "binance" && !filled(key)) await queryClient.prefetchQuery({ queryKey: candlesKey(sym, TF, "sheet") });
      }
    };
    // After the page's own first requests, not among them.
    const t = window.setTimeout(() => void run(), 1500);
    return () => {
      off = true;
      window.clearTimeout(t);
    };
  }, [terminal, names.isLoading, names.data, list]);
}

/**
 * The charts of the open and waiting trades, read into the page as soon as the trades are known and again every
 * ten minutes: they are the ones opened first, so they are there when one is. A chart opened between two reads is
 * drawn at once from the last one and brought up to date behind it, from the server's memory; reading every open
 * trade's whole window every two minutes, in every tab, bought nothing anyone could see.
 */
export function useLiveTradeCharts(): void {
  const trades = useQuery<{ id: number; status: string }[]>({ queryKey: ["/api/trades"] }).data;
  const ids = useMemo(() => (trades ?? []).filter((t) => t.status === "open" || t.status === "pending").map((t) => t.id).join(","), [trades]);
  useEffect(() => {
    if (!ids) return;
    const run = () => {
      // A tab out of sight reads nothing ahead; the chart opened on return reads its own.
      if (document.visibilityState !== "visible") return;
      for (const id of ids.split(",")) prefetchTradeCandles(Number(id), AGAIN_MS - 60_000);
    };
    // After the page's own first requests, not among them.
    const first = setTimeout(run, 1500);
    const again = setInterval(run, AGAIN_MS);
    return () => {
      clearTimeout(first);
      clearInterval(again);
    };
  }, [ids]);
}
