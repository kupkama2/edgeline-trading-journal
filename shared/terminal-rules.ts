/**
 * Terminal rules: what the server watches for the owner while the browser is closed.
 *
 *   when          a conditional order: IF price gets to a level, a time passes, an order fills, or a trade ends
 *                 (in a loss, a win, or at all), THEN cancel orders and/or place orders he armed with it. One
 *                 cancels the other, "pull it if price gets there first", "short when the long fails" are all this.
 *   fib           the server's copy of a Fib drawing; when set to, its moving end follows each new high (low)
 *                 until price retraces to the level he chose
 *   fib_alert     a band of a Fib's levels (the golden pocket, 0.618 to 0.66): told once, the first time price
 *                 comes into it, wherever the Fib has moved to by then
 *   pegged_order  a resting order whose entry follows a level (a Fib's level, the VWAP), re-priced on the venue
 *                 as the level moves, its stop and target kept at their distance or read off the Fib
 *
 * Pure: the server's watcher (server/terminal-rules.ts) reads prices and the book, then asks these functions
 * what to do. Every decision that moves or pulls an order is made here, so the tests hold it.
 *
 * FIB TERMS. A Fib has two ends, as drawn: `a`, where it was drawn from (level 1: the swing low of an upward
 * Fib), and `b`, where it was drawn to (level 0: the current high). Level c is at b + (a − b)·c. It is upward
 * when b is above a. Only `b` follows.
 */
import { hlPrice } from "./hl-orders";

