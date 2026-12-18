/**
 * The paper account as this browser keeps it, and the prices it is moved by.
 *
 * The account never leaves the browser: it is read from and written to local storage, and a browser that
 * refuses storage still trades, for as long as the page is open. The server is only asked for prices.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { scopedKey } from "@/lib/scoped-storage";
import { newPaperAccount, readPaperAccount, stepPaper, stepTf, tickPaper, unreadSince, type Marks, type PaperAccount, type PaperBar, type PaperSeries, type PaperTf } from "@shared/paper";

const KEY = "edgeline.paper.v1";
/** How often the live prices, the chart and the bars an account is stepped through are asked for. Paused while the tab is hidden. */
const MARKS_MS = 5_000;
const CHART_MS = 15_000;
const STEP_MS = 30_000;

function load(): PaperAccount {
  try {
    return readPaperAccount(JSON.parse(localStorage.getItem(scopedKey(KEY)) ?? "null"));
  } catch {
    return newPaperAccount();
  }
}
function save(a: PaperAccount): void {
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(a));
  } catch {
    /* not kept; still traded for as long as the page is open */
  }
}

export interface PaperCandles {
  market: string;
  tf: PaperTf;
  barMs: number;
  at: number;
  candles: PaperBar[];
}
const candlesKey = (market: string, tf: PaperTf) => [`/api/paper/candles?market=${encodeURIComponent(market)}&tf=${tf}`];

/** A market's bars for its chart. */
export function usePaperCandles(market: string, tf: PaperTf) {
  return useQuery<PaperCandles>({ queryKey: candlesKey(market, tf), refetchInterval: CHART_MS, staleTime: 0 });
}

/**
 * The account, moved on by the prices while the page is open: through the closed bars it has not read (all of
 * them since the last visit, on the first read), and then by the live price between bars.
 */
export function usePaperAccount() {
  const [account, setAccount] = useState<PaperAccount>(load);
  const ref = useRef(account);
  const update = useCallback((next: PaperAccount | ((a: PaperAccount) => PaperAccount)) => {
    const a = typeof next === "function" ? next(ref.current) : next;
    if (a === ref.current) return;
    ref.current = a;
    setAccount(a);
    save(a);
  }, []);
  // The same account open in another tab: what that tab wrote is what this one holds.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== scopedKey(KEY)) return;
      const a = load();
      ref.current = a;
      setAccount(a);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const marksQ = useQuery<{ at: number; marks: Record<string, number> }>({ queryKey: ["/api/paper/marks"], refetchInterval: MARKS_MS, staleTime: 0 });
  const marks: Marks = marksQ.data?.marks ?? NO_MARKS;

  // The markets with something on, each on the finest bars that reach back to what was last read.
  const held = useMemo(() => Array.from(new Set([...account.positions, ...account.orders].map((x) => x.symbol))).sort(), [account.positions, account.orders]);
  const wanted = held.map((symbol) => ({ symbol, tf: stepTf(unreadSince(account, symbol) ?? Date.now(), Date.now()) }));
  const steps = useQueries({ queries: wanted.map((w) => ({ queryKey: candlesKey(w.symbol, w.tf), refetchInterval: STEP_MS, staleTime: 0 })) });
  const stepped = steps.map((q) => q.dataUpdatedAt).join(",");
  const settled = wanted.filter((_, i) => steps[i].data != null || steps[i].isError).map((w) => w.symbol).join(",");

  useEffect(() => {
    const series: Record<string, PaperSeries> = {};
    wanted.forEach((w, i) => {
      const d = steps[i].data as PaperCandles | undefined;
      if (d?.candles?.length) series[w.symbol] = { barMs: d.barMs, bars: d.candles };
    });
    update((a) => stepPaper(a, series, Date.now()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepped]);

  useEffect(() => {
    if (!marksQ.data) return;
    // A market is not moved by the live price before the bars since the last visit have been read: what happened then comes first.
    const ready = new Set(settled.split(","));
    const live: Marks = {};
    for (const [k, v] of Object.entries(marksQ.data.marks)) if (ready.has(k)) live[k] = v;
    update((a) => tickPaper(a, live, Date.now()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marksQ.dataUpdatedAt, settled]);

  return { account, update, marks, reset: () => update(newPaperAccount()) };
}
const NO_MARKS: Marks = {};
