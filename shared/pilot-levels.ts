/**
 * The pilot's two ways of trading a coach's levels where he gives no trade: both at half risk, each counted apart.
 *
 *  - "confirm": his own rule. Price arrives at a level, a candle turns there (takes the last candle's low and closes
 *    in its top quarter, or closes back through the level and takes the last candle's high), the next candle's
 *    pullback is the entry, the stop goes under the turn, and it trails behind the last three candles from +1R.
 *  - "limit": a resting order at a box he trades from, a stop behind the box, trailed behind the last two candles
 *    from +1R.
 *
 * Read from scratch from the bars each time, so the same bars always give the same trade. Nothing here places an
 * order: a paper account.
 */
import { marketOf } from "./call-sheet-live";
import { PILOT_RISK_INFERRED, charge, finish, sizeAt, type PilotBar, type PilotPos } from "./pilot";

export type LevelStrategy = "confirm" | "limit";
export interface PilotLevel {
  delayed?: boolean;
  source: string;
  instrument: string;
  /** The level, or the low edge of a box. */
  price: number;
  /** The high edge of a box. */
  priceHigh?: number | null;
  /** The day it was given for. */
  date: string;
  /** When it was posted, seconds. */
  at: number;
  /** A box he trades from: the only kind a resting order is put at. */
  box: boolean;
}
/** A level is worked for a day after it was posted, and a trade from it is held a day at most. */
export const LEVEL_LIFE_S = 24 * 3600;
export const LEVEL_HOLD_S = 24 * 3600;
const TICK = 0.25;

export const levelPosId = (s: LevelStrategy, l: PilotLevel): string => `lv:${s}:${l.source}:${l.instrument}:${l.date}:${l.price}`;

const edges = (l: PilotLevel): [number, number] => {
  const hi = typeof l.priceHigh === "number" && l.priceHigh > 0 ? l.priceHigh : l.price;
  return [Math.min(l.price, hi), Math.max(l.price, hi)];
};
/** New York's regular hours, when the confirmation is read. */
const NY = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" });
export const inSession = (sec: number): boolean => {
  const p = NY.formatToParts(new Date(sec * 1000));
  const get = (k: string) => p.find((x) => x.type === k)?.value ?? "";
  if (get("weekday") === "Sat" || get("weekday") === "Sun") return false;
  const m = Number(get("hour")) * 60 + Number(get("minute"));
  return m >= 570 && m < 960;
};
/** The average range of the bars before a time: what a stop behind a bare level is measured in. */
const rangeBefore = (bars: PilotBar[], sec: number, fallback: number): number => {
  const before = bars.filter((b) => b.t < sec).slice(-14);
  if (before.length < 5) return fallback;
  return before.reduce((a, b) => a + (b.h - b.l), 0) / before.length;
};

interface Plan {
  side: "long" | "short";
  entry: number;
  stop: number;
  /** The first bar the entry may fill in. */
  fromIdx: number;
  /** The last bar it may fill in. */
  toIdx: number;
}

/** The turn at a level, as the coach reads candles: the bar that confirms it, or null. */
export function confirmation(l: PilotLevel, bars: PilotBar[], since: number): { idx: number; side: "long" | "short"; kind: "COT" | "COC" } | null {
  const [lo, hi] = edges(l);
  const end = since + LEVEL_LIFE_S;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    if (b.t < since) continue;
    if (b.t >= end) return null;
    if (!(b.l <= hi && b.h >= lo)) continue;
    // The first touch says which way it is traded: from above a support, from below a resistance.
    const d = b.o > hi ? 1 : b.o < lo ? -1 : 0;
    if (!d) return null;
    const L = d === 1 ? hi : lo;
    // Read on the bar that touched or the one after: later is no first touch.
    for (let j = i; j <= i + 1 && j < bars.length; j++) {
      const c = bars[j];
      const p = bars[j - 1];
      if (!inSession(c.t) || (c.h <= p.h && c.l >= p.l)) continue;
      const rng = c.h - c.l;
      const pos = rng > 0 ? (c.c - c.l) / rng : 0.5;
      const flip = d === 1 ? p.c < p.o && c.c > c.o && c.c > L : p.c > p.o && c.c < c.o && c.c < L;
      if (!flip) continue;
      const sweep = d === 1 ? c.l < p.l : c.h > p.h;
      const other = d === 1 ? c.h > p.h : c.l < p.l;
      const quart = d === 1 ? pos >= 0.75 : pos <= 0.25;
      const kind = sweep && quart ? "COT" : other ? "COC" : null;
      if (kind) return { idx: j, side: d === 1 ? "long" : "short", kind };
    }
    return null;
  }
  return null;
}

function planOf(s: LevelStrategy, l: PilotLevel, bars: PilotBar[], since: number): Plan | "none" | null {
  const [lo, hi] = edges(l);
  if (s === "confirm") {
    const c = confirmation(l, bars, since);
    if (!c) return null;
    const b = bars[c.idx];
    const p = bars[c.idx - 1];
    const long = c.side === "long";
    // The pullback: half of the candle that confirmed, taken in the next candle or not at all.
    return { side: c.side, entry: (b.h + b.l) / 2, stop: long ? Math.min(b.l, p.l) - TICK : Math.max(b.h, p.h) + TICK, fromIdx: c.idx + 1, toIdx: c.idx + 1 };
  }
  if (!l.box) return "none";
  const first = bars.findIndex((b) => b.t >= since);
  if (first < 0) return null;
  const o = bars[first].o;
  // Posted with price inside the box: there is no side to rest an order on.
  if (o >= lo && o <= hi) return "none";
  const long = o > hi;
  const pad = 1.5 * rangeBefore(bars, since, l.price * 0.0015);
  let to = bars.length - 1;
  while (to >= first && bars[to].t >= since + LEVEL_LIFE_S) to--;
  return { side: long ? "long" : "short", entry: long ? hi : lo, stop: long ? lo - pad : hi + pad, fromIdx: first, toIdx: to };
}

