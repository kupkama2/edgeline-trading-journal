/**
 * Haven compression (Pierre's rule 6), worked out from candles.
 *
 * Written from haven_trend_band.pine. A compression is the stretch where the
 * 100, 200 and 300 averages have come together and gone flat with price in
 * among them; it ends when a candle closes beyond all three with the whole
 * 13 / 25 / 32 band beyond them too. The thresholds are the Pine's defaults,
 * which were guesses, and the backtest found no edge in the exits alone.
 *
 * Left out: the Pine's second way in ("trend lost and the 100 crossed"),
 * which hangs on the lower timeframe's EMA200.
 */
import { ema, type Bar } from "./indicators";

const SPREAD = 3; // the three averages within this many typical candles
const FLAT_BARS = 20;
const FLAT = 1.5; // each average moved less than this many typical candles over FLAT_BARS
const BACK_IN = 3; // a close outside that is back inside within this many candles is a fake break

function sma(values: number[], len: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= len) sum -= values[i - len];
    if (i >= len - 1) out[i] = sum / len;
  }
  return out;
}

export interface CompressionMark {
  t: number;
  /** Out of the compression for good, or out and straight back in. */
  kind: "exit" | "fake";
  /** The side price left on. */
  dir: 1 | -1;
}

export interface Compression {
  /** The times of the bars inside a compression. */
  times: number[];
  marks: CompressionMark[];
}

/** Needs 300 bars before it can say anything: with fewer it returns nothing. */
export function compression(bars: Bar[]): Compression {
  const out: Compression = { times: [], marks: [] };
  const n = bars.length;
  if (n < 300 + FLAT_BARS) return out;
  const close = bars.map((k) => k.c);
  const e13 = ema(close, 13);
  const e25 = ema(close, 25);
  const e32 = ema(close, 32);
  const s100 = sma(close, 100);
  const e200 = ema(close, 200);
  const s300 = sma(close, 300);
  // Wilder's average of the true range over 50 bars, as Pine's ta.atr(50).
  const atr = new Array<number>(n).fill(NaN);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const k = bars[i];
    const tr = i === 0 ? k.h - k.l : Math.max(k.h - k.l, Math.abs(k.h - bars[i - 1].c), Math.abs(k.l - bars[i - 1].c));
    if (i < 50) {
      acc += tr;
      if (i === 49) atr[i] = acc / 50;
    } else atr[i] = (atr[i - 1] * 49 + tr) / 50;
  }
  let comp = false;
  let outSide: 1 | -1 | 0 = 0;
  let outBar = -1;
  for (let i = 299 + FLAT_BARS; i < n; i++) {
    const k = bars[i];
    const a = atr[i];
    if (!(a > 0)) continue;
    const cTop = Math.max(s100[i], e200[i], s300[i]);
    const cBot = Math.min(s100[i], e200[i], s300[i]);
    const top = Math.max(e13[i], e25[i], e32[i]);
    const bot = Math.min(e13[i], e25[i], e32[i]);
    if (!comp) {
      const moved = (s: number[]) => Math.abs(s[i] - s[i - FLAT_BARS]) / a;
      const flat = moved(s100) <= FLAT && moved(e200) <= FLAT && moved(s300) <= FLAT;
      const touching = k.l <= cTop && k.h >= cBot;
      const bandOutside = bot > cTop || top < cBot;
      if ((cTop - cBot) / a <= SPREAD && flat && touching && !bandOutside) {
        comp = true;
        outSide = 0;
        out.times.push(k.t);
      }
      continue;
    }
    if (k.c > cTop && bot > cTop) {
      comp = false;
      out.marks.push({ t: k.t, kind: "exit", dir: 1 });
      continue;
    }
    if (k.c < cBot && top < cBot) {
      comp = false;
      out.marks.push({ t: k.t, kind: "exit", dir: -1 });
      continue;
    }
    out.times.push(k.t);
    if (outSide === 0) {
      if (k.c > cTop || k.c < cBot) {
        outSide = k.c > cTop ? 1 : -1;
        outBar = i;
      }
    } else {
      const backIn = k.c <= cTop && k.c >= cBot;
      if (backIn && i - outBar <= BACK_IN) out.marks.push({ t: k.t, kind: "fake", dir: outSide });
      if (backIn || i - outBar > BACK_IN) outSide = 0;
    }
  }
  return out;
}