export const RULE_KINDS = ["when", "fib", "fib_alert", "pegged_order"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
/** live: watched. done: it did its one thing, or what it was about is over. stopped: by him, or by a refusal. */
export type RuleStatus = "live" | "done" | "stopped";

export interface Pt {
  /** ms */
  t: number;
  p: number;
}

export interface FibParams {
  /** The drawing it is a copy of, when it came from the chart. */
  drawingId: string | null;
  /** Whether the moving end follows new highs (lows). */
  follow: boolean;
  /** The level whose touch turns a following Fib: the retrace. */
  until: number;
}
export interface FibState {
  a: Pt;
  b: Pt;
  /** Following: it turns at `until` and goes on the other way; false only when it never followed or was set not to. */
  following: boolean;
  /** The start of the last closed one-minute bar already read: bars up to it are never read again. */
  through: number;
  /** When price touched `until`, and where. */
  retraced?: Pt | null;
}
export interface FibAlertParams {
  fibId: number;
  /** The band's two levels; the same twice for one level. */
  from: number;
  to: number;
  text: string;
}
/** A trade a condition is about: its journal id, or until the tracker has written it, the venue's order id. */
export interface TradeRef {
  id: number | null;
  account: string;
  oid: number | null;
  /** "long 95,000", for the rule's line. */
  what: string;
}
export type TradeEvent = "filled" | "loss" | "win" | "closed";
export type Trigger = { price: number; side: "above" | "below" } | { at: string } | { trade: TradeRef; on: TradeEvent };
/** An order armed with the rule: placed only when the rule fires. */
export interface PlanSpec {
  account: string;
  coin: string;
  long: boolean;
  entry: number;
  stop: number;
  target: number | null;
  risk: number;
}
export type Action = { cancel: TradeRef } | { place: PlanSpec };
export interface WhenParams {
  /** Any one of them fires the rule. */
  if: Trigger[];
  then: Action[];
}
export type PegSource = { fib: { fibId: number; coeff: number } } | { vwap: "day" | "week" | "month" } | { vwap: "anchored"; from: number };
export interface PeggedParams {
  account: string;
  long: boolean;
  risk: number;
  source: PegSource;
  /** Stop and target as a distance from the entry (positive), kept as it moves… */
  stopOff: number | null;
  targetOff: number | null;
  /** …or, on a Fib, as its own levels (the stop beyond 0.786, the target at 0). */
  stopCoeff: number | null;
  targetCoeff: number | null;
  /** …or the stop at one price that stays where it is while the entry moves (the size follows, the risk does not change). */
  stopAt?: number | null;
  /** The idea is off when price runs through this: the order is pulled. `voidAbove` says from which side. */
  voidAt?: number | null;
  voidAbove?: boolean;
  /** Pulled at this time (ms) when it has not filled. */
  expires?: number | null;
}
export interface PeggedState {
  tradeId: number | null;
  entry: number | null;
  stop: number | null;
  target: number | null;
  size: number | null;
  movedAt: number | null;
  /** Why the last check did not move it, for the rule's page. */
  held?: string | null;
}

export interface RuleRow {
  id: number;
  kind: RuleKind;
  coin: string;
  params: any;
  state: any;
  status: RuleStatus;
  note: string | null;
  createdAt: string;
  armedAt: string;
  firedAt: string | null;
}

/* ---------------------------------- Fib ---------------------------------- */

export const fibAt = (f: Pick<FibState, "a" | "b">, coeff: number): number => f.b.p + (f.a.p - f.b.p) * coeff;
export const fibUp = (f: Pick<FibState, "a" | "b">): boolean => f.b.p > f.a.p;
/** Price came back to a level: down to it on an upward Fib, up to it on a downward one. */
const touches = (up: boolean, bar: { h: number; l: number }, level: number) => (up ? bar.l <= level : bar.h >= level);

export interface Bar {
  t: number;
  h: number;
  l: number;
}
export type FibEvent = { kind: "moved"; b: Pt } | { kind: "retraced"; at: number; price: number } | { kind: "turned"; a: Pt; b: Pt } | { kind: "alert"; id: number; at: number; price: number };

/**
 * One pass of a Fib over the bars since the last: its moving end follows, its alerts fire, and at the retrace a
 * following Fib turns: the high it followed becomes its start and its other end follows the lows from there (the
 * lowest low since that top, not the latest), until price comes back up to the level and it turns again. `bars` are one-minute bars in time order; the last may still be forming, and a bar at `now`
 * (the mid) may close the list. Bars at or before `through` were read in an earlier pass and are skipped: a
 * bar read again after the Fib had moved would be measured against levels it never saw.
 *
 * Only a closed bar moves or turns it: one whose minute is over by the clock (`t + barMs <= now`), not the last in
 * the list. The forming bar is read again on every pass, so one wick in it turned the Fib back and forth. Alerts
 * are read on every bar and on the mid, so they fire on the live price, at the levels as of the last closed bar.
 * `live` lets the forming bar and the mid move and turn it too: for a watched setup, where the turn is itself the
 * touch of a level and ends the leg.
 *
 * Within one bar the high is taken first, then the low (on an upward Fib): a bar that made a new high and came
 * back to the level counts as both. Taken the other way round it would still count as touched (the level only
 * rises with the high), so the only difference is which high the Fib keeps.
 */
export function stepFib(
  s: FibState,
  p: Pick<FibParams, "follow" | "until">,
  alerts: { id: number; from: number; to: number }[],
  bars: Bar[],
  now: number,
  barMs = 60_000,
  live = false,
): { state: FibState; events: FibEvent[] } {
  let a = s.a;
  let b = s.b;
  let following = s.following && p.follow;
  let through = s.through;
  let retraced = s.retraced ?? null;
  const events: FibEvent[] = [];
  const waiting = alerts.slice();
  let up = fibUp(s);
  for (const bar of bars) {
    if (!(bar.h >= bar.l) || bar.t <= s.through) continue;
    const closed = bar.t + barMs <= now;
    const moves = following && (closed || live);
    if (moves) {
      if (up ? bar.h > b.p : bar.l < b.p) {
        b = { t: bar.t, p: up ? bar.h : bar.l };
        events.push({ kind: "moved", b });
      }
    }
    const f = { a, b };
    for (let i = waiting.length - 1; i >= 0; i--) {
      const al = waiting[i];
      // The band's near edge, the one price meets first on its way back.
      const level = fibAt(f, Math.min(al.from, al.to));
      if (touches(up, bar, level)) {
        events.push({ kind: "alert", id: al.id, at: bar.t, price: level });
        waiting.splice(i, 1);
      }
    }
    if (moves) {
      const level = fibAt(f, p.until);
      if (touches(up, bar, level)) {
        retraced = { t: bar.t, p: level };
        events.push({ kind: "retraced", at: bar.t, price: level });
        // Turned: the extreme it followed is the new start; the other end follows the other way from this bar.
        a = b;
        b = { t: bar.t, p: up ? bar.l : bar.h };
        up = !up;
        events.push({ kind: "turned", a, b });
        // The old leg's alerts end with it: their levels are gone.
        waiting.length = 0;
      }
    }
    if (closed) through = Math.max(through, bar.t);
  }
  return { state: { a, b, following, through, retraced }, events };
}

/** A new Fib's state: following from the start when asked, read from the minute it was armed. */
export const newFibState = (a: Pt, b: Pt, follow: boolean, armedAt: number, barMs = 60_000): FibState => ({
  a,
  b,
  following: follow,
  // The minute it was armed holds price from before it: only the bars after it, and the mid, are read.
  through: Math.floor(armedAt / barMs) * barMs,
  retraced: null,
});

/* ---------------------------------- VWAP --------------------------------- */

export type VwapKind = "day" | "week" | "month" | "anchored";
const DAY = 86_400_000;
/** Where the VWAP starts that is live at `now`, as the chart's (UTC day, week from Monday, calendar month). */
export function vwapStart(kind: VwapKind, now: number, anchored?: number): number {
  if (kind === "anchored") return anchored ?? now;
  const d = Math.floor(now / DAY);
  if (kind === "day") return d * DAY;
  if (kind === "week") return (d - ((d + 3) % 7)) * DAY;
  const x = new Date(now);
  return Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), 1);
}
/** The bar the server reads a VWAP from: fine enough to be the chart's, few enough to be one request. */
export function vwapBar(from: number, now: number): { interval: "1m" | "5m" | "15m" | "1h" | "4h"; ms: number } {
  const span = Math.max(0, now - from);
  const steps = [
    { interval: "1m" as const, ms: 60_000 },
    { interval: "5m" as const, ms: 300_000 },
    { interval: "15m" as const, ms: 900_000 },
    { interval: "1h" as const, ms: 3_600_000 },
    { interval: "4h" as const, ms: 14_400_000 },
  ];
  return steps.find((s) => span / s.ms <= 1000) ?? steps[steps.length - 1];
}
/** Volume-weighted typical price of the bars from `from` on; bars without volume weigh one each, as on the chart. */
export function vwapOf(bars: { t: number; h: number; l: number; c: number; v?: number }[], from: number): number | null {
  let pv = 0;
  let vol = 0;
  for (const k of bars) {
    if (k.t < from) continue;
    const w = k.v != null && Number.isFinite(k.v) && k.v > 0 ? k.v : k.v === 0 ? 0 : 1;
    pv += ((k.h + k.l + k.c) / 3) * w;
    vol += w;
  }
  return vol > 0 ? pv / vol : null;
}

