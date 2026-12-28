/**
 * The pilot: a paper account that takes every coach trade on the Call Sheet and manages it the way the coach
 * does, so there is a record of what following all of them, mechanically, would have made.
 *
 * - Size is a fixed risk a trade, the same for every coach unless the owner set one of his own for him
 *   (`meta/pilotRisk`): the full risk when the coach gave the entry and the stop himself (tier 1), half
 *   of it when any of entry, stop or target was worked out from his words or his chart (tier 2). The two tiers
 *   are counted apart.
 * - A trade waits at the coach's entry. Price on the far side of it when the pilot meets it (a long above the
 *   market, or "above 48k" not yet reached) is a breakout: it waits for price to get there, it is not bought early.
 *   Until it fills it follows the coach's numbers when he changes them, and it is dropped when his own expiry passes.
 * - When the coach says he is in and the pilot is not, it is bought at the market on the next bar, with the size
 *   cut to the same risk against the stop.
 * - Once in, it follows him: the stop where he has it (each move from the time he posted it), profit taken and
 *   closed at the first price after his post, which is what a follower gets. Price reaching the stop or the target
 *   closes it without waiting for a post.
 * - Where one bar reaches both the stop and the target, the stop is taken: the bar does not say which came first.
 * - Only bars that are over are read (the server's part): a bar is read once, so it must hold its whole range.
 * - Costs are charged as the venue charges them: maker for a resting order, taker and slippage for the rest, and
 *   the funding settled while it was held. The result is after all of it.
 *
 * Everything here is pure: the server reads the trades and the bars, and saves what this returns.
 */
import { initialStop, isInferred, ownOf, postedAtSec, stopAt, stopPath, tradeEvents } from "./call-sheet-trades";
import { marketOf, type Market } from "./call-sheet-live";
import type { CallDoc, CallItem, CallLevel, CoachTrade } from "./call-sheet-view";

export const PILOT_START = 10_000;
export const PILOT_RISK = 100;
export const PILOT_RISK_INFERRED = 50;
/** What one coach's trades may be set to risk, in dollars, on the paper account. */
export const COACH_RISK_MIN = 10;
export const COACH_RISK_MAX = 1_000;
/** The owner's own size per coach (`meta/pilotRisk`: a coach's id and dollars), or the usual one. Anything that is no such amount is not one. */
export function coachRisk(sizes: Record<string, unknown> | null | undefined, source: string): number {
  const x = sizes && Object.prototype.hasOwnProperty.call(sizes, source) ? sizes[source] : null;
  return typeof x === "number" && x >= COACH_RISK_MIN && x <= COACH_RISK_MAX ? x : PILOT_RISK;
}
/** Of a coach's full risk, the part a trade takes: half when something in it was worked out. */
export const tierRisk = (tier: 1 | 2, full: number): number => (tier === 1 ? full : (full * PILOT_RISK_INFERRED) / PILOT_RISK);
/** A limit nobody filled is dropped after this long. */
export const PILOT_WAIT_MS = 7 * 86_400_000;
/** Trades that never filled kept in the log. One that was in the market is never dropped: the account is their sum. */
const KEEP_UNFILLED = 300;
/** Longest wait for the bars of a market that is shut (a long weekend) before a trade the coach closed is closed on what there is. */
const SHUT_S = 4 * 86_400;
/** A position is worth at most this many times the account, however near its stop is. */
export const PILOT_MAX_LEVERAGE = 20;
/** The rules a record was made by. A record from older rules is made again (server/pilot.ts). */
export const PILOT_VERSION = 2;

/**
 * What a trade costs, in basis points of what changes hands. Hyperliquid's base rates, where these would be traded:
 * coins 0.045% taker and 0.015% maker; its index and stock perps a tenth of twice that (growth mode); metals, oil
 * and currencies twice the coins' rate. The slippage is an estimate, for orders that take the price they get.
 */
export const PILOT_COST: Record<Market, { taker: number; maker: number; slip: number }> = {
  crypto: { taker: 4.5, maker: 1.5, slip: 3 },
  index: { taker: 0.9, maker: 0.3, slip: 0.5 },
  stock: { taker: 0.9, maker: 0.3, slip: 3 },
  commodity: { taker: 9, maker: 3, slip: 1 },
  fx: { taker: 9, maker: 3, slip: 1 },
};
const DEEP = new Set(["BTC", "ETH"]);
const slipOf = (market: Market, instrument: string): number => (DEEP.has(instrument) ? 1 : PILOT_COST[market].slip);
/** The two books the record is kept in. */
export type PilotBook = "crypto" | "tradfi";
export const bookOf = (p: Pick<PilotPos, "instrument" | "market">): PilotBook => ((p.market ?? marketOf(p.instrument)) === "crypto" ? "crypto" : "tradfi");

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const DONE = ["win", "loss", "be", "closed"];

