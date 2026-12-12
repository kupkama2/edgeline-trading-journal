/**
 * Market Read, the owner's TradingView table, worked out from candles.
 *
 * Written from market_read_v5.pine (`f_core()` and the horizons line), part
 * for part, so a tile here can be held against the same tile on TradingView.
 * Price only: EMAs 13 / 25 / 32, structure, RSI and ADX. The weights were
 * never tested beyond Bitcoin, so the number is a summary, not a probability.
 *
 * Pure: bars in, numbers out.
 */
import { ema, type Bar } from "./indicators";

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Wilder's average, seeded with the plain average of the first `len` values that exist, as Pine's `ta.rma`. */
function rma(values: number[], len: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  let seed = 0;
  let seen = 0;
  let v = NaN;
  for (let i = 0; i < values.length; i++) {
    const x = values[i];
    if (Number.isNaN(x)) continue;
    if (seen < len) {
      seed += x;
      seen++;
      if (seen === len) {
        v = seed / len;
        out[i] = v;
      }
      continue;
    }
    v = (v * (len - 1) + x) / len;
    out[i] = v;
  }
  return out;
}

export interface TfRead {
  /** -100 fully short to +100 fully long. */
  score: number;
  /** 1 trend, -1 range, 0 weak. */
  reg: 1 | -1 | 0;
  adx: number;
  rsi: number;
  /** Structure: 1 after a close over the last swing high, -1 after a close under the last swing low. */
  st: 1 | -1 | 0;
  /** Width of the band in typical candles. */
  width: number;
  /** Where price sits between the 50-bar high and low, 0 to 1. */
  rpos: number;
  /** RSI divergence at a swing within the last 15 bars: 1 bullish, -1 bearish. */
  dv: 1 | -1 | 0;
  /** Change of the score over the last 10 bars. */
  dScore: number;
  /** How many of the five parts point the same way, signed. */
  agree: number;
  /** The small marks under a tile, as on TradingView. */
  marks: string;
  /** The score over the last bars, oldest first, the newest last: up to 100 of them. */
  history: number[];
  /** The prices the reading rests on, so they can be drawn: the three averages, the last swing high and low, the 50-bar range. */
  track: { e13: number; e25: number; e32: number; swingHigh: number | null; swingLow: number | null; rangeHigh: number; rangeLow: number };
}

/** Fewer bars than this and the averages have not settled: no reading. */
export const READ_MIN_BARS = 80;

