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