export interface PilotBar {
  /** Seconds, the bar's open. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}
export interface PilotPos {
  /** The coach trade's id. */
  id: string;
  source: string;
  instrument: string;
  /** What kind of market it is: its costs, and the book it is counted in. */
  market?: Market;
  side: "long" | "short";
  /** 1: the coach's own numbers. 2: something was inferred, half risk. */
  tier: 1 | 2;
  risk: number;
  entry: number;
  /** The entry asked for, whatever it filled at. */
  want?: number;
  /** While waiting: resting for a pullback, waiting for a breakout, or for the coach's trigger before either. */
  via?: "limit" | "stop" | "trigger";
  /** The bar in which price got to the first of two steps (seconds). */
  first?: number;
  /** That step as it stood: another one is waited for anew. */
  firstAs?: string;
  /** The price that ends the plan (`voidOf`), once it came before the first step. */
  off?: number;
  /** The stop the size was worked out against. */
  stop0: number;
  /** The stop in force now. */
  stop: number;
  target: number | null;
  qty: number;
  state: "waiting" | "open" | "done";
  /** Seconds. */
  seenAt: number;
  filledAt?: number;
  closedAt?: number;
  /** Bars up to and including this time (seconds) have been read. */
  checkedTo: number;
  /** Share of the position still on, 1 to 0. */
  left: number;
  /** Money made on what has been closed so far, on price alone. */
  realised: number;
  /** What it cost so far: venue fees, estimated slippage, and funding (negative when it was paid to hold). */
  fees?: number;
  slip?: number;
  funding?: number;
  /** The coach's profit-takes already applied, by their time. */
  took: string[];
  how?: "target" | "stop" | "coach" | "cancelled" | "expired" | "missed" | "time";
  exit?: number;
  /** In R after costs, once done. */
  r?: number;
  /** Filled at the market because price never came back to the coach's entry. */
  chased?: boolean;
  /** Set on a trade the pilot built from a level, not from a coach's trade: which of its two ways. */
  strategy?: "confirm" | "limit";
}
export interface PilotDoc {
  v?: number;
  start: number;
  /** When each level now worked was first read (seconds), by its position's id: no price before that fills it. */
  levels?: Record<string, number>;
  /** Seconds: trades the coach was already in before this are not taken. */
  from: number;
  positions: PilotPos[];
  updatedAt?: string;
}

export interface PilotPlan {
  side: "long" | "short";
  entry: number;
  stop: number;
  target: number | null;
  tier: 1 | 2;
  risk: number;
}
/** The coach's own levels: nothing the reader moved on his chart. */
const coachOnly = (t: CoachTrade): CoachTrade => ({ ...t, own: undefined });

/** How much of a call is the coach's own: each part given by him, worked out from what he said, or missing. */
export interface CallConfidence {
  /** 0 to 100. Only tracked: it sizes nothing. */
  score: number;
  entry: ConfPart;
  stop: ConfPart;
  target: ConfPart;
  /** The owner went over the reading and stands by it. */
  checked?: true;
}
type ConfPart = "given" | "worked" | "none";
const CONF = { entry: 30, stop: 40, target: 30, worked: 0.4 } as const;
export const CONF_PARTS = ["entry", "stop", "target"] as const;
/** A part the owner set himself, or a reading he checked, is no longer a guess; a part nobody gave stays missing. */
export function callConfidence(t: CoachTrade): CallConfidence {
  const own = ownOf(t);
  const part = (k: (typeof CONF_PARTS)[number]): ConfPart => {
    const mine = isNum(own[k]);
    if (!mine && !isNum(k === "stop" ? initialStop(t) : t[k])) return "none";
    return mine || own.checked || !isInferred(t, k) ? "given" : "worked";
  };
  const c = { entry: part("entry"), stop: part("stop"), target: part("target") };
  const score = CONF_PARTS.reduce((s, k) => s + CONF[k] * (c[k] === "given" ? 1 : c[k] === "worked" ? CONF.worked : 0), 0);
  return { score: Math.round(score), ...c, ...(own.checked ? { checked: true as const } : {}) };
}
/** A level traded by rule: the coach gave the level, the rest is worked out. */
export const LEVEL_CONFIDENCE: CallConfidence = { score: Math.round((CONF.entry + CONF.stop) * CONF.worked), entry: "worked", stop: "worked", target: "none" };
export const CONF_BANDS = [
  { name: "High", from: 80 },
  { name: "Medium", from: 50 },
  { name: "Low", from: 0 },
] as const;
/** What a rating says in words, for the hover. */
export function confidenceSays(c: CallConfidence): string {
  const list = (how: ConfPart) => CONF_PARTS.filter((k) => c[k] === how).join(", ");
  return [c.checked ? "Checked by you" : "", list("given") && `Given: ${list("given")}`, list("worked") && `Worked out: ${list("worked")}`, list("none") && `No ${list("none")}`].filter(Boolean).join(" · ");
}

