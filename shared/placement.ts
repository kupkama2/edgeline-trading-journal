/**
 * A closed trade played again on the candles: what the plan alone would have
 * done, how far price went each way, what a tighter or wider stop would have
 * made, and where the entry sat against the day before it. Worked out once a
 * trade and kept on it (`replay`), so the Stats page reads placement from the
 * whole record without asking any venue.
 *
 * Everything is in R of the trade's own first stop. A bar that touches both
 * the stop and the target counts as the stop: the cautious reading.
 */
import type { Candle } from "./binance";

export const REPLAY_VERSION = 2;
/** Stop distances tried, as multiples of the trade's own. */
export const STOP_WIDTHS = [0.5, 0.75, 1, 1.5, 2] as const;

/** Reaches, in R, at which the stop is tried moved to the entry. */
export const BREAKEVEN_AT = [1, 1.5, 2] as const;

export interface ReplayFacts {
  v: number;
  /** Seconds a bar: 300 is the five-minute replay; coarser when that was all a venue kept. */
  bar: number;
  /** The plan left alone: target first, stop first, or neither by the end of the window. */
  how: "target" | "stop" | "open";
  /** The planned reward in R (2 when the trade had no usable target). */
  T: number;
  /** What the plan left alone made, in R. */
  held: number;
  /** Best reach and worst dip before the plan resolved, in R. */
  mfe: number;
  mae: number;
  /** Minutes from entry to the plan's stop or target. */
  mins: number;
  /** The result at each stop width, same entry, target price and money risked: in the order of STOP_WIDTHS. */
  w: number[];
  /** The result with the stop moved to the entry once price had reached each of BREAKEVEN_AT. */
  be: number[];
  /** After a stop-out: the best reach in what the window had left, in R. Null when not stopped. */
  after: number | null;
  /** How far price had run the trade's way over the day before the entry, in percent. */
  run24: number | null;
  /** Where the entry sat in the prior day's range: 0 buys the low or sells the high, 1 the reverse. */
  pos: number | null;
  /** Whether the stop was beyond the prior day's extreme. */
  swing: boolean | null;
}

export interface ReplayTrade {
  direction: string;
  entryPrice: number;
  initialStop: number | null;
  initialTarget: number | null;
  entryTime: string;
}

/** The candles a replay wants: a day before the entry, and on from it. */
export const REPLAY_BEFORE_MS = 24 * 3600_000;

export function replayTrade(t: ReplayTrade, candles: Candle[], barSec: number): ReplayFacts | null {
  const e = t.entryPrice;
  const s = t.initialStop;
  const d = t.direction === "short" ? -1 : 1;
  const t0 = Date.parse(t.entryTime);
  if (!(e > 0) || s == null || !(s > 0) || s === e || !Number.isFinite(t0)) return null;
  const rk = Math.abs(e - s);
  const barMs = barSec * 1000;
  const pre = candles.filter((k) => k.t + barMs <= t0);
  // From the first whole bar after the entry: the entry's own bar holds prices from before it.
  const c = candles.filter((k) => k.t >= t0);
  if (c.length < 3) return null;
  const fav = (k: Candle) => (d === 1 ? k.h - e : e - k.l) / rk;
  const adv = (k: Candle) => (d === 1 ? e - k.l : k.h - e) / rk;
  const planned = t.initialTarget != null ? ((t.initialTarget - e) * d) / rk : NaN;
  const T = planned > 0 && planned < 30 ? planned : 2;
  const last = ((c[c.length - 1].c - e) * d) / rk;

  let how: ReplayFacts["how"] = "open";
  let mfe = 0;
  let mae = 0;
  let end = c.length - 1;
  for (let i = 0; i < c.length; i++) {
    if (adv(c[i]) >= 1) {
      how = "stop";
      mae = 1;
      end = i;
      break;
    }
    mae = Math.max(mae, adv(c[i]));
    if (fav(c[i]) >= T) {
      how = "target";
      mfe = T;
      end = i;
      break;
    }
    mfe = Math.max(mfe, fav(c[i]));
  }
  const w = STOP_WIDTHS.map((x) => {
    for (const k of c) {
      if (adv(k) >= x) return -1;
      if (fav(k) >= T) return T / x;
    }
    return Math.max(-1, last / x);
  });
  // The stop goes to the entry from the bar after the one that reached the mark: inside a bar the order is unknown.
  const be = BREAKEVEN_AT.map((x) => {
    let armed = false;
    for (const k of c) {
      if (adv(k) >= (armed ? 0 : 1)) return armed ? 0 : -1;
      if (fav(k) >= T) return T;
      if (fav(k) >= x) armed = true;
    }
    return Math.max(armed ? 0 : -1, last);
  });
  let after: number | null = null;
  if (how === "stop") {
    after = 0;
    for (let i = end + 1; i < c.length; i++) after = Math.max(after, fav(c[i]));
  }
  let run24: number | null = null;
  let pos: number | null = null;
  let swing: boolean | null = null;
  const day = pre.filter((k) => k.t >= t0 - REPLAY_BEFORE_MS);
  // Most of the day must be there: a few bars before the entry say nothing about the day.
  if (day.length >= (0.8 * REPLAY_BEFORE_MS) / barMs) {
    run24 = (((e - day[0].o) * d) / day[0].o) * 100;
    const hi = Math.max(...day.map((k) => k.h));
    const lo = Math.min(...day.map((k) => k.l));
    if (hi > lo) {
      const p = (e - lo) / (hi - lo);
      pos = d === 1 ? p : 1 - p;
      swing = d === 1 ? s < lo : s > hi;
    }
  }
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  return {
    v: REPLAY_VERSION,
    bar: barSec,
    how,
    T: r3(T),
    held: r3(how === "target" ? T : how === "stop" ? -1 : Math.max(-1, last)),
    mfe: r3(mfe),
    mae: r3(mae),
    mins: Math.round(((c[end].t - t0) / 60_000) * 10) / 10,
    w: w.map(r3),
    be: be.map(r3),
    after: after == null ? null : r3(after),
    run24: run24 == null ? null : r3(run24),
    pos: pos == null ? null : r3(pos),
    swing,
  };
}

