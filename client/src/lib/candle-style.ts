/**
 * How the candles are drawn: as they are, Heikin Ashi (each bar averaged with the one before, for trends), or
 * Renko (fixed-size bricks from the closes, time left out; built before the chart so indicators use the bricks).
 */
import type { UTCTimestamp } from "lightweight-charts";

export type CandleStyle = "normal" | "heikin" | "renko";
export const CANDLE_STYLES: readonly [CandleStyle, string][] = [
  ["normal", "Candles"],
  ["heikin", "Heikin Ashi"],
  ["renko", "Renko"],
];
export const candleStyleOf = (v: unknown): CandleStyle => (v === "heikin" || v === "renko" ? v : "normal");

type K = { t: number; o: number; h: number; l: number; c: number };
type Bar = { time: UTCTimestamp; open: number; high: number; low: number; close: number };

export function heikinAshi<T extends K>(bars: readonly T[]): K[] {
  const out: K[] = [];
  for (let i = 0; i < bars.length; i++) {
    const k = bars[i];
    const c = (k.o + k.h + k.l + k.c) / 4;
    const o = i === 0 ? (k.o + k.c) / 2 : (out[i - 1].o + out[i - 1].c) / 2;
    out.push({ t: k.t, o, h: Math.max(k.h, o, c), l: Math.min(k.l, o, c), c });
  }
  return out;
}

/** Average true range over the last `n` bars. */
export function atrOf<T extends K>(bars: readonly T[], n = 14): number {
  const from = Math.max(1, bars.length - n);
  let sum = 0;
  let m = 0;
  for (let i = from; i < bars.length; i++) {
    const k = bars[i];
    const pc = bars[i - 1].c;
    sum += Math.max(k.h - k.l, Math.abs(k.h - pc), Math.abs(k.l - pc));
    m++;
  }
  return m ? sum / m : 0;
}

/** Rounded to two significant figures, so the brick size reads as a plain number. */
const nice = (x: number) => {
  if (!(x > 0)) return 0;
  const p = 10 ** (Math.floor(Math.log10(x)) - 1);
  return Math.round(x / p) * p;
};

/**
 * Renko bricks from closes: a new brick each time price closes a full brick beyond the last one, two bricks back
 * to turn. Brick size is the 14-bar ATR unless given. Each brick takes the time of the bar that finished it; when
 * one bar finishes several, they are a second apart so the chart can draw them side by side.
 */
export function renko<T extends K & { v?: number }>(bars: readonly T[], size?: number): (K & { v: number })[] {
  if (bars.length < 2) return [];
  const box = size ?? nice(atrOf(bars));
  if (!(box > 0)) return [];
  const out: (K & { v: number })[] = [];
  let top = Math.floor(bars[0].c / box) * box;
  let bottom = top;
  let dir = 0;
  let vol = 0;
  let lastT = -Infinity;
  const push = (t: number, o: number, c: number) => {
    const at = Math.max(t, lastT + 1000);
    lastT = at;
    out.push({ t: at, o, h: Math.max(o, c), l: Math.min(o, c), c, v: vol });
    vol = 0;
  };
  for (const k of bars.slice(1)) {
    vol += k.v ?? 0;
    for (let guard = 0; guard < 500; guard++) {
      if (k.c >= top + box && dir >= 0) {
        push(k.t, top, top + box);
        bottom = top;
        top += box;
        dir = 1;
      } else if (k.c <= bottom - box && dir <= 0) {
        push(k.t, bottom, bottom - box);
        top = bottom;
        bottom -= box;
        dir = -1;
      } else if (dir > 0 && k.c <= bottom - box) {
        push(k.t, bottom, bottom - box);
        top = bottom;
        bottom -= box;
        dir = -1;
      } else if (dir < 0 && k.c >= top + box) {
        push(k.t, top, top + box);
        bottom = top;
        top += box;
        dir = 1;
      } else break;
    }
  }
  return out;
}

/** The bars as the chart draws them; renko bars are already bricks, so they pass through. */
export function styleCandles<T extends K>(bars: readonly T[], style: CandleStyle): Bar[] {
  const ks = style === "heikin" ? heikinAshi(bars) : bars;
  return ks.map((k) => ({ time: (k.t / 1000) as UTCTimestamp, open: k.o, high: k.h, low: k.l, close: k.c }));
}