/** What the pilot would take from a trade, or null when it cannot be traded (no side, no entry, no stop, or a stop on the wrong side). */
/**
 * The first of two steps in order ("above 1,667 first, then short under 1,546"): price has to get there after the
 * call was given before its condition or its entry counts for anything. A touch is enough. Either way round, for a long too.
 */
export function firstOf(t: CoachTrade): { price: number; dir: "above" | "below" } | null {
  const { firstPrice: price, firstDir: dir } = t as { firstPrice?: unknown; firstDir?: unknown };
  return isNum(price) && price > 0 && (dir === "above" || dir === "below") ? { price, dir } : null;
}
/** "only if it drops there before taking out 51,100": the price, and not a share, a timeframe or an average. Without the "only" it may be a plain order of events. */
const BEFORE = /\bonly\b(?:[^.;]|\.(?=\d))*\bbefore\s+(?:(?:it|price|btc|eth)\s+)?(?:tak(?:es?|ing)|reach(?:es|ing)|hit(?:s|ting)|tag(?:s|ging)|break(?:s|ing)|touch(?:es|ing)|sweep(?:s|ing)|trad(?:es|ing))\s+(?:(?:out|above|below|over|under|through|at)\s+)?(?:the\s+)?\$?(\d[\d,]*(?:\.\d+)?)(k\b)?(?![\d,.]*\s*(?:%|(?:[mhdwr]|ema|sma|ma|day|hour|week|month|points?|ticks?)\b))/i;
/**
 * The price that ends a two-step plan if it comes before the first step ("only if BTC drops there before taking out
 * 51,100"): `offPrice` where the scan saved it, else read from the coach's own condition. It lies on the other side of
 * the plan from the first price, past the entry and the trigger; anything else is not one.
 */
export function voidOf(t: CoachTrade): { price: number; dir: "above" | "below" } | null {
  const first = firstOf(t);
  if (!first) return null;
  const said = t as { offPrice?: unknown; trigger?: unknown; coachTrigger?: unknown };
  const text = t.condBy === "you" ? said.coachTrigger : said.trigger;
  const m = isNum(said.offPrice) ? null : BEFORE.exec(typeof text === "string" ? text : "");
  const price = isNum(said.offPrice) ? said.offPrice : m ? Number(m[1].replace(/,/g, "")) * (m[2] ? 1000 : 1) : null;
  if (price == null || !(price > first.price / 2 && price < first.price * 2) || [first.price, t.entry, t.condBy === "you" ? null : t.triggerPrice].some((x) => isNum(x) && (first.dir === "below" ? price <= x : price >= x))) return null;
  return { price, dir: first.dir === "below" ? "above" : "below" };
}
export function pilotPlan(t0: CoachTrade): PilotPlan | null {
  const t = coachOnly(t0);
  if (t.side !== "long" && t.side !== "short") return null;
  const stop = initialStop(t);
  if (!isNum(t.entry) || !(t.entry > 0) || stop == null || !(stop > 0)) return null;
  if (t.side === "long" ? stop >= t.entry : stop <= t.entry) return null;
  const target = isNum(t.target) && (t.side === "long" ? t.target > t.entry : t.target < t.entry) ? t.target : null;
  const inferred = isInferred(t, "entry") || isInferred(t, "stop") || (target != null && isInferred(t, "target"));
  return { side: t.side, entry: t.entry, stop, target, tier: inferred ? 2 : 1, risk: inferred ? PILOT_RISK_INFERRED : PILOT_RISK };
}

