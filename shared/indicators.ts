/**
 * The owner's TradingView indicators, worked out from candles so the
 * terminal's chart can draw them: Pine does not run outside TradingView.
 *
 * Pure on purpose: bars in, numbers out, so each can be checked against the
 * Pine it was written from without a chart in the way.
 */
export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

/** An exponential average seeded with the plain average of its first `len` values, as Pine's `ta.ema`; NaN before that. */
export function ema(values: number[], len: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  if (len < 1 || values.length < len) return out;
  let v = 0;
  for (let i = 0; i < len; i++) v += values[i];
  v /= len;
  out[len - 1] = v;
  const a = 2 / (len + 1);
  for (let i = len; i < values.length; i++) {
    v = values[i] * a + v * (1 - a);
    out[i] = v;
  }
  return out;
}

export interface BandPoint {
  t: number;
  e13: number;
  e25: number;
  e32: number;
  /** 13 over 25 over 32 is up, the reverse is down, anything else is choppy. */
  dir: 1 | -1 | 0;
}

/** The trend band (Trend Indicator): EMAs 13, 25 and 32 of the close, from the first bar all three exist. */
export function trendBand(bars: Bar[]): BandPoint[] {
  const close = bars.map((k) => k.c);
  const a = ema(close, 13);
  const b = ema(close, 25);
  const c = ema(close, 32);
  const out: BandPoint[] = [];
  for (let i = 31; i < bars.length; i++) {
    out.push({ t: bars[i].t, e13: a[i], e25: b[i], e32: c[i], dir: a[i] > b[i] && b[i] > c[i] ? 1 : a[i] < b[i] && b[i] < c[i] ? -1 : 0 });
  }
  return out;
}

export interface BandSignal {
  t: number;
  /** A flip of the trend, a pullback to the 13 that held, or a touch of the 13 that closed on the wrong side. */
  kind: "flip" | "held" | "touch";
  /** The trend it belongs to. */
  dir: 1 | -1;
}

/**
 * The Trend Indicator's marks on the band: ▲▼ where the trend flips, ● where a
 * pullback to the 13 held, ○ where price touched the 13 and closed beyond it.
 *
 * The trend carries through choppy stretches until the averages stack the
 * other way. One dot per pullback: the next is allowed only after price has
 * made a new high (or low) past the run's extreme at the last dot.
 */
export function bandSignals(bars: Bar[]): BandSignal[] {
  const band = trendBand(bars);
  const out: BandSignal[] = [];
  let tr: 1 | -1 | 0 = 0;
  let runExt = NaN;
  let dotExt = NaN;
  let armed = true;
  let inPb = false;
  for (let j = 0; j < band.length; j++) {
    const p = band[j];
    const k = bars[j + 31];
    const was = tr;
    if (p.dir !== 0) tr = p.dir;
    if (tr === 0) continue;
    const flipped = was !== 0 && tr !== was;
    if (flipped || was === 0) {
      runExt = tr === 1 ? k.h : k.l;
      dotExt = NaN;
      armed = true;
      inPb = false;
      if (flipped) out.push({ t: p.t, kind: "flip", dir: tr });
    } else {
      runExt = tr === 1 ? Math.max(runExt, k.h) : Math.min(runExt, k.l);
    }
    if (!armed && !Number.isNaN(dotExt) && (tr === 1 ? k.h > dotExt : k.l < dotExt)) armed = true;
    const touch = p.dir !== 0 && armed && !flipped && (p.dir === 1 ? k.l <= p.e13 : k.h >= p.e13);
    const held = p.dir !== 0 && armed && !flipped && (p.dir === 1 ? k.c > p.e13 : k.c < p.e13) && (touch || inPb);
    if (touch && !held && !inPb) {
      inPb = true;
      out.push({ t: p.t, kind: "touch", dir: p.dir as 1 | -1 });
    }
    if (p.dir === 0) inPb = false;
    if (held) {
      armed = false;
      inPb = false;
      dotExt = runExt;
      out.push({ t: p.t, kind: "held", dir: p.dir as 1 | -1 });
    }
  }
  return out;
}

export interface AtrLevels {
  /** The average daily range over the finished days. */
  atr: number;
  /** Today's low plus one average range. */
  hi: number;
  /** Today's high minus one average range. */
  lo: number;
  reachedHi: boolean;
  reachedLo: boolean;
}

/**
 * How far price normally travels today (Structure MAs' "ATR hi / ATR lo").
 *
 * `daily` is day bars, oldest first, the last one today's and still forming.
 * The average is Wilder's, as Pine's `ta.atr`, over the finished days only,
 * so the lines move with today's high and low and not with today's range.
 */
