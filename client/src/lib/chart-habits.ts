/**
 * The charts he opens most, learned in this browser: each market and timeframe looked at is counted (an old look
 * counts for less, half as much after a week), and the top few are kept read ahead while the Terminal is open, so
 * switching to one draws it at once and only its newest bars are fetched.
 */
import { useEffect } from "react";
import { queryClient } from "@/lib/queryClient";
import { scopedKey } from "@/lib/scoped-storage";
import { candlesKey, type Feed } from "@/lib/terminal";

const KEY = "edgeline.terminal.chart-habits.v1";
const HALF_LIFE_MS = 7 * 86_400_000;
/** How many charts are kept read ahead. */
export const WARM_TOP = 15;
const REMEMBERED = 60;
/** A chart counts as looked at once it has been up this long. */
const LOOKED_MS = 4_000;
const WARM_EVERY_MS = 60_000;

export interface Habit {
  feed: Feed;
  symbol: string;
  interval: string;
  score: number;
  at: number;
}

const decayed = (h: Habit, now: number) => h.score * Math.pow(0.5, Math.max(0, now - h.at) / HALF_LIFE_MS);

/** One more look at a chart, the others aged to now; the least looked at dropped past the limit. */
export function noted(all: Habit[], look: { feed: Feed; symbol: string; interval: string }, now: number): Habit[] {
  const same = (h: Habit) => h.feed === look.feed && h.symbol === look.symbol && h.interval === look.interval;
  const was = all.find(same);
  const next = [...all.filter((h) => !same(h)), { ...look, score: (was ? decayed(was, now) : 0) + 1, at: now }];
  return next.sort((a, b) => decayed(b, now) - decayed(a, now)).slice(0, REMEMBERED);
}

/** The charts looked at most, the best first. */
export function topHabits(all: Habit[], now: number, n = WARM_TOP): Habit[] {
  return [...all].sort((a, b) => decayed(b, now) - decayed(a, now)).slice(0, n);
}

export function readHabits(): Habit[] {
  try {
    const v = JSON.parse(localStorage.getItem(scopedKey(KEY)) ?? "[]");
    return Array.isArray(v) ? v.filter((h) => h && typeof h.symbol === "string" && typeof h.interval === "string" && typeof h.feed === "string" && typeof h.score === "number" && typeof h.at === "number") : [];
  } catch {
    return [];
  }
}

/**
 * Counts the chart on screen, and keeps the most looked at charts read ahead: once now, then every minute while
 * the tab is in front, one request at a time. The chart on screen reads itself.
 */
export function useChartHabits(symbol: string | null, interval: string, feed: Feed): void {
  useEffect(() => {
    if (!symbol) return;
    const t = setTimeout(() => {
      try {
        localStorage.setItem(scopedKey(KEY), JSON.stringify(noted(readHabits(), { feed, symbol, interval }, Date.now())));
      } catch {
        /* not kept */
      }
    }, LOOKED_MS);
    return () => clearTimeout(t);
  }, [symbol, interval, feed]);

  useEffect(() => {
    let off = false;
    let running = false;
    const warm = async () => {
      // One pass at a time: the timer, the tab coming back and a new chart can all ask at once.
      if (document.hidden || running) return;
      running = true;
      try {
        await pass();
      } finally {
        running = false;
      }
    };
    const pass = async () => {
      for (const h of topHabits(readHabits(), Date.now())) {
        if (off || document.hidden) return;
        if (h.symbol === symbol && h.interval === interval && h.feed === feed) continue;
        // Fresh enough already: not asked for again.
        await queryClient.prefetchQuery({ queryKey: candlesKey(h.symbol, h.interval, h.feed), staleTime: WARM_EVERY_MS - 5_000 }).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 250));
      }
    };
    const first = setTimeout(() => void warm(), 1_500);
    const every = setInterval(() => void warm(), WARM_EVERY_MS);
    const back = () => void warm();
    document.addEventListener("visibilitychange", back);
    return () => {
      off = true;
      clearTimeout(first);
      clearInterval(every);
      document.removeEventListener("visibilitychange", back);
    };
  }, [symbol, interval, feed]);
}