/** Whether the pilot takes a trade it has not seen: one still waiting and not stale, or one the coach entered after the pilot began. */
export function pilotTakes(t: CoachTrade, from: number, nowMs: number): boolean {
  if (!pilotPlan(t)) return false;
  const posted = saidAt(t);
  if (t.status === "planned") return posted == null || nowMs - posted * 1000 < PILOT_WAIT_MS;
  if (t.status === "open") return posted != null && posted >= from;
  return false;
}

/**
 * Whether a trade the pilot let go unfilled is one the coach has got into since: he says he is in, and that counts over
 * the plan having run out or price having left it. His post may be read after the plan ran out here: he need only have got
 * in after it was seen, and within the last day. Not one marked open by a price replay: that is not his word.
 */
export function gotInSince(p: PilotPos, t: CoachTrade, nowMs: number): boolean {
  const openedAt = secOf(t.openedAt);
  return p.state === "done" && !wasFilled(p) && t.status === "open" && t.resolvedBy !== "price" && openedAt != null && openedAt > (p.how === "expired" ? p.seenAt : p.closedAt ?? Infinity) && nowMs / 1000 - openedAt < 86_400;
}

/** When the coach's post went up: its minute, or the time the scan gave it when it kept no other. */
const saidAt = (t: CoachTrade): number | null => postedAtSec(t) ?? (typeof t.at === "string" && Number.isFinite(Date.parse(t.at)) ? Math.floor(Date.parse(t.at) / 1000) : null);
const dirOf = (p: PilotPos) => (p.side === "long" ? 1 : -1);
const cents = (x: number) => Math.round(x * 100) / 100;
/** What a position has made after its costs, on what is closed. */
export const netOf = (p: PilotPos): number => p.realised - (p.fees ?? 0) - (p.slip ?? 0) - (p.funding ?? 0);

/** Charge for `qty` changing hands at `px`: a resting order pays the maker's rate, any other the taker's and slippage. */
export function charge(p: PilotPos, px: number, qty: number, resting: boolean): void {
  const market = p.market ?? marketOf(p.instrument);
  const worth = (px * qty) / 10_000;
  p.fees = (p.fees ?? 0) + worth * (resting ? PILOT_COST[market].maker : PILOT_COST[market].taker);
  if (!resting) p.slip = (p.slip ?? 0) + worth * slipOf(market, p.instrument);
}
/** Size a position filled at `px`: its risk against the stop, and no more than the account can carry. */
export function sizeAt(p: PilotPos, px: number): void {
  const per = Math.abs(px - p.stop0);
  p.entry = px;
  p.qty = Math.min(p.risk / per, (PILOT_START * PILOT_MAX_LEVERAGE) / px);
  p.risk = p.qty * per;
}
/** Take `share` of the original position off at `px`. */
function take(p: PilotPos, share: number, px: number, resting: boolean): void {
  const s = Math.min(p.left, Math.max(0, share));
  if (!(s > 0)) return;
  p.realised += dirOf(p) * (px - p.entry) * p.qty * s;
  charge(p, px, p.qty * s, resting);
  p.left = Math.max(0, p.left - s);
}
/** End a position: out of what is left at `px`, or never in when it is null. */
export function finish(p: PilotPos, how: NonNullable<PilotPos["how"]>, px: number | null, at: number): void {
  if (px != null) {
    take(p, p.left, px, how === "target");
    p.exit = px;
  }
  p.left = 0;
  p.state = "done";
  p.how = how;
  p.closedAt = at;
  p.r = p.risk > 0 ? cents(netOf(p) / p.risk) : 0;
  p.realised = cents(p.realised);
  for (const k of ["fees", "slip", "funding"] as const) if (p[k] != null) p[k] = cents(p[k] as number);
}

const secOf = (v: unknown): number | null => {
  const ms = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
};

/** A trade as the pilot begins to follow it. Bars after `seen` (seconds) are its own to read. */
export function newPosition(t0: CoachTrade, seen: number, checkedTo: number, src?: string): PilotPos | null {
  const t = coachOnly(t0);
  const plan = pilotPlan(t);
  if (!plan) return null;
  return {
    id: t.id,
    source: String(t.source ?? ""),
    instrument: t.instrument,
    market: marketOf(t.instrument, src),
    side: plan.side,
    tier: plan.tier,
    risk: plan.risk,
    entry: plan.entry,
    want: plan.entry,
    stop0: plan.stop,
    stop: plan.stop,
    target: plan.target,
    qty: plan.risk / Math.abs(plan.entry - plan.stop),
    state: "waiting",
    seenAt: seen,
    checkedTo,
    left: 1,
    realised: 0,
    took: [],
  };
}

