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