export function dailyAtrLevels(daily: Bar[], len = 14): AtrLevels | null {
  if (daily.length < len + 2) return null;
  const done = daily.slice(0, -1);
  const today = daily[daily.length - 1];
  const tr = done.map((k, i) => (i === 0 ? k.h - k.l : Math.max(k.h - k.l, Math.abs(k.h - done[i - 1].c), Math.abs(k.l - done[i - 1].c))));
  let atr = 0;
  for (let i = 0; i < len; i++) atr += tr[i];
  atr /= len;
  for (let i = len; i < tr.length; i++) atr = (atr * (len - 1) + tr[i]) / len;
  if (!(atr > 0)) return null;
  const hi = today.l + atr;
  const lo = today.h - atr;
  return { atr, hi, lo, reachedHi: today.h >= hi, reachedLo: today.l <= lo };
}

/* ───────────────────────── Structure MAs ───────────────────────── */

/** A plain moving average, as Pine's `ta.sma`; NaN until `len` values exist. */
export function sma(values: number[], len: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= len) sum -= values[i - len];
    if (i >= len - 1) out[i] = sum / len;
  }
  return out;
}

/** Wilder's smoothing (SMMA / RMA) seeded with the plain average, as Structure MAs' `f_smma`. SMMA 99 is the owner's "200". */
export function smma(values: number[], len: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  if (values.length < len) return out;
  let v = 0;
  for (let i = 0; i < len; i++) v += values[i];
  v /= len;
  out[len - 1] = v;
  for (let i = len; i < values.length; i++) {
    v = (v * (len - 1) + values[i]) / len;
    out[i] = v;
  }
  return out;
}

export interface StructurePoint {
  t: number;
  ma100: number;
  ma200: number;
  ma300: number;
  /** The 200 of the 4h chart as it stood when this bar closed; NaN when not shown. */
  h4: number;
}

/**
 * The 4h 200 stepped onto the chart's bars: each bar takes the value of the
 * last 4h bar that had closed by the end of it, as `request.security` without
 * look-ahead does. The 4h bar still forming counts only for the newest bars.
 */
export function stepOnto(bars: Bar[], barMs: number, h4: { t: number; v: number }[], h4Ms = 4 * 3600_000): number[] {
  const out = new Array<number>(bars.length).fill(NaN);
  let j = -1;
  for (let i = 0; i < bars.length; i++) {
    const end = bars[i].t + barMs;
    while (j + 1 < h4.length && h4[j + 1].t + h4Ms <= end) j++;
    out[i] = j >= 0 ? h4[j].v : NaN;
  }
  // The live 4h bar: the newest chart bars inside it read its value as it is now.
  const live = h4[h4.length - 1];
  if (live && live.t + h4Ms > Date.now()) for (let i = bars.length - 1; i >= 0 && bars[i].t >= live.t; i--) out[i] = live.v;
  return out;
}

/** The 4h chart's 200 (SMMA 99 of the close), one point per 4h bar. */
export function h4Structure(h4bars: Bar[]): { t: number; v: number }[] {
  const s = smma(h4bars.map((k) => k.c), 99);
  return h4bars.map((k, i) => ({ t: k.t, v: s[i] })).filter((p) => Number.isFinite(p.v));
}

/** Structure MAs: the 100 and 300 plain averages, the "200" (SMMA 99) and the 4h 200. Lines only. */
export function structureMAs(bars: Bar[], h4: number[] | null): StructurePoint[] {
  const close = bars.map((k) => k.c);
  const a = sma(close, 100);
  const b = smma(close, 99);
  const c = sma(close, 300);
  return bars.map((k, i) => ({ t: k.t, ma100: a[i], ma200: b[i], ma300: c[i], h4: h4 ? h4[i] : NaN }));
}

/* ───────────────────────── Volume profile ───────────────────────── */

export interface Profile {
  /** Bottom of the lowest row. */
  lo: number;
  /** Height of one row. */
  step: number;
  /** Volume per row, lowest first. */
  rows: number[];
  poc: number;
  vah: number;
  val: number;
  /** Rows inside the value area, inclusive. */
  vaFrom: number;
  vaTo: number;
}

/**
 * Volume at price over `bars`: each bar's volume spread evenly over the rows
 * its range covers. Bars without volume (the delayed futures) count one each,
 * which makes it time at price. The value area grows from the POC row, a row
 * at a time to the side with more volume, until it holds `va` of the total.
 */