/** A funding settlement: when (seconds) and the rate longs paid shorts. */
export interface PilotFunding {
  t: number;
  rate: number;
}

/**
 * Whose bars a trade is followed on. A call can be put under another market later (an S&P call saved as the future that
 * was read off a cash index chart): what was filled stays on the prices it was filled at, a waiting order moves with it.
 */
export const pricedAs = (pos: PilotPos | null, t: Pick<CoachTrade, "instrument">): string => (pos && wasFilled(pos) ? pos.instrument : t.instrument);

/**
 * One trade's position moved on through the bars after the last one read. `pos` null: the pilot has not seen the
 * trade yet. Returns the position as it stands (null when there is nothing to take), never the object passed in.
 * The bars must be over: each is read once. `src` is where they come from, which says what kind of market it is.
 * `full` is what this coach's trades risk: a trade takes the size it has when it fills and keeps it.
 */
export function stepPilot(pos: PilotPos | null, t0: CoachTrade, bars: PilotBar[], from: number, nowMs: number, src?: string, funding: PilotFunding[] = [], full = PILOT_RISK): PilotPos | null {
  const t = coachOnly(t0);
  const now = Math.floor(nowMs / 1000);
  let p: PilotPos;
  if (!pos) {
    if (!pilotTakes(t, from, nowMs)) return null;
    const seen = Math.max(saidAt(t) ?? now, t.status === "planned" ? 0 : from);
    // Only prices from here on fill it, however long ago he posted: nobody could have acted on it before it was read.
    p = newPosition(t, seen, Math.max(seen, now), src)!;
  } else {
    p = { ...pos, took: [...pos.took] };
  }
  if (p.state === "done") return p;

  const long = p.side === "long";
  const path = stopPath(t);
  const events = tradeEvents(t);
  const coachDone = DONE.includes(t.status);
  const coachIn = t.status === "open" || coachDone;
  const openedAt = secOf(t.openedAt);
  const closedAt = coachDone ? secOf(t.closedAt) : null;
  const expires = secOf(t.expiresAt) ?? p.seenAt + PILOT_WAIT_MS / 1000;
  if (p.state === "waiting") {
    // Another market's prices: which way round the entry lies, and whether his trigger has been, is seen anew on them.
    if (p.instrument !== t.instrument) p = { ...p, instrument: t.instrument, via: undefined };
    if (src) p.market = marketOf(p.instrument, src);
    // He changed the order before it filled: so does the pilot.
    const plan = pilotPlan(t);
    if (plan && (plan.side !== p.side || plan.entry !== (p.want ?? p.entry) || plan.stop !== p.stop0)) {
      if (plan.side !== p.side) return { ...p, state: "done", how: "cancelled", left: 0, closedAt: now, r: 0 };
      p = { ...p, tier: plan.tier, risk: plan.risk, entry: plan.entry, want: plan.entry, stop0: plan.stop, stop: plan.stop, qty: plan.risk / Math.abs(plan.entry - plan.stop), via: undefined };
    }
    const risk = tierRisk(p.tier, full);
    if (p.risk !== risk) p = { ...p, risk, qty: risk / Math.abs(p.entry - p.stop0) };
  }
  // The coach's own target, should he have moved it.
  if (isNum(t.target) && (long ? t.target > p.entry : t.target < p.entry)) p.target = t.target;
  /** Whether price `a` has got to `b` in the trade's favour. */
  const reached = (a: number, b: number) => (long ? a >= b : a <= b);
  const best = (b: PilotBar) => (long ? b.h : b.l);
  const worst = (b: PilotBar) => (long ? b.l : b.h);
  const trigger = isNum(t.triggerPrice) && t.triggerDir === (long ? "above" : "below") ? t.triggerPrice : null;
  const enter = (px: number, at: number, resting: boolean): boolean => {
    // Beyond the stop or the target already: the trade is over, not one to take.
    if (!reached(px, p.stop0) || px === p.stop0 || (p.target != null && reached(px, p.target))) {
      finish(p, "missed", null, at);
      return false;
    }
    sizeAt(p, px);
    charge(p, px, p.qty, resting);
    p.state = "open";
    p.filledAt = at;
    delete p.via;
    return true;
  };

  let paidTo = p.checkedTo;
  for (const b of bars) {
    if (b.t <= p.checkedTo) continue;
    if (closedAt != null && b.t >= closedAt) {
      // The first price after he was out.
      if (p.state === "open") finish(p, "coach", b.o, b.t);
      else finish(p, "cancelled", null, closedAt);
      break;
    }
    if (p.state === "waiting" && !coachIn && b.t >= expires) {
      finish(p, "expired", null, b.t);
      break;
    }
    p.checkedTo = b.t;

    if (p.state === "waiting") {
      const want = p.want ?? p.entry;
      // Whether everything the bar did came after the fill, so its whole range can be read for the exit.
      let whole = true;
      // In without a time for it: from when it is read. The conditions he gave before are no longer waited for.
      if (openedAt != null ? coachIn && b.t >= openedAt : t.status === "open" && t.resolvedBy !== "price") {
        // He is in and the pilot is not: in at the market, the same risk against his stop.
        p.stop0 = p.stop = stopAt(path, b.t) ?? p.stop0;
        if (!enter(b.o, b.t, false)) break;
        p.chased = true;
      } else {
        const first = firstOf(t);
        const as = first ? `${first.dir} ${first.price}` : undefined;
        if (p.firstAs !== as) {
          delete p.first;
          delete p.via;
          delete p.off;
          if (as) p.firstAs = as;
          else delete p.firstAs;
        }
        if (first && p.first == null) {
          // The price that ends the plan came first, or in the same bar: only the coach getting in counts from here.
          const end = voidOf(t);
          if (end && (end.dir === "above" ? b.h >= end.price : b.l <= end.price)) p.off = end.price;
          if (end && p.off === end.price) continue;
          // What comes after it counts from the next bar.
          if (first.dir === "above" ? b.h >= first.price : b.l <= first.price) p.first = b.t;
          continue;
        }
        if (!p.via) p.via = trigger != null && !reached(b.o, trigger) ? "trigger" : reached(b.o, want) ? "limit" : "stop";
        if (p.via === "trigger") {
          if (!reached(best(b), trigger!)) continue;
          p.via = reached(want, trigger!) ? "stop" : "limit";
          // Through the trigger in this bar: a pullback order rests from the next one.
          if (p.via === "limit") continue;
        }
        if (p.via === "stop") {
          if (!reached(best(b), want)) continue;
          whole = reached(b.o, want);
          if (!enter(whole ? b.o : want, b.t, false)) break;
        } else {
          if (!reached(want, worst(b))) continue;
          // A limit never fills worse than the market: price already through it fills where the bar opened.
          whole = reached(want, b.o);
          if (!enter(whole ? b.o : want, b.t, !whole)) break;
          // Price came down to a long's limit from above, so its stop below was reached after it, not before.
          if (!whole && reached(p.stop, worst(b))) {
            finish(p, "stop", p.stop, b.t);
            break;
          }
        }
      }
      // Of a bar entered midway only the close is certain to come after the fill.
      if (reached(p.stop, whole ? worst(b) : b.c)) {
        finish(p, "stop", p.stop, b.t);
        break;
      }
      if (p.target != null && reached(whole ? best(b) : b.c, p.target)) {
        finish(p, "target", p.target, b.t);
        break;
      }
      paidTo = b.t;
      continue;
    }

    for (const f of funding) if (f.t > Math.max(paidTo, p.filledAt ?? 0) && f.t <= b.t) p.funding = (p.funding ?? 0) + dirOf(p) * f.rate * b.o * p.qty * p.left;
    paidTo = b.t;

    // What the coach did by this bar: profit taken, or out. At the price there is once he has said it.
    for (const e of events) {
      const at = Math.floor(Date.parse(e.at) / 1000);
      if (at > b.t + 1 || at < (p.filledAt ?? 0) || p.took.includes(e.at)) continue;
      if (e.kind === "tp" && isNum(e.pct) && e.pct > 0) {
        p.took.push(e.at);
        take(p, e.pct / 100, b.o, false);
      } else if (e.kind === "close") {
        p.took.push(e.at);
        finish(p, "coach", b.o, b.t);
        break;
      }
    }
    if ((p.state as PilotPos["state"]) === "done") break;
    if (p.left <= 1e-9) {
      finish(p, "coach", null, b.t);
      break;
    }

    p.stop = stopAt(path, b.t) ?? p.stop;
    if (reached(p.stop, worst(b))) {
      // Through the stop on a gap: out where it opened, not at a price that never traded.
      finish(p, "stop", long ? Math.min(b.o, p.stop) : Math.max(b.o, p.stop), b.t);
      break;
    }
    if (p.target != null && reached(best(b), p.target)) {
      finish(p, "target", p.target, b.t);
      break;
    }
  }

  // Bars come late and markets shut: what ended a while ago and no bar has shown yet is ended on what there is.
  const state = p.state as PilotPos["state"];
  if (state === "waiting") {
    if (coachDone && now - (closedAt ?? 0) > (openedAt != null ? SHUT_S : 3600)) finish(p, "cancelled", null, closedAt ?? now);
    else if (!coachIn && now > expires + 3600) finish(p, "expired", null, expires);
  } else if (state === "open" && coachDone && (closedAt == null || now - closedAt > SHUT_S)) {
    const last = bars.length ? bars[bars.length - 1].c : isNum(t.exit) ? t.exit : p.entry;
    finish(p, "coach", last, closedAt ?? now);
  }
  return p;
}

