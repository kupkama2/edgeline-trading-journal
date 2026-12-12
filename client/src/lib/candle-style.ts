/**
 * How the candles are drawn: as they are, Heikin Ashi (each bar averaged with the one before, for trends), or
 * rainbow (the real bars, each coloured by its 14-bar RSI from red when oversold to violet when overbought).
 */
import type { UTCTimestamp } from "lightweight-charts";

export type CandleStyle = "normal" | "heikin" | "rainbow";
export const CANDLE_STYLES: readonly [CandleStyle, string][] = [
  ["normal", "Candles"],
  ["heikin", "Heikin Ashi"],
  ["rainbow", "Rainbow"],
];
export const candleStyleOf = (v: unknown): CandleStyle => (v === "heikin" || v === "rainbow" ? v : "normal");

type K = { t: number; o: number; h: number; l: number; c: number };
type Bar = { time: UTCTimestamp; open: number; high: number; low: number; close: number; color?: string; wickColor?: string; borderColor?: string };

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

/** Wilder's RSI over `n` bars; NaN until there are enough. */
export function rsi(closes: readonly number[], n = 14): number[] {
  const out = closes.map(() => NaN);
  let up = 0;
  let dn = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const u = Math.max(d, 0);
    const w = Math.max(-d, 0);
    if (i <= n) {
      up += u / n;
      dn += w / n;
    } else {
      up = (up * (n - 1) + u) / n;
      dn = (dn * (n - 1) + w) / n;
    }
    if (i >= n) out[i] = dn === 0 ? 100 : 100 - 100 / (1 + up / dn);
  }
  return out;
}

/** RSI 30 or less red, through orange, yellow, green and blue, to violet at 70 or more. */
export const rainbowColor = (r: number): string => {
  if (!Number.isFinite(r)) return "#787B86";
  const f = Math.max(0, Math.min(1, (r - 30) / 40));
  return `hsl(${Math.round(f * 280)} 85% 55%)`;
};

export function styleCandles<T extends K>(bars: readonly T[], style: CandleStyle): Bar[] {
  const ks = style === "heikin" ? heikinAshi(bars) : bars;
  const r = style === "rainbow" ? rsi(bars.map((k) => k.c)) : null;
  return ks.map((k, i) => {
    const b: Bar = { time: (k.t / 1000) as UTCTimestamp, open: k.o, high: k.h, low: k.l, close: k.c };
    if (r) {
      const col = rainbowColor(r[i]);
      b.color = col;
      b.wickColor = col;
      b.borderColor = col;
    }
    return b;
  });
}