export function volumeProfile(bars: (Bar & { v?: number })[], rowCount = 60, va = 0.7): Profile | null {
  if (!bars.length) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const k of bars) {
    lo = Math.min(lo, k.l);
    hi = Math.max(hi, k.h);
  }
  if (!(hi > lo)) return null;
  const step = (hi - lo) / rowCount;
  const rows = new Array<number>(rowCount).fill(0);
  for (const k of bars) {
    const vol = k.v != null && Number.isFinite(k.v) ? k.v : 1;
    const a = Math.min(rowCount - 1, Math.floor((k.l - lo) / step));
    const b = Math.min(rowCount - 1, Math.floor((k.h - lo) / step));
    const each = vol / (b - a + 1);
    for (let r = a; r <= b; r++) rows[r] += each;
  }
  let p = 0;
  for (let r = 1; r < rowCount; r++) if (rows[r] > rows[p]) p = r;
  const total = rows.reduce((s, x) => s + x, 0);
  let from = p;
  let to = p;
  let got = rows[p];
  while (got < total * va && (from > 0 || to < rowCount - 1)) {
    const below = from > 0 ? rows[from - 1] : -1;
    const above = to < rowCount - 1 ? rows[to + 1] : -1;
    if (above >= below) got += rows[++to];
    else got += rows[--from];
  }
  return { lo, step, rows, poc: lo + (p + 0.5) * step, vah: lo + (to + 1) * step, val: lo + from * step, vaFrom: from, vaTo: to };
}

/* ───────────────────────── Daily levels ───────────────────────── */

export interface DailyLevel {
  price: number;
  name: string;
  kind: "open" | "pdva" | "pdx";
  /** When it came to be, ms: the open of its day, week or month; yesterday's levels from today's open. */
  from: number;
}

const DAY = 86_400_000;
const utcDay = (t: number) => Math.floor(t / DAY) * DAY;
/** Monday 00:00 UTC of the week holding `t`. */
const utcWeek = (t: number) => {
  const d = utcDay(t);
  const dow = (new Date(d).getUTCDay() + 6) % 7;
  return d - dow * DAY;
};
const utcMonth = (t: number) => {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};

/**
 * The Daily levels indicator's own part, worked out from candles rather than
 * read from the CC sheet: the day, week and month opens (UTC, as crypto
 * charts keep them) from day bars, and yesterday's value area (VAH, POC,
 * VAL) plus its high, low and middle from intraday bars (5-minute ones on the Terminal).
 */
export function dailyLevels(daily: Bar[], intraday: (Bar & { v?: number })[], now = Date.now()): DailyLevel[] {
  const out: DailyLevel[] = [];
  const dayT = utcDay(now);
  const open = (from: number, name: string) => {
    const k = daily.find((d) => d.t >= from);
    if (k) out.push({ price: k.o, name, kind: "open", from });
  };
  open(dayT, "dOpen");
  open(utcWeek(now), "wOpen");
  open(utcMonth(now), "mOpen");
  const yday = intraday.filter((k) => k.t >= dayT - DAY && k.t < dayT);
  // A day with most of its bars missing gives a value area that means nothing.
  if (yday.length >= 12) {
    // 200 rows: fine enough that the POC sits where the volume was, not on a coarse row centre.
    const p = volumeProfile(yday, 200, 0.7);
    if (p) {
      out.push({ price: p.vah, name: "pdVAH", kind: "pdva", from: dayT }, { price: p.poc, name: "pdPOC", kind: "pdva", from: dayT }, { price: p.val, name: "pdVAL", kind: "pdva", from: dayT });
      const h = Math.max(...yday.map((k) => k.h));
      const l = Math.min(...yday.map((k) => k.l));
      out.push({ price: h, name: "pdHigh", kind: "pdx", from: dayT }, { price: l, name: "pdLow", kind: "pdx", from: dayT }, { price: (h + l) / 2, name: "pdEQ", kind: "pdx", from: dayT });
    }
  }
  return out;
}

/* ───────────────────────── VWAP ───────────────────────── */

/**
 * The session VWAP, as his TradingView VWAP (anchor "Session", source hlc3):
 * volume-weighted typical price from the first bar of each UTC day. Bars
 * without volume (the delayed futures) weigh one each.
 */
export type VwapFrom = "day" | "week" | "month";
/** The period a bar's VWAP belongs to: the UTC day, the week from Monday, or the calendar month. */
const vwapPeriod = (t: number, from: VwapFrom): number => {
  const d = Math.floor(t / 86_400_000);
  if (from === "week") return Math.floor((d + 3) / 7);
  if (from === "month") {
    const x = new Date(t);
    return x.getUTCFullYear() * 12 + x.getUTCMonth();
  }
  return d;
};
/** The bar length up to which each VWAP is drawn: shorter than its own period. */
export const VWAP_MAX_BAR: Record<VwapFrom, number> = { day: 86_400_000 - 1, week: 86_400_000, month: 86_400_000 };