/** One timeframe's reading at its newest bar, or null when there are too few bars. */
export function readTimeframe(bars: Bar[]): TfRead | null {
  const n = bars.length;
  if (n < READ_MIN_BARS) return null;
  const close = bars.map((k) => k.c);
  const e13 = ema(close, 13);
  const e25 = ema(close, 25);
  const e32 = ema(close, 32);

  const tr: number[] = [];
  const up: number[] = [];
  const dn: number[] = [];
  const gain: number[] = [];
  const loss: number[] = [];
  for (let i = 0; i < n; i++) {
    const k = bars[i];
    if (i === 0) {
      tr.push(k.h - k.l);
      up.push(NaN);
      dn.push(NaN);
      gain.push(NaN);
      loss.push(NaN);
      continue;
    }
    const p = bars[i - 1];
    tr.push(Math.max(k.h - k.l, Math.abs(k.h - p.c), Math.abs(k.l - p.c)));
    const u = k.h - p.h;
    const d = p.l - k.l;
    up.push(u > d && u > 0 ? u : 0);
    dn.push(d > u && d > 0 ? d : 0);
    const ch = k.c - p.c;
    gain.push(Math.max(ch, 0));
    loss.push(Math.max(-ch, 0));
  }
  const atr = rma(tr, 14);
  const ag = rma(gain, 14);
  const al = rma(loss, 14);
  const rsi = ag.map((g, i) => (Number.isNaN(g) ? NaN : al[i] === 0 ? 100 : g === 0 ? 0 : 100 - 100 / (1 + g / al[i])));
  const pUp = rma(up, 14);
  const pDn = rma(dn, 14);
  const dx = pUp.map((u, i) => {
    if (Number.isNaN(u) || Number.isNaN(atr[i]) || !(atr[i] > 0)) return NaN;
    const plus = (100 * u) / atr[i];
    const minus = (100 * pDn[i]) / atr[i];
    const sum = plus + minus;
    return Math.abs(plus - minus) / (sum === 0 ? 1 : sum);
  });
  const adx = rma(dx, 14).map((v) => 100 * v);

  // Swings confirmed five bars later; structure and divergence follow them.
  const P = 5;
  let lastH = NaN;
  let lastL = NaN;
  let st: 1 | -1 | 0 = 0;
  let pLp = NaN;
  let pLr = NaN;
  let pHp = NaN;
  let pHr = NaN;
  let dvBar = -1;
  let dvDir: 1 | -1 | 0 = 0;
  const score = new Array<number>(n).fill(NaN);
  const parts = { ord: 0, pos: 0, st: 0, rsi: 0, mom: 0 };
  for (let i = 0; i < n; i++) {
    const c = i - P;
    if (c >= P) {
      let isH = true;
      let isL = true;
      for (let j = c - P; j <= c + P; j++) {
        if (j === c) continue;
        // Pine's pivots: nothing higher before, nothing as high after (and the mirror for lows).
        if (j < c ? bars[j].h > bars[c].h : bars[j].h >= bars[c].h) isH = false;
        if (j < c ? bars[j].l < bars[c].l : bars[j].l <= bars[c].l) isL = false;
      }
      const r5 = rsi[c];
      if (isL) {
        const pl = bars[c].l;
        if (!Number.isNaN(pLp) && pl < pLp && r5 > pLr) {
          dvDir = 1;
          dvBar = i;
        }
        pLp = pl;
        pLr = r5;
        lastL = pl;
      }
      if (isH) {
        const ph = bars[c].h;
        if (!Number.isNaN(pHp) && ph > pHp && r5 < pHr) {
          dvDir = -1;
          dvBar = i;
        }
        pHp = ph;
        pHr = r5;
        lastH = ph;
      }
    }
    if (!Number.isNaN(lastH) && close[i] > lastH) st = 1;
    if (!Number.isNaN(lastL) && close[i] < lastL) st = -1;
    if (i < 36 || !(atr[i] > 0) || Number.isNaN(rsi[i])) continue;
    const ord = e13[i] > e25[i] && e25[i] > e32[i] ? 1 : e13[i] < e25[i] && e25[i] < e32[i] ? -1 : 0;
    const gap = (e13[i] - e32[i]) / atr[i];
    const cOrd = ord !== 0 ? ord * (0.5 + 0.5 * Math.min(1, Math.abs(gap))) : clamp(gap, -0.5, 0.5);
    const cPos = clamp((close[i] - e13[i]) / atr[i], -1, 1);
    const cRsi = clamp((rsi[i] - 50) / 20, -1, 1);
    const cMom = clamp((e13[i] - e13[i - 5]) / atr[i], -1, 1);
    score[i] = 30 * cOrd + 20 * cPos + 20 * st + 15 * cRsi + 15 * cMom;
    if (i === n - 1) Object.assign(parts, { ord: cOrd, pos: cPos, st, rsi: cRsi, mom: cMom });
  }
  const i = n - 1;
  if (Number.isNaN(score[i]) || Number.isNaN(adx[i])) return null;

  let path = 0;
  for (let j = i - 19; j <= i; j++) path += Math.abs(close[j] - close[j - 1]);
  const er = path > 0 ? Math.abs(close[i] - close[i - 20]) / path : 0;
  const trendy = 0.5 * clamp((adx[i] - 15) / 15, 0, 1) + 0.5 * clamp((er - 0.1) / 0.3, 0, 1);
  const reg = trendy > 0.6 ? 1 : trendy < 0.35 ? -1 : 0;
  const width = Math.abs(e13[i] - e32[i]) / atr[i];
  let hi = -Infinity;
  let lo = Infinity;
  for (let j = i - 49; j <= i; j++) {
    hi = Math.max(hi, bars[j].h);
    lo = Math.min(lo, bars[j].l);
  }
  const rpos = hi > lo ? (close[i] - lo) / (hi - lo) : 0.5;
  const dv = dvBar >= 0 && i - dvBar <= 15 ? dvDir : 0;
  const before = score[i - 10];
  const dScore = Number.isNaN(before) ? 0 : score[i] - before;
  const list = [parts.ord, parts.pos, parts.st, parts.rsi, parts.mom];
  const nUp = list.filter((v) => v > 0.2).length;
  const nDn = list.filter((v) => v < -0.2).length;
  const marks =
    (dScore >= 40 ? "↑" : dScore <= -40 ? "↓" : "") +
    (width > 1.5 ? "✕" : width < 0.35 ? "◇" : "") +
    (dv === 1 ? "⤴" : dv === -1 ? "⤵" : "") +
    (reg === -1 && rpos > 0.8 ? "⊤" : reg === -1 && rpos < 0.2 ? "⊥" : "");
  return { score: score[i], reg, adx: adx[i], rsi: rsi[i], st, width, rpos, dv, dScore, agree: nUp >= nDn ? nUp : -nDn, marks, history: score.slice(-100).filter((v) => !Number.isNaN(v)), track: { e13: e13[i], e25: e25[i], e32: e32[i], swingHigh: Number.isNaN(lastH) ? null : lastH, swingLow: Number.isNaN(lastL) ? null : lastL, rangeHigh: hi, rangeLow: lo } };
}