/* ------------------------------ conditional orders ------------------------------ */

/** What a condition needs to know of a journal trade. */
export interface TradeNow {
  status: string;
  direction: string;
  entryPrice: number;
  exitPrice?: number | null;
}
/** How a closed trade ended, by where it closed against its entry: a loss is "the long failed", whatever closed it. */
export function endedAs(t: TradeNow): "loss" | "win" | null {
  if (t.status !== "closed" || t.exitPrice == null || !Number.isFinite(t.exitPrice)) return null;
  const r = (t.exitPrice - t.entryPrice) * (t.direction === "long" ? 1 : -1);
  return r < 0 ? "loss" : "win";
}
const happened = (on: TradeEvent, t: TradeNow): boolean => {
  if (on === "filled") return t.status === "open" || t.status === "closed";
  if (on === "closed") return t.status === "closed";
  return endedAs(t) === on;
};
/** Whether it can still happen: a cancelled order never fills, a trade that ended in a win never ends in a loss. */
const possible = (on: TradeEvent, t: TradeNow | null): boolean => {
  if (!t || t.status === "cancelled" || t.status === "missed") return false;
  if (t.status !== "closed") return true;
  return happened(on, t);
};
const label = (tr: Trigger): string => {
  if ("price" in tr) return `${tr.side === "above" ? "up to" : "down to"} ${px(tr.price)}`;
  if ("at" in tr) return `${new Date(tr.at).toISOString().slice(11, 16)} UTC`;
  return `${tr.trade.what} ${tr.on === "filled" ? "fills" : tr.on === "loss" ? "fails" : tr.on === "win" ? "wins" : "ends"}`;
};

export interface WhenCtx {
  mid: number | null;
  now: number;
  trade: (ref: TradeRef) => TradeNow | null;
}
/** Which condition fired, in a few words; null while none has. */
export function whenDue(p: WhenParams, c: WhenCtx): string | null {
  for (const tr of p.if) {
    if ("price" in tr) {
      if (c.mid != null && Number.isFinite(c.mid) && (tr.side === "above" ? c.mid >= tr.price : c.mid <= tr.price)) return `price ${label(tr)}`;
    } else if ("at" in tr) {
      const t = Date.parse(tr.at);
      if (Number.isFinite(t) && c.now >= t) return `${label(tr)} passed`;
    } else {
      const t = c.trade(tr.trade);
      if (t && happened(tr.on, t)) return label(tr);
    }
  }
  return null;
}
/**
 * Why the rule is over without firing, or null while it can still matter: every condition can no longer happen
 * (the order it waited on was cancelled, the trade ended the other way), or there is nothing left to do (only
 * cancels, and none of those orders is still waiting).
 */