/** What a replay is worked out from: a change to any of these and the replay kept on the trade no longer describes it (server/storage.ts clears it). */
export const REPLAY_PLAN = ["initialStop", "initialTarget", "entryPrice", "direction", "entryTime", "exitTime", "account", "pricePair"] as const;

/**
 * The plan a row carries, as one word: the same word on two reads of a trade means a replay made from one is good for
 * the other. A sweep's answer says which plan each replay was made from, and a page puts it only onto a row that
 * still has that plan (shared/trade-patch.ts).
 */
export function replayPlan(t: { [K in (typeof REPLAY_PLAN)[number]]?: unknown }): string {
  return JSON.stringify(REPLAY_PLAN.map((k) => t[k] ?? null));
}

/** Whether a trade can be replayed at all: the server replays these and no others, and the page counts only these as still to do. */
export function replayable(t: { status: string; paper?: boolean | null; exitPrice: number | null; initialStop: number | null; entryPrice: number; contract?: string | null }): boolean {
  return t.status === "closed" && !t.paper && t.exitPrice != null && t.initialStop != null && t.entryPrice > 0 && !t.contract?.trim();
}

export function parseReplay(raw: unknown): ReplayFacts | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const f = JSON.parse(raw) as ReplayFacts;
    return f && f.v === REPLAY_VERSION && Array.isArray(f.w) && f.w.length === STOP_WIDTHS.length && Array.isArray(f.be) && f.be.length === BREAKEVEN_AT.length ? f : null;
  } catch {
    return null;
  }
}

/* -------------------------------- the reading ------------------------------- */

/** One replayed trade with what was actually made on it, in R. */
export interface Replayed {
  f: ReplayFacts;
  actual: number;
}
export interface Bucket {
  label: string;
  n: number;
  /** Share of the plans that reached their target, 0 to 1. */
  hit: number | null;
  /** The plan left alone, and what was actually made, in R. */
  held: number;
  actual: number;
}
const bucket = (label: string, rows: Replayed[]): Bucket => ({
  label,
  n: rows.length,
  hit: rows.length ? rows.filter((r) => r.f.how === "target").length / rows.length : null,
  held: rows.reduce((a, r) => a + r.f.held, 0),
  actual: rows.reduce((a, r) => a + r.actual, 0),
});
const ranges = (rows: Replayed[], of: (r: Replayed) => number | null, edges: [string, number, number][]): Bucket[] =>
  edges.map(([label, lo, hi]) =>
    bucket(
      label,
      rows.filter((r) => {
        const v = of(r);
        return v != null && v >= lo && v < hi;
      }),
    ),
  );