/** The arrow for a score, as on the TradingView tiles. */
export const readArrow = (s: number) => (s >= 50 ? "▲" : s >= 15 ? "↗" : s <= -50 ? "▼" : s <= -15 ? "↘" : "→");

export type Turn = "turning up" | "turning down" | "bounce against the trend" | "dip in an uptrend" | "all up" | "all down" | "mixed";

export interface Horizons {
  /** 15m and 1h. */
  scalp: number;
  /** 1h and 4h. */
  intraday: number;
  /** 4h and 1D. */
  swing: number;
  turn: Turn;
}

/** Scalp, Intraday and Swing: each two timeframes, the higher one counting 60%. Null until all four readings exist. */
export function horizons(m15: TfRead | null, h1: TfRead | null, h4: TfRead | null, d1: TfRead | null): Horizons | null {
  if (!m15 || !h1 || !h4 || !d1) return null;
  const scalp = 0.4 * m15.score + 0.6 * h1.score;
  const intraday = 0.4 * h1.score + 0.6 * h4.score;
  const swing = 0.4 * h4.score + 0.6 * d1.score;
  const turn: Turn =
    scalp >= 35 && intraday >= 15 && swing <= -15
      ? "turning up"
      : scalp <= -35 && intraday <= -15 && swing >= 15
        ? "turning down"
        : scalp >= 35 && swing <= -15
          ? "bounce against the trend"
          : scalp <= -35 && swing >= 15
            ? "dip in an uptrend"
            : scalp >= 15 && intraday >= 15 && swing >= 15
              ? "all up"
              : scalp <= -15 && intraday <= -15 && swing <= -15
                ? "all down"
                : "mixed";
  return { scalp, intraday, swing, turn };
}

/** Day bars folded into weeks that start on Monday (UTC), the last one still forming: for the 1W tile, which no feed serves. */
export function weeklyBars(daily: Bar[]): Bar[] {
  const WEEK = 7 * 86_400_000;
  // 1 Jan 1970 was a Thursday: the Monday of that week is three days earlier.
  const monday = (t: number) => Math.floor((t + 3 * 86_400_000) / WEEK) * WEEK - 3 * 86_400_000;
  const out: Bar[] = [];
  for (const k of daily) {
    const t = monday(k.t);
    const w = out[out.length - 1];
    if (w && w.t === t) {
      w.h = Math.max(w.h, k.h);
      w.l = Math.min(w.l, k.l);
      w.c = k.c;
    } else out.push({ t, o: k.o, h: k.h, l: k.l, c: k.c });
  }
  return out;
}