export function whenDead(p: WhenParams, c: WhenCtx): string | null {
  // An order the journal has not written yet (known only by its order id) can still fill.
  const live = p.if.some((tr) => !("trade" in tr) || (tr.trade.id == null && c.trade(tr.trade) == null) || possible(tr.on, c.trade(tr.trade)));
  if (!live) return "its condition can no longer happen";
  const places = p.then.some((a) => "place" in a);
  const waiting = p.then.some((a) => "cancel" in a && c.trade(a.cancel)?.status === "pending");
  // An order not yet in the journal may still be waiting: only a known trade counts as not.
  const unknown = p.then.some((a) => "cancel" in a && c.trade(a.cancel) == null && a.cancel.id == null);
  if (!places && !waiting && !unknown) return "nothing left to cancel";
  return null;
}
/** The plan of a place action as one line: "short 101,000 stop 102,000". */
export const planLine = (p: Pick<PlanSpec, "long" | "entry" | "stop" | "target">) => `${p.long ? "long" : "short"} ${px(p.entry)} stop ${px(p.stop)}${p.target != null ? ` target ${px(p.target)}` : ""}`;
export const whenLine = (coin: string, p: WhenParams) =>
  `${market(coin)} if ${p.if.map(label).join(" or ")} → ${p.then.map((a) => ("cancel" in a ? `cancel ${a.cancel.what}` : `place ${planLine(a.place)}`)).join(", ")}`;

/* ---------------------------------- pegged order ---------------------------------- */

export interface PegPrices {
  entry: number;
  stop: number;
  target: number | null;
}

/** Where a pegged order belongs now, unrounded: its entry on the level, its stop and target by distance or off the Fib. */
export function pegPrices(p: Pick<PeggedParams, "long" | "stopOff" | "targetOff" | "stopCoeff" | "targetCoeff" | "stopAt">, level: number, fib?: Pick<FibState, "a" | "b"> | null): PegPrices | null {
  if (!(level > 0)) return null;
  const dir = p.long ? 1 : -1;
  const stop = p.stopAt != null ? p.stopAt : fib && p.stopCoeff != null ? fibAt(fib, p.stopCoeff) : p.stopOff != null ? level - dir * p.stopOff : null;
  const target = fib && p.targetCoeff != null ? fibAt(fib, p.targetCoeff) : p.targetOff != null ? level + dir * p.targetOff : null;
  if (stop == null || !(stop > 0) || (level - stop) * dir <= 0) return null;
  if (target != null && (!(target > 0) || (target - level) * dir <= 0)) return { entry: level, stop, target: null };
  return { entry: level, stop, target };
}

/** Why a pegged order that has not filled is pulled now: price ran through its invalidation, or its time is up. Null while it stands. */
export function pegVoid(p: Pick<PeggedParams, "voidAt" | "voidAbove" | "expires">, mid: number | null, now: number): string | null {
  if (p.expires != null && now >= p.expires) return "its time is up";
  if (p.voidAt != null && mid != null && (p.voidAbove ? mid >= p.voidAt : mid <= p.voidAt)) return `price ran ${p.voidAbove ? "above" : "below"} ${px(p.voidAt)}`;
  return null;
}

/** At least this much apart, and this long after the last move, before an order is re-priced. */
export const PEG_MIN_MOVE = 0.0005;
export const PEG_EVERY_MS = 30_000;

export type PegDecision = { move: true; to: PegPrices } | { move: false; why: string };
/**
 * Whether a pegged order moves now, to the venue's rounding. It is held:
 *   - when the new entry is through price (a buy limit above the market fills at once, as a taker, which a level
 *     to wait for is not),
 *   - when the move is under PEG_MIN_MOVE of the price, or the last was under PEG_EVERY_MS ago (a moving level
 *     ticks; the venue need not hear each tick).
 */