/** The log with this position in it, finished trades newest first and no more than are kept. */
export function withPosition(doc: PilotDoc, p: PilotPos): PilotDoc {
  const rest = doc.positions.filter((x) => x.id !== p.id);
  const live = [...rest.filter((x) => x.state !== "done"), ...(p.state !== "done" ? [p] : [])];
  const done = [...rest.filter((x) => x.state === "done"), ...(p.state === "done" ? [p] : [])].sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  let unfilled = 0;
  const kept = done.filter((x) => wasFilled(x) || ++unfilled <= KEEP_UNFILLED);
  return { ...doc, positions: [...live, ...kept] };
}

const NEVER_IN = ["cancelled", "expired", "missed"];
/** Whether a finished position was ever in the market. */
export const wasFilled = (p: PilotPos): boolean => p.state !== "waiting" && !(p.state === "done" && NEVER_IN.includes(p.how ?? ""));

/** What a running position would make closed now, after its costs and those of getting out. Null without a price. */
export function openNet(p: PilotPos, mark: number | undefined): number | null {
  if (p.state !== "open" || !isNum(mark)) return null;
  const out = { ...p };
  take(out, out.left, mark, false);
  return netOf(out);
}

/** Which part of the record is looked at. The pilot itself trades every coach whatever is chosen here. */
export interface PilotView {
  book?: PilotBook | null;
  /** Coaches left out. */
  off?: string[];
}
export const inView = (p: PilotPos, v: PilotView): boolean => (!v.book || bookOf(p) === v.book) && !(v.off ?? []).includes(p.source);