/**
 * One level traded one way, from the bars alone. Null while there is nothing to hold: no confirmation yet, or a
 * level this way does not trade. `since` is when it began to be worked (seconds).
 * `risked`: dollars. Worked out anew from the first bar each time, so a trade that is on is given the size it has.
 */
export function runLevel(s: LevelStrategy, l: PilotLevel, bars: PilotBar[], since: number, nowMs: number, risked = PILOT_RISK_INFERRED): PilotPos | null {
  const plan = planOf(s, l, bars, since);
  if (!plan || plan === "none") return null;
  const long = plan.side === "long";
  const per = Math.abs(plan.entry - plan.stop);
  if (!(per > 0)) return null;
  const last = bars.length ? bars[bars.length - 1].t : since;
  const pos: PilotPos = { id: levelPosId(s, l), source: l.source, instrument: l.instrument, market: marketOf(l.instrument), side: plan.side, tier: 2, risk: risked, entry: plan.entry, want: plan.entry, stop0: plan.stop, stop: plan.stop, target: null, qty: risked / per, state: "waiting", seenAt: since, checkedTo: last, left: 1, realised: 0, took: [], strategy: s };
  let filled = -1;
  for (let i = plan.fromIdx; i <= plan.toIdx && i < bars.length; i++) {
    const b = bars[i];
    if (long ? b.l <= plan.entry : b.h >= plan.entry) {
      // A bar that opens through the order fills at its open: the better price is the real one.
      const at = long ? Math.min(plan.entry, b.o) : Math.max(plan.entry, b.o);
      filled = i;
      // Opened past its own stop: there was never a trade there.
      if (long ? at <= plan.stop : at >= plan.stop) return { ...pos, state: "done", left: 0, closedAt: b.t, how: "missed", r: 0 };
      sizeAt(pos, at);
      charge(pos, at, pos.qty, at === plan.entry);
      break;
    }
  }
  const out = (price: number, t: number, how: PilotPos["how"]): PilotPos => {
    finish(pos, how!, price, t);
    return pos;
  };
  if (filled < 0) {
    const over = plan.toIdx < bars.length - 1 || nowMs / 1000 >= since + LEVEL_LIFE_S + 600;
    return over ? { ...pos, state: "done", left: 0, closedAt: last, how: s === "confirm" ? "missed" : "expired", r: 0 } : pos;
  }
  pos.state = "open";
  pos.filledAt = bars[filled].t;
  const risk = Math.abs(pos.entry - plan.stop);
  const back = s === "limit" ? 2 : 3;
  let reached = false;
  // Price came to the order before it came to the stop behind it: a bar that did both stopped the trade.
  if (long ? bars[filled].l <= pos.stop : bars[filled].h >= pos.stop) return out(pos.stop, bars[filled].t, "stop");
  for (let i = filled + 1; i < bars.length; i++) {
    const b = bars[i];
    if (long ? b.o <= pos.stop : b.o >= pos.stop) return out(b.o, b.t, "stop");
    if (long ? b.l <= pos.stop : b.h >= pos.stop) return out(pos.stop, b.t, "stop");
    if (b.t - pos.filledAt >= LEVEL_HOLD_S) return out(b.c, b.t, "time");
    // From +1R the stop is at entry at worst, then behind the last candles; it only ever tightens.
    if (long ? b.h >= pos.entry + risk : b.l <= pos.entry - risk) reached = true;
    if (reached) {
      const win = bars.slice(Math.max(filled, i - back + 1), i + 1);
      const behind = long ? Math.min(...win.map((x) => x.l)) - TICK : Math.max(...win.map((x) => x.h)) + TICK;
      const next = long ? Math.max(pos.entry, behind) : Math.min(pos.entry, behind);
      pos.stop = long ? Math.max(pos.stop, next) : Math.min(pos.stop, next);
    }
  }
  return pos;
}

/**
 * Whether a level's trade is one the log already holds under another level: two levels a few points apart turn on
 * the same candle, two boxes share an edge, and a level is posted again the next day. One order, not several.
 */
export function sameOrder(p: PilotPos, log: PilotPos[]): boolean {
  const gone = (x: PilotPos) => x.state === "done" && x.filledAt == null;
  return log.some(
    (x) =>
      x.id !== p.id &&
      x.strategy === p.strategy &&
      x.source === p.source &&
      x.instrument === p.instrument &&
      x.side === p.side &&
      x.want === p.want &&
      // Given together, or the other had filled and was still on when this one was put out. An order that is
      // still resting holds the place; one that ended unfilled leaves it to the newer post.
      (x.seenAt === p.seenAt || (!gone(x) && x.seenAt < (p.closedAt ?? Infinity) && (x.closedAt ?? Infinity) > p.seenAt)),
  );
}