export function sessionVwap(bars: (Bar & { v?: number })[], from: VwapFrom = "day"): number[] {
  const out = new Array<number>(bars.length).fill(NaN);
  let day = -1;
  let pv = 0;
  let vol = 0;
  for (let i = 0; i < bars.length; i++) {
    const k = bars[i];
    const d = vwapPeriod(k.t, from);
    if (d !== day) {
      day = d;
      pv = 0;
      vol = 0;
    }
    const w = k.v != null && Number.isFinite(k.v) && k.v > 0 ? k.v : k.v === 0 ? 0 : 1;
    pv += ((k.h + k.l + k.c) / 3) * w;
    vol += w;
    out[i] = vol > 0 ? pv / vol : (k.h + k.l + k.c) / 3;
  }
  return out;
}

/**
 * The last bar's VWAP alone, for a tick: summed from where its day, week or month starts, in the order
 * `sessionVwap` sums it, so it is the same number to the last digit.
 */
export function sessionVwapLast(bars: (Bar & { v?: number })[], from: VwapFrom = "day"): number {
  const n = bars.length;
  if (!n) return NaN;
  const period = vwapPeriod(bars[n - 1].t, from);
  let start = n - 1;
  while (start > 0 && vwapPeriod(bars[start - 1].t, from) === period) start--;
  let pv = 0;
  let vol = 0;
  for (let i = start; i < n; i++) {
    const k = bars[i];
    const w = k.v != null && Number.isFinite(k.v) && k.v > 0 ? k.v : k.v === 0 ? 0 : 1;
    pv += ((k.h + k.l + k.c) / 3) * w;
    vol += w;
  }
  const last = bars[n - 1];
  return vol > 0 ? pv / vol : (last.h + last.l + last.c) / 3;
}

/* ───────────────────────── The common studies ───────────────────────── */

/** Wilder's RSI, as Pine's `ta.rsi`; NaN until there are `len` changes. */
export function rsi(values: number[], len = 14): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  if (values.length <= len) return out;
  const change = values.slice(1).map((v, i) => v - values[i]);
  const up = smma(change.map((d) => Math.max(d, 0)), len);
  const down = smma(change.map((d) => Math.max(-d, 0)), len);
  for (let i = len - 1; i < change.length; i++) out[i + 1] = down[i] === 0 ? (up[i] === 0 ? 50 : 100) : 100 - 100 / (1 + up[i] / down[i]);
  return out;
}

/** MACD, its signal and the gap between them, as Pine's `ta.macd`. */
export function macd(values: number[], fast = 12, slow = 26, signal = 9): { macd: number[]; signal: number[]; hist: number[] } {
  const [f, s] = [ema(values, fast), ema(values, slow)];
  const line = values.map((_, i) => f[i] - s[i]);
  const from = slow - 1;
  const sig = new Array<number>(Math.min(from, values.length)).fill(NaN).concat(ema(line.slice(from), signal));
  return { macd: line, signal: sig, hist: line.map((v, i) => v - sig[i]) };
}

/** Bollinger bands: the plain average and `k` standard deviations either side, as Pine's `ta.bb`. */
export function bollinger(values: number[], len = 20, k = 2): { mid: number[]; up: number[]; low: number[] } {
  const mid = sma(values, len);
  const dev = mid.map((m, i) => {
    if (!Number.isFinite(m)) return NaN;
    let sum = 0;
    for (let j = i - len + 1; j <= i; j++) sum += (values[j] - m) ** 2;
    return Math.sqrt(sum / len) * k;
  });
  return { mid, up: mid.map((m, i) => m + dev[i]), low: mid.map((m, i) => m - dev[i]) };
}

/** The slow stochastic: where the close sits in the last `len` bars' range, averaged over 3 (%K), and that again over 3 (%D). */
export function stochastic(bars: Bar[], len = 14, smooth = 3, d = 3): { k: number[]; d: number[] } {
  const raw = bars.map((b, i) => {
    if (i < len - 1) return NaN;
    let [lo, hi] = [Infinity, -Infinity];
    for (let j = i - len + 1; j <= i; j++) [lo, hi] = [Math.min(lo, bars[j].l), Math.max(hi, bars[j].h)];
    return hi === lo ? 50 : ((b.c - lo) / (hi - lo)) * 100;
  });
  const over = (xs: number[], from: number, n: number) => new Array<number>(Math.min(from, xs.length)).fill(NaN).concat(sma(xs.slice(from), n));
  const k = over(raw, len - 1, smooth);
  return { k, d: over(k, len + smooth - 2, d) };
}