/** The figures of a set of positions, all after costs. */
export interface PilotTally {
  /** Trades that were filled and are finished. */
  n: number;
  wins: number;
  r: number;
  pnl: number;
  /** Fees, slippage and funding paid, open trades included. */
  costs: number;
  open: number;
  /** What the open ones stand at, and what they lose if every stop is hit from here on (0 for one that cannot lose any more). */
  openPnl: number;
  atRisk: number;
  waiting: number;
  /** Most the finished trades gave back from their best, in money. */
  drawdown: number;
  /** The running total at the end of each day a trade finished (UTC), oldest first. */
  curve: { day: string; cumulativeR: number; cumulativePnL: number }[];
}
export function tally(positions: PilotPos[], marks: Record<string, number> = {}): PilotTally {
  const s: PilotTally = { n: 0, wins: 0, r: 0, pnl: 0, costs: 0, open: 0, openPnl: 0, atRisk: 0, waiting: 0, drawdown: 0, curve: [] };
  let top = 0;
  for (const p of [...positions].sort((a, b) => (a.closedAt ?? 0) - (b.closedAt ?? 0))) {
    if (p.state === "waiting") {
      s.waiting++;
      continue;
    }
    if (!wasFilled(p)) continue;
    s.costs += (p.fees ?? 0) + (p.slip ?? 0) + (p.funding ?? 0);
    if (p.state === "open") {
      s.open++;
      s.openPnl += openNet(p, marks[p.instrument]) ?? netOf(p);
      s.atRisk += Math.max(0, -(openNet(p, p.stop) ?? 0));
      continue;
    }
    const net = netOf(p);
    s.n++;
    if (net > 0) s.wins++;
    s.r += p.r ?? 0;
    s.pnl += net;
    top = Math.max(top, s.pnl);
    s.drawdown = Math.max(s.drawdown, top - s.pnl);
    const day = new Date((p.closedAt ?? 0) * 1000).toISOString().slice(0, 10);
    if (s.curve.at(-1)?.day === day) s.curve.pop();
    s.curve.push({ day, cumulativeR: cents(s.r), cumulativePnL: cents(s.pnl) });
  }
  for (const k of ["r", "pnl", "costs", "openPnl", "atRisk", "drawdown"] as const) s[k] = cents(s[k]);
  return s;
}
/** The ways a trade is come by, each counted apart. */
export type PilotWay = "clear" | "inferred" | "confirm" | "limit";
export const wayOf = (p: PilotPos): PilotWay => p.strategy ?? (p.tier === 1 ? "clear" : "inferred");