export function pegDecision(o: { long: boolean; want: PegPrices; cur: PegPrices; mid: number | null; movedAt: number | null; now: number; szDecimals: number }): PegDecision {
  const r = (x: number) => hlPrice(x, o.szDecimals);
  const to: PegPrices = { entry: r(o.want.entry), stop: r(o.want.stop), target: o.want.target == null ? null : r(o.want.target) };
  // Without the price it cannot be told whether the new entry is through it: held, never sent blind.
  if (o.mid == null || !Number.isFinite(o.mid)) return { move: false, why: "no price" };
  if (o.long ? to.entry >= o.mid : to.entry <= o.mid) return { move: false, why: "level is through price" };
  const far = (x: number | null, y: number | null) => (x == null || y == null ? x !== y : Math.abs(x - y) >= Math.abs(y) * PEG_MIN_MOVE);
  if (!far(to.entry, o.cur.entry) && !far(to.stop, o.cur.stop) && !far(to.target, o.cur.target)) return { move: false, why: "on the level" };
  if (o.movedAt != null && o.now - o.movedAt < PEG_EVERY_MS) return { move: false, why: "moved moments ago" };
  return { move: true, to };
}

/* ---------------------------------- wording ---------------------------------- */

export const px = (v: number) => (Math.abs(v) >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(Number(v.toPrecision(6))));
/** 0.618, 0.66, 1, 0: as he names them. */
export const coeffName = (c: number) => String(Number(c.toFixed(4)));
export const bandName = (from: number, to: number) => (from === to ? coeffName(from) : `${coeffName(Math.min(from, to))}–${coeffName(Math.max(from, to))}`);
const market = (coin: string) => coin.replace(/^.*:/, "");

export function sourceName(s: PegSource): string {
  if ("fib" in s) return coeffName(s.fib.coeff);
  return s.vwap === "anchored" ? "anchored VWAP" : s.vwap === "day" ? "VWAP" : `${s.vwap}ly VWAP`;
}

/**
 * A rule in one line, for the list and for the chat to show before it is armed: the market, what it does, the
 * one figure that matters. `fibOf` gives the Fib an alert or a peg is on, when known.
 */
export function ruleLine(r: Pick<RuleRow, "kind" | "coin" | "params" | "state" | "status">, fibOf?: (id: number) => FibState | null): string {
  const m = market(r.coin);
  if (r.kind === "fib") {
    const s = r.state as FibState;
    const up = fibUp(s);
    const what = s.following && (r.params as FibParams).follow ? "following" : s.retraced ? `retraced ${coeffName((r.params as FibParams).until)}` : "held";
    return `${m} fib ${up ? "↑" : "↓"} ${px(s.a.p)}–${px(s.b.p)} · ${what}`;
  }
  if (r.kind === "fib_alert") {
    const p = r.params as FibAlertParams;
    const f = fibOf?.(p.fibId);
    return `${m} alert ${bandName(p.from, p.to)}${f ? ` · ${px(fibAt(f, Math.min(p.from, p.to)))}` : ""}`;
  }
  if (r.kind === "when") return whenLine(r.coin, r.params as WhenParams);
  const p = r.params as PeggedParams;
  const s = (r.state ?? {}) as PeggedState;
  return `${m} ${p.long ? "long" : "short"} on ${sourceName(p.source)}${s.entry != null ? ` · ${px(s.entry)}` : ""}`;
}

/** Telegram, when a Fib alert fires. A bar read late (the server was asleep) says when it was. */
export function fibAlertText(coin: string, p: FibAlertParams, price: number, at: number, mid: number | null, now: number): string {
  const late = now - at > 3 * 60_000 ? ` at ${new Date(at).toISOString().slice(11, 16)} UTC` : "";
  return `${market(coin)} into the fib ${bandName(p.from, p.to)}: ${px(price)}${late}${p.text.trim() ? `\n${p.text.trim()}` : ""}${mid != null ? `\nnow ${px(mid)}` : ""}`;
}
/** Telegram, when a conditional rule fired: why, and what each action did. */
export const whenText = (coin: string, why: string, did: string[]) => `${market(coin)}: ${why}\n${did.join("\n")}`;
export const pegRefusedText = (coin: string, long: boolean, to: number, said: string) => `${market(coin)} ${long ? "long" : "short"}: the re-price to ${px(to)} was refused, the order stays where it was and no longer follows.\n${said.slice(0, 300)}`;
export const pegVoidText = (coin: string, long: boolean, why: string, pulled: boolean) => `${market(coin)} ${long ? "long" : "short"} on its level: ${why}, ${pulled ? "the order is pulled" : "the order was no longer on the book"}.`;
