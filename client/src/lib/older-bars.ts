import type { Candle } from "@/lib/terminal";

/**
 * The bars paged in by scrolling, as they may stand in front of `candles`: only those before its first. The chart
 * engine takes bars in time order without checking, and one out of place throws on every frame after ("Value is
 * null"): the chart then stops drawing or goes altogether.
 */
export function olderThan(older: Candle[], candles: Candle[]): Candle[] {
  if (!older.length || !candles.length || older[older.length - 1].t < candles[0].t) return older;
  return older.filter((k) => k.t < candles[0].t);
}

/** The pages with the bars that left the front of the window as it slid on (`was` to `now`): without them a hole opens where they were. */
export function keepSlid(older: Candle[], was: Candle[], now: Candle[]): Candle[] {
  if (!older.length || !was.length || !now.length || now[0].t <= was[0].t || now[0].t > was[was.length - 1].t) return older;
  const end = older[older.length - 1].t;
  const left = was.filter((k) => k.t > end && k.t < now[0].t);
  return left.length ? [...older, ...left] : older;
}
