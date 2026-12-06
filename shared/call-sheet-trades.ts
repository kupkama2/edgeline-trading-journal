/**
 * A coach's trade against the price: where it stands now, and how far it
 * went each way while it was open. Read by the desk, the running trades
 * and a coach's record alike.
 */
import type { CandleDoc } from "./call-sheet";
import { fmtCallDist, fmtCallPrice, lastPrice, type CoachTrade } from "./call-sheet-view";

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
export const tradeDir = (t: Pick<CoachTrade, "side">): 1 | -1 | 0 => (t.side === "long" ? 1 : t.side === "short" ? -1 : 0);
/** When a trade was last heard of: closed, opened, or noon of its day. Milliseconds. */
export const tradeTime = (t: CoachTrade): number => Date.parse(t.closedAt || t.openedAt || `${t.date}T12:00:00Z`);
export const tradeStart = (t: CoachTrade): number => Date.parse(t.openedAt || `${t.date}T12:00:00Z`);
export function fmtDuration(ms: number): string {
  if (!(ms > 0)) return "–";
  const m = Math.round(ms / 6e4);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${mm}m` : `${mm}m`;
}

/* ----------------------- the reader's own stop and target ------------------ */

/** A stop or target the reader set on the chart, kept apart from what the coach posted. */
export interface OwnStop {
  price: number;
  at: string;
  by: "coach" | "you";
}
export interface OwnLevels {
  stop?: number;
  target?: number;
  /** The first stop of the trade: the coach's if they gave one, otherwise the first one the reader set. R is measured from it. */
  stopInitial?: number;
  /** Every stop the trade has had, oldest first. */
  stops?: OwnStop[];
}
export const ownOf = (t: CoachTrade): OwnLevels => (t.own && typeof t.own === "object" ? (t.own as OwnLevels) : {});
/** The coach's own numbers, whatever the reader set on top: kept on the trade by `withOwn` as `coachStop`/`coachTarget`. */
const coachStopOf = (t: CoachTrade): number | null => (isNum(t.coachStop) ? t.coachStop : "coachStop" in t ? null : isNum(t.stop) ? t.stop : null);
const coachTargetOf = (t: CoachTrade): number | null => (isNum(t.coachTarget) ? t.coachTarget : "coachTarget" in t ? null : isNum(t.target) ? t.target : null);

/**
 * The trade as the page reads it: the reader's stop and target, when they set one, in place of the coach's, and
 * the first stop kept as `stopInitial`. The coach's numbers stay on as `coachStop` and `coachTarget`.
 */
export function withOwn(t: CoachTrade): CoachTrade {
  const own = ownOf(t);
  if (!isNum(own.stop) && !isNum(own.target)) return t;
  const coachStop = isNum(t.stop) ? t.stop : null;
  const coachTarget = isNum(t.target) ? t.target : null;
  const stop = isNum(own.stop) ? own.stop : coachStop;
  const initial = isNum(own.stopInitial) ? own.stopInitial : isNum(t.stopInitial) ? t.stopInitial : (coachStop ?? stop);
  return { ...t, coachStop, coachTarget, stop, target: isNum(own.target) ? own.target : coachTarget, ...(isNum(initial) ? { stopInitial: initial } : {}) };
}

/** The stop R is measured from: the first one the trade had. */
export const initialStop = (t: CoachTrade): number | null => (isNum(t.stopInitial) ? t.stopInitial : isNum(t.stop) ? t.stop : null);

/**
 * What to save when the reader puts the stop or target at `price` (null takes theirs away, back to the coach's).
 * `t` is the trade as the page reads it. The first stop is remembered and every move is added to the history.
 */
export function ownLevelsPatch(t: CoachTrade, which: "stop" | "target", price: number | null, now: string): { own: OwnLevels } {
  const own = { ...ownOf(t) };
  if (which === "target") {
    if (price == null) delete own.target;
    else own.target = price;
    return { own };
  }
  const coachStop = coachStopOf(t);
  if (price == null) {
    delete own.stop;
    // Back to the coach's stop, or none: the history goes with the reader's stops, the coach's first stop stays the start.
    delete own.stops;
    delete own.stopInitial;
    return { own };
  }
  const stops = own.stops?.length ? own.stops.slice() : coachStop != null ? [{ price: coachStop, at: t.openedAt || (t.date ? `${t.date}T12:00:00Z` : now), by: "coach" as const }] : [];
  if (stops[stops.length - 1]?.price !== price) stops.push({ price, at: now, by: "you" });
  own.stop = price;
  own.stops = stops;
  own.stopInitial = isNum(own.stopInitial) ? own.stopInitial : (coachStop ?? price);
  return { own };
}
export { coachStopOf, coachTargetOf };

export interface LivePnl {
  px: number;
  /** In price, positive in the trade's favour. */
  d: number;
  /** In units of the risk to the stop; null when no stop was given. */
  R: number | null;
  above: boolean;
}
/** An open trade against the latest price. */
export function livePnl(t: CoachTrade, candles: Record<string, CandleDoc>): LivePnl | null {
  if (t.status !== "open" || !isNum(t.entry)) return null;
  const px = lastPrice(candles, t.instrument);
  const dir = tradeDir(t);
  if (px == null || !dir) return null;
  const d = (px - t.entry) * dir;
  // R from the first stop: moving the stop later does not change what one R was.
  const s0 = initialStop(t);
  const risk = s0 != null ? Math.abs(t.entry - s0) : null;
  return { px, d, R: risk ? d / risk : null, above: px >= t.entry };
}

export interface TradeExcursion {
  /** Worst move against and best in favour, in price, and when (seconds). */
  adv: number;
  fav: number;
  advAt: number | null;
  favAt: number | null;
  stopHit: number | null;
  tgtHit: number | null;
  tf: number;
}
/** Between a trade's start and now (or its close), from the kept candles. */
export function tradeExcursion(t: CoachTrade, candles: Record<string, CandleDoc>, now: number): TradeExcursion | null {
  const cd = candles[t.instrument];
  const dir = tradeDir(t);
  if (!cd?.t?.length || cd.line || !cd.h || !cd.l || !isNum(t.entry) || !dir) return null;
  const from = tradeStart(t) / 1000;
  const to = (t.status === "open" ? now : tradeTime(t)) / 1000;
  let adv = 0;
  let fav = 0;
  let advAt: number | null = null;
  let favAt: number | null = null;
  let n = 0;
  let stopHit: number | null = null;
  let tgtHit: number | null = null;
  for (let i = 0; i < cd.t.length; i++) {
    if (cd.t[i] + cd.tf <= from) continue;
    if (cd.t[i] > to) break;
    n++;
    const a = dir > 0 ? t.entry - cd.l[i] : cd.h[i] - t.entry;
    const f = dir > 0 ? cd.h[i] - t.entry : t.entry - cd.l[i];
    if (a > adv) {
      adv = a;
      advAt = cd.t[i];
    }
    if (f > fav) {
      fav = f;
      favAt = cd.t[i];
    }
    if (stopHit == null && isNum(t.stop) && (dir > 0 ? cd.l[i] <= t.stop : cd.h[i] >= t.stop)) stopHit = cd.t[i];
    if (tgtHit == null && isNum(t.target) && (dir > 0 ? cd.h[i] >= t.target : cd.l[i] <= t.target)) tgtHit = cd.t[i];
  }
  return n ? { adv, fav, advAt, favAt, stopHit, tgtHit, tf: cd.tf } : null;
}

export interface SignalState {
  cls: "" | "warn" | "up" | "dn" | "at";
  txt: string;
}
/** Where price is against a trade's entry, stop and target, in words. Shown beside the trade's chart. */
export function signalState(t: CoachTrade, candles: Record<string, CandleDoc>): SignalState {
  const k = t.instrument;
  const px = lastPrice(candles, k);
  const dir = tradeDir(t);
  if (!isNum(t.entry)) return { cls: "", txt: "No entry price posted" };
  if (px == null) return { cls: "", txt: `No live price for ${k} yet` };
  if (!dir) return { cls: "", txt: "Side not stated" };
  const d = (px - t.entry) * dir;
  const risk = isNum(t.stop) ? Math.abs(t.entry - t.stop) : null;
  const R = risk ? d / risk : null;
  const pct = (Math.abs(px - t.entry) / t.entry) * 100;
  const far = R != null ? `${Math.abs(R).toFixed(2)}R` : `${pct.toFixed(2)}%`;
  if (t.status === "planned") return { cls: "warn", txt: `Limit order · price ${fmtCallPrice(px, k)} is ${fmtCallDist(Math.abs(px - t.entry), k)} (${pct.toFixed(2)}%) from the entry` };
  if (isNum(t.stop) && (dir > 0 ? px <= t.stop : px >= t.stop)) return { cls: "dn", txt: `Price ${fmtCallPrice(px, k)} is beyond the stop` };
  if (isNum(t.target) && (dir > 0 ? px >= t.target : px <= t.target)) return { cls: "up", txt: `Price ${fmtCallPrice(px, k)} is beyond the target` };
  if (R != null ? Math.abs(R) < 0.15 : pct < 0.1) return { cls: "at", txt: `Price ${fmtCallPrice(px, k)} is at the entry` };
  return d > 0 ? { cls: "up", txt: `Price ${fmtCallPrice(px, k)} · ${far} past the entry, in the trade's favour` } : { cls: "dn", txt: `Price ${fmtCallPrice(px, k)} · ${far} on the stop side of the entry` };
}
