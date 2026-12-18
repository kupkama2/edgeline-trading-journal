/**
 * Timeframes beyond the venues' own: any number of minutes, hours, days or weeks, built in the browser from the
 * finest feed timeframe that divides it (3m from 1m, 45m from 15m, 2h from 1h, 12h from 4h, 1w from 1d). Which
 * timeframes show in the bar, and the owner's own, are kept per account in this browser.
 */
import { scopedKey } from "@/lib/scoped-storage";
import type { Candle } from "@/lib/terminal";

/** The timeframes every feed serves, finest first. */
export const BASE_TFS = ["1m", "5m", "15m", "1h", "4h", "1d"] as const;
export type BaseTf = (typeof BASE_TFS)[number];

const UNIT: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** "45m", "2h", "3d", "1w" in milliseconds; null for anything else. */
export function tfMs(tf: string): number | null {
  const m = /^(\d{1,3})([mhdw])$/.exec(tf.trim().toLowerCase());
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 ? n * UNIT[m[2]] : null;
}

const BASE_MS: Record<BaseTf, number> = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 };

/** The feed timeframe a timeframe is built from: the coarsest that divides it, at most 60 bars to one. Null when none does. */
export function baseOf(tf: string): BaseTf | null {
  const ms = tfMs(tf);
  if (ms == null) return null;
  for (const b of [...BASE_TFS].reverse()) {
    const k = ms / BASE_MS[b];
    if (Number.isInteger(k) && k >= 1 && k <= 60) return b;
  }
  return null;
}

/** The same spelling everywhere: "2H" and "120m" are kept as written, lower case. */
export const normTf = (tf: string): string => tf.trim().toLowerCase();

/**
 * Bars of the feed's timeframe folded into bars of `ms`: each bucket starts on a multiple of `ms` from the epoch
 * (UTC), weeks on Monday. Volume and taker buying add up.
 */
export function foldBars(bars: Candle[], ms: number): Candle[] {
  if (!bars.length) return bars;
  const out: Candle[] = [];
  for (const k of bars) {
    const t = bucketOf(k.t, ms);
    const last = out[out.length - 1];
    if (last && last.t === t) {
      last.h = Math.max(last.h, k.h);
      last.l = Math.min(last.l, k.l);
      last.c = k.c;
      if (k.v != null) last.v = (last.v ?? 0) + k.v;
      if ((k as any).tb != null) (last as any).tb = ((last as any).tb ?? 0) + (k as any).tb;
    } else out.push({ ...k, t });
  }
  return out;
}

/** When the `ms` bar holding `t` starts. */
function bucketOf(t: number, ms: number): number {
  // 1 Jan 1970 was a Thursday: weeks counted from the Monday before it.
  const shift = ms % UNIT.w === 0 ? 3 * UNIT.d : 0;
  return Math.floor((t + shift) / ms) * ms - shift;
}

/**
 * The history with the stream's bars on its end. The history is in order and the live bars (oldest first) sit at
 * its end: the last one is replaced, later ones are added, and one older than the history's end is left out.
 */
export function withLiveBars(history: Candle[], live: Candle[]): Candle[] {
  const out = history.slice();
  for (const bar of live) {
    const end = out.length ? out[out.length - 1].t : 0;
    if (bar.t === end) out[out.length - 1] = bar;
    else if (bar.t > end) out.push(bar);
  }
  return out;
}

/**
 * `foldBars(withLiveBars(history, live), ms)` without folding the history again: `folded` is the history already
 * folded, and a tick can only change its last bar and add new ones. So only the feed bars under that last bar are
 * folded again, with the live ones; the stream ticks several times a second and the history is a thousand bars.
 */
export function foldWithLive(history: Candle[], folded: Candle[], live: Candle[], ms: number): Candle[] {
  const n = history.length;
  const whole = () => foldBars(withLiveBars(history, live), ms);
  if (!n || !folded.length) return whole();
  const last = bucketOf(history[n - 1].t, ms);
  // Not this history's fold: nothing to build on.
  if (folded[folded.length - 1].t !== last) return whole();
  let from = n - 1;
  while (from > 0 && bucketOf(history[from - 1].t, ms) === last) from--;
  const out = folded.slice(0, -1);
  for (const bar of foldBars(withLiveBars(history.slice(from), live), ms)) out.push(bar);
  return out;
}

export const DEFAULT_TFS: string[] = [...BASE_TFS];
const TF_KEY = () => scopedKey("edgeline.terminal.timeframes.v1");

/** The timeframes the owner has (his own included) and which of them show in the bar. */
export function readTimeframes(): { all: string[]; shown: string[] } {
  try {
    const v = JSON.parse(localStorage.getItem(TF_KEY()) ?? "{}");
    const all = Array.isArray(v.all) ? Array.from(new Set([...DEFAULT_TFS, ...v.all.map(String).map(normTf).filter((t: string) => baseOf(t))])) : [...DEFAULT_TFS];
    const shown = Array.isArray(v.shown) ? v.shown.map(String).map(normTf).filter((t: string) => all.includes(t)) : [...DEFAULT_TFS];
    return { all: sortTfs(all), shown: sortTfs(shown.length ? shown : DEFAULT_TFS) };
  } catch {
    return { all: [...DEFAULT_TFS], shown: [...DEFAULT_TFS] };
  }
}
export function saveTimeframes(v: { all: string[]; shown: string[] }): void {
  try {
    localStorage.setItem(TF_KEY(), JSON.stringify(v));
  } catch {
    /* kept for this visit only */
  }
}
export const sortTfs = (xs: string[]): string[] => [...xs].sort((a, b) => (tfMs(a) ?? 0) - (tfMs(b) ?? 0));