export interface Placement {
  n: number;
  /** How many of them were replayed on five-minute bars. */
  fine: number;
  actual: number;
  held: number;
  /** The total at each stop width, in the order of STOP_WIDTHS. */
  widths: number[];
  /** The total with the stop moved to the entry at each of BREAKEVEN_AT. */
  breakeven: number[];
  stops: { n: number; neverWorked: number; within1h: number; reachedTarget: number; savedBy15: number; savedBy2: number };
  /** Winners' worst dip before the target: the median, and how many stayed inside half the stop. */
  winners: { n: number; medianDip: number | null; insideHalf: number };
  /** What was made against the plan: on the plans that reached target, and on the ones that stopped. */
  managed: { winnersHeld: number; winnersActual: number; cutEarly: number; losersHeld: number; losersActual: number };
  position: Bucket[];
  run: Bucket[];
  planned: Bucket[];
  swing: Bucket[];
  side: Bucket[];
  stopPct?: Bucket[];
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Where the stops, targets and entries have been costing or paying, over the replayed trades. */
export function placement(rows: (Replayed & { short?: boolean })[]): Placement | null {
  if (!rows.length) return null;
  const st = rows.filter((r) => r.f.how === "stop");
  const tg = rows.filter((r) => r.f.how === "target");
  const iw = (x: number) => STOP_WIDTHS.indexOf(x as (typeof STOP_WIDTHS)[number]);
  return {
    n: rows.length,
    fine: rows.filter((r) => r.f.bar <= 300).length,
    actual: rows.reduce((a, r) => a + r.actual, 0),
    held: rows.reduce((a, r) => a + r.f.held, 0),
    widths: STOP_WIDTHS.map((_, i) => rows.reduce((a, r) => a + r.f.w[i], 0)),
    breakeven: BREAKEVEN_AT.map((_, i) => rows.reduce((a, r) => a + r.f.be[i], 0)),
    stops: {
      n: st.length,
      neverWorked: st.filter((r) => r.f.mfe < 0.25).length,
      within1h: st.filter((r) => r.f.mins <= 60).length,
      reachedTarget: st.filter((r) => (r.f.after ?? 0) >= r.f.T).length,
      savedBy15: st.filter((r) => r.f.w[iw(1.5)] > 0).length,
      savedBy2: st.filter((r) => r.f.w[iw(2)] > 0).length,
    },
    winners: { n: tg.length, medianDip: median(tg.map((r) => r.f.mae)), insideHalf: tg.filter((r) => r.f.mae < 0.5).length },
    managed: {
      winnersHeld: tg.reduce((a, r) => a + r.f.held, 0),
      winnersActual: tg.reduce((a, r) => a + r.actual, 0),
      cutEarly: tg.filter((r) => r.actual < 0.5 * r.f.T).length,
      losersHeld: -st.length,
      losersActual: st.reduce((a, r) => a + r.actual, 0),
    },
    position: ranges(rows, (r) => r.f.pos, [
      ["Best fifth", -9, 0.2],
      ["", 0.2, 0.4],
      ["Middle", 0.4, 0.6],
      ["", 0.6, 0.8],
      ["Worst fifth", 0.8, 9],
    ]),
    run: ranges(rows, (r) => r.f.run24, [
      ["Against, 5%+", -999, -5],
      ["Against, 1.5–5%", -5, -1.5],
      ["Flat", -1.5, 1.5],
      ["With, 1.5–5%", 1.5, 5],
      ["With, 5%+", 5, 999],
    ]),
    planned: ranges(rows, (r) => r.f.T, [
      ["Under 1R", 0, 1],
      ["1–1.5R", 1, 1.5],
      ["1.5–2R", 1.5, 2],
      ["2–3R", 2, 3],
      ["3–5R", 3, 5],
      ["5R+", 5, 99],
    ]),
    swing: [bucket("Beyond the day's swing", rows.filter((r) => r.f.swing === true)), bucket("Inside the day's range", rows.filter((r) => r.f.swing === false))],
    side: [bucket("Longs", rows.filter((r) => !r.short)), bucket("Shorts", rows.filter((r) => r.short))],
  };
}

/** A difference in R that fees and slippage alone can make: not an exit to look at. */
export const EXIT_APART = 0.1;
/** The trades whose plan reached its target, or its stop, first and whose exit made clearly more or less than the plan: the largest difference first. */
export function exitsApart<R extends { f: Pick<ReplayFacts, "how" | "held">; actual: number }>(rows: R[], how: "target" | "stop") {
  const off = (r: R) => r.actual - r.f.held;
  const list = rows.filter((r) => r.f.how === how && Math.abs(off(r)) > EXIT_APART).sort((a, b) => Math.abs(off(b)) - Math.abs(off(a)));
  const better = list.filter((r) => off(r) > 0).length;
  return { list, better, worse: list.length - better };
}