/** One line of why a trade is on: what it says, and where that comes from when there is a page for it. */
export interface PilotReason {
  what: string;
  text: string;
  link?: string;
}
const word = (x: unknown): string => (typeof x === "string" ? x.trim() : "");
const https = (x: unknown): string | undefined => (/^https:\/\/[^\s"'<>]+$/.test(word(x)) ? word(x) : undefined);
const both = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : (xs[0] ?? ""));

/** The level a trade of the pilot's own was built from, as the coach posted it. */
export function levelOf(p: PilotPos, calls: CallDoc[]): { call: CallDoc; item: CallItem; level: CallLevel } | null {
  const [, , source, instrument, date, price] = p.id.split(":");
  for (const call of calls) {
    if (call.source !== source || call.date !== date) continue;
    for (const item of call.items ?? []) {
      const level = item.instrument === instrument ? (item.levels ?? []).find((l) => String(l.price) === price) : undefined;
      if (level) return { call, item, level };
    }
  }
  return null;
}

/**
 * Why a trade is on, from the coach's post to the pilot's fill: what he saw, what sets it off, what ends it, which
 * numbers are his and which were worked out and how, what he has done since, and how the pilot got in. In his and
 * the scan's own words where there are any; a line with nothing behind it is left out.
 */
export function pilotReasons(p: PilotPos, t: CoachTrade | null | undefined, calls: CallDoc[] = []): PilotReason[] {
  const out: PilotReason[] = [];
  const add = (what: string, text: string, link?: string) => void (text && out.push({ what, text, ...(link ? { link } : {}) }));
  if (p.strategy) {
    const from = levelOf(p, calls);
    if (from) {
      add("Level", [word(from.level.label), word(from.level.note)].filter(Boolean).join(" · "), https(from.item.link) ?? https(from.call.link));
      add("Coach's read", [word(from.item.bias), word(from.item.context)].filter(Boolean).join(". "));
    }
    add("Coach gave", "The level only");
    add(
      "Worked out",
      p.strategy === "confirm"
        ? "Entry, stop and exit, by his candle rule: a candle turned at the level in New York hours, entry at half of it, stop behind the turn, trailed from +1R"
        : "Entry, stop and exit: an order resting at the edge of the box, stop 1.5 average candles behind it, trailed from +1R",
    );
  } else if (t) {
    const c = coachOnly(t);
    add("Setup", [word(c.setup), word(c.tf)].filter(Boolean).join(" · ") || word(c.headline), https(c.link));
    add("Trigger", word(c.trigger));
    add("Ends if", word(c.invalidation));
    const parts = (["entry", "stop", "target"] as const).filter((k) => k !== "target" || p.target != null);
    add("Coach gave", both(parts.filter((k) => !isInferred(c, k))));
    add("Worked out", both(parts.filter((k) => isInferred(c, k))));
    add("How it was read", word(c.note), https(c.chart));
    add("On his chart", word(c.scanNote));
    for (const e of tradeEvents(c)) if (e.text) add(new Date(e.at).toISOString().slice(5, 16).replace("T", " "), e.text, https(e.link));
  }
  const how =
    p.state === "waiting"
      ? p.via === "trigger" ? "Waiting for the trigger" : p.via === "stop" ? "Waiting for price to break the entry" : "Resting at the entry"
      : !wasFilled(p) ? "Never filled"
      : p.chased ? "In at the market after his post"
      : "Filled at the entry";
  add("Pilot", `${how}${p.tier === 2 ? ", half risk" : ""}`);
  return out;
}
