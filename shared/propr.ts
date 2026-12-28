/**
 * The pilot's crypto trades as Propr orders: whether a coach's trade may be taken on a prop account, how large, and
 * the exact orders Propr's API would be sent.
 *
 * Test mode (server/propr.ts) only writes each decision down; server/propr-live.ts sends them, once switched on.
 *
 * The limits are tighter than the account's own (a one-step challenge ends at 3% lost in a day or 6% in all), since
 * a breach is final and counts open losses.
 */
import { HL_TRADFI } from "./call-sheet";
import { initialStop, isInferred, laterTargets, ownOf, postedAtSec, stopAt, stopPath, tradeEvents, withCond } from "./call-sheet-trades";
import type { CoachTrade } from "./call-sheet-view";
import { HL_MIN_NOTIONAL, hlPrice, hlSize, hlWire, sizeHlPlan } from "./hl-orders";
import { firstOf, pilotPlan, type PilotPos } from "./pilot";
import { OTHER } from "./propr-other";

export const PROPR_LIMITS = {
  /** Of the account's size, on one trade. Half when something in the call was inferred. */
  risk: 0.004,
  /** Lost since midnight UTC, when Propr's day starts: nothing new until the next. */
  dayLoss: 0.02,
  /** Of the account's size, held as margin by everything at once. */
  margin: 0.5,
  /** A call the coach is already in is his trade as it began for this long; after it, only if he has not touched it since. */
  staleOpenMs: 15 * 60_000,
  /** Any call without a time it is good for, by its age (`tooOld`). */
  staleWaitMs: 7 * 24 * 3600_000,
  /** A waiting call's order goes out when price is this near, and comes back when it is `leave` away: near enough that a spike finds it there. */
  near: 0.1,
  leave: 0.15,
  /** How far price may have gone from the entry towards the target, in R, when the coach is already in. */
  drift: 0.25,
  /** The coach is in: the order goes in at the price now, this far through it so that it fills. */
  cross: 0.002,
  /**
   * The coach is in and price is on its way to his stop, as a share of the way: full risk up to `lateFull`, half of it
   * with every further `lateHalves`, and nothing from `lateNone` on (the owner's rule, 28 Dec 2026): it waits for price to
   * come back, unless the stop was touched.
   */
  lateFull: 0.5,
  lateHalves: 0.1,
  lateNone: 0.9,
} as const;

/** The share of its risk a trade the coach is in goes in at, `gone` of the way from his entry to his stop. */
export const lateShare = (gone: number): number => (gone >= PROPR_LIMITS.lateNone ? 0 : 0.5 ** (Math.max(0, gone - PROPR_LIMITS.lateFull) / PROPR_LIMITS.lateHalves));

/** The reason of a call the coach is in with price too far on its way to his stop: it waits. */
export const NEAR = "price is too near the stop";

/** Propr's fee on each fill, resting or not. In and out it is 0.15% of the position, which a near stop feels. */
export const PROPR_FEE = 0.00075;

/** What Propr's API answers for leverage where it was not asked: 5 on BTC and ETH, 2 on every other coin. */
export const proprLeverage = (coin: string): number => (coin === "BTC" || coin === "ETH" ? 5 : 2);

export interface ProprMarket {
  /** Hyperliquid's name, case as the venue writes it. */
  coin: string;
  szDecimals: number;
  mid: number;
  /** What the account is set to on this coin, when it was asked. */
  leverage?: number;
  /** A market beside crypto: traded small, at the fee its own test paid. */
  other?: { fee: number };
}
export interface ProprTicket {
  coin: string;
  side: "long" | "short";
  entry: number;
  stop: number;
  target: number | null;
  size: number;
  /** Dollars lost at the stop, fees in and out included. */
  risk: number;
  /** The coach's first target where he has a separate one beyond it (`target`): `FIRST_SHARE` comes off here. */
  part?: number;
  /** The part of the usual risk its coach is set to that this one was sized at (1 left out). */
  share?: number;
  /** The coach was already in: taken at the price then, not at his entry. */
  market?: true;
  /**
   * A zone sold or bought in parts: `entry` and `size` are the first order, these the ones resting beyond it, and
   * `risk` what is lost at the stop with every one of them filled.
   */
  rungs?: { entry: number; size: number }[];
}
/** One call, decided once. `why` says what kept it out. */
export interface ProprDecision {
  id: string;
  at: string;
  source: string;
  instrument: string;
  side: string;
  ticket: ProprTicket | null;
  why: string | null;
}
export interface ProprDoc {
  size: number;
  /** Seconds: calls posted before this are not looked at. */
  from: number;
  decisions: ProprDecision[];
}
/** Decisions kept of each sort, so refusals never push out a trade still running. */
const KEEP = 300;
export const withDecision = (doc: ProprDoc, d: ProprDecision): ProprDoc => {
  const left = { taken: KEEP, refused: KEEP };
  return { ...doc, decisions: [d, ...doc.decisions.filter((x) => x.id !== d.id)].filter((x) => left[x.ticket ? "taken" : "refused"]-- > 0) };
};
/** Calls older than this are not looked at: any is too late by then, and its decision may no longer be kept. */
export const PROPR_LOOK_MS = 48 * 3600_000;

export interface ProprBook {
  /** Dollars at risk now, resting orders included. */
  openRisk: number;
  /** The part of it that is filled. Left out, all of it counts as filled. */
  filled?: number;
  /** Dollars held as margin. */
  margin: number;
  /** Dollars made (or lost, negative) by trades closed since midnight UTC. */
  day: number;
  /** Of today's result and of the one in all, the loss (zero or negative) that `openRisk` does not hold already: what is closed, and what nobody follows. */
  lost?: number;
  lostAll?: number;
  /** The sides each coin is taken on. */
  sides: Map<string, Set<"long" | "short">>;
  /** Where another trade may join those on: "BTC long". Only ones followed here are on there, and what each holds is known. */
  joins?: Set<string>;
  /** The plans being worked, to tell a coach's plan told again from another one. */
  plans?: { source: string; coin: string; side: string; entry: number; stop: number }[];
}
export const takeSide = (book: Pick<ProprBook, "sides">, coin: string, side: "long" | "short"): void => {
  const on = book.sides.get(coin);
  if (on) on.add(side);
  else book.sides.set(coin, new Set([side]));
};
/** What is on or rests on the coin that keeps a trade out, or null. */
function sideTaken(book: ProprBook, coin: string, side: "long" | "short", t: CoachTrade, plan: { entry: number; stop: number }): string | null {
  const on = book.sides.get(coin);
  // A coach's levels stay one order a market. The same coach with the same prices, or nearly, is his plan told again.
  const again = book.plans?.some((p) => p.coin === coin && p.side === side && p.source !== "you" && p.source === t.source && Math.abs(p.entry - plan.entry) <= Math.abs(plan.entry - plan.stop) / 4 && Math.abs(p.stop - plan.stop) <= Math.abs(plan.entry - plan.stop) / 4);
  if (on?.has(side) && (!book.joins?.has(`${coin} ${side}`) || t.id.startsWith("lv:") || again)) return `already ${side} ${coin}`;
  // Propr nets the two sides: a short sold beside a long closes the long.
  const other = side === "long" ? "short" : "long";
  return on?.has(other) ? `opposes the ${other} on ${coin}` : null;
}

/**
 * Where the test account stands: the trades it took, followed through the pilot's own paper positions of the same
 * calls. A call the pilot has no position for yet counts in full, for as long as a call is looked at at all.
 */
export function proprBook(doc: ProprDoc, positions: PilotPos[], nowMs: number): ProprBook {
  const byId = new Map(positions.map((p) => [p.id, p]));
  const midnight = Math.floor(nowMs / 86_400_000) * 86_400;
  const book: ProprBook = { openRisk: 0, margin: 0, day: 0, sides: new Map() };
  for (const { id, at, ticket: t } of doc.decisions) {
    if (!t) continue;
    const p = byId.get(id);
    if (!p && nowMs - Date.parse(at) > PROPR_LOOK_MS) continue;
    if (p?.state === "done") {
      if ((p.closedAt ?? 0) >= midnight) book.day += (p.r ?? 0) * t.risk;
      continue;
    }
    const per = p ? Math.abs(p.entry - p.stop0) : 0;
    // A stop moved to the entry or past it leaves nothing at risk.
    const still = p && per > 0 ? Math.max(0, ((p.side === "long" ? 1 : -1) * (p.entry - p.stop)) / per) * p.left : 1;
    book.openRisk += t.risk * still;
    book.margin += ((t.size * t.entry) / proprLeverage(t.coin)) * (p?.left ?? 1);
    takeSide(book, t.coin, t.side);
  }
  return book;
}

/** When a call was made (seconds): its minute, or the start of its day when that is all it has. */
export function saidSec(t: CoachTrade): number | null {
  const day = typeof t.date === "string" ? Date.parse(`${t.date}T00:00:00Z`) : NaN;
  return postedAtSec(t) ?? (Number.isFinite(day) ? day / 1000 : null);
}
/** Past the time the call was good for, where it has one. */
export const expired = (t: CoachTrade, nowMs: number): boolean => typeof t.expiresAt === "string" && Date.parse(t.expiresAt) < nowMs;
/**
 * When the coach got into a plan he gave before (ms), or null when the call does not say: it needs the time of the plan
 * and a later one, to the minute, for his entry. A call updated without that keeps the plan's own time in both, or in
 * one. A time without its zone, or one still to come, is no time of his either.
 */
export function gotInAt(t: CoachTrade, nowMs: number): number | null {
  const plan = typeof t.postedAt === "string" ? Date.parse(t.postedAt) : NaN;
  const at = typeof t.openedAt === "string" && /T.*(Z|[+-]\d\d:?\d\d)$/i.test(t.openedAt) ? Date.parse(t.openedAt) : NaN;
  return at >= Math.floor(plan / 60_000) * 60_000 + 60_000 && at <= nowMs ? at : null;
}
/** How long after the coach got in his word still takes up a plan that had been put aside. */
const TAKE_UP_MS = 24 * 3600_000;
/** Whether a call is one the coach himself lately got into, and says when: a price replay's word is not his. */
export const hisEntry = (t: CoachTrade, nowMs: number): boolean => t.status === "open" && t.resolvedBy !== "price" && nowMs - (gotInAt(t, nowMs) ?? -Infinity) < TAKE_UP_MS;
/** Out of time by its own word. Not where the coach himself got in and it was seen (`inAt`) after that: the time was the plan's, and he is in. */
export const ranOut = (t: CoachTrade, nowMs: number, inAt = 0): boolean => expired(t, nowMs) && !(hisEntry(t, nowMs) && inAt > Date.parse(String(t.expiresAt)));
/**
 * Too old to get in on: a waiting call past the time it is good for, as on the paper pilot; any other a week after it
 * was given (`postedMs`), or after the coach got in (`inAt`) where he let it wait longer.
 */
export function tooOld(t: CoachTrade | null, postedMs: number, nowMs: number, inAt = 0): boolean {
  const timed = !!t && Number.isFinite(Date.parse(String(t.expiresAt ?? "")));
  if (timed && t.status === "planned") return expired(t, nowMs);
  return nowMs - (timed ? Math.max(postedMs, inAt) : postedMs) > PROPR_LIMITS.staleWaitMs;
}
/**
 * What ended a waiting plan before it was sent, on the candles since it was given: price at its entry, and then at its
 * stop or target. A candle that shows entry and stop is the stop; its target counts from the candle after. With a
 * condition (`g`), from the first candle that can have met it: not later than it was met.
 */
export function endedSince(all: { h: number; l: number; c: number }[], plan: { side: string; entry: number; stop: number; target?: number | null }, g: ReturnType<typeof triggerOf> = null): "stop" | "target" | null {
  const long = plan.side === "long";
  const met = g ? all.findIndex((b) => (g.dir === "above" ? (g.close ? b.c : b.h) >= g.price : (g.close ? b.c : b.l) <= g.price)) : 0;
  const bars = all.slice(Math.max(0, met));
  let inIt = false;
  let was: { h: number; l: number } | null = null;
  for (const b of bars) {
    if (inIt && plan.target != null && (long ? b.h >= plan.target : b.l <= plan.target)) return "target";
    // From whichever side, and between two candles as well.
    inIt ||= Math.min(b.l, was?.l ?? b.l) <= plan.entry && Math.max(b.h, was?.h ?? b.h) >= plan.entry;
    was = b;
    if (inIt && (long ? b.l <= plan.stop : b.h >= plan.stop)) return "stop";
  }
  return null;
}
/** A waiting call whose entry price is still far away: nothing to send yet. */
export const waitsFar = (t: CoachTrade, mid: number): boolean => t.status === "planned" && typeof t.entry === "number" && Math.abs(t.entry - mid) > PROPR_LIMITS.near * mid;
/** The coach has moved his stop or taken some off: the trade that is left is not the one he entered. */
export const touched = (t0: CoachTrade, nowMs: number): boolean => {
  const t = { ...t0, own: undefined };
  return tradeEvents(t).some((e) => e.kind === "tp" || e.kind === "close") || stopAt(stopPath(t), nowMs / 1000) !== initialStop(t);
};

export type CloseTf = "15m" | "30m" | "1h" | "2h" | "4h" | "8h" | "12h" | "1d" | "1w";
export const CLOSE_MS: Record<CloseTf, number> = { "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000, "2h": 7_200_000, "4h": 14_400_000, "8h": 28_800_000, "12h": 43_200_000, "1d": 86_400_000, "1w": 604_800_000 };
/** The candles a timeframe is put together from, where the feed has none of its own: a close of it is the close of the last of them. */
export const CLOSE_FROM: Partial<Record<CloseTf, CloseTf>> = { "30m": "15m", "2h": "1h", "8h": "4h", "12h": "4h", "1w": "1d" };
/** Whether a candle that ends at `endMs` (UTC) closes the timeframe too. A week ends as Monday begins; the rest count from midnight. */
export const closesTf = (endMs: number, tf: CloseTf): boolean => (tf === "1w" ? (endMs - 4 * 86_400_000) % CLOSE_MS["1w"] === 0 : endMs % CLOSE_MS[tf] === 0);
const LOWER: Record<CloseTf, CloseTf> = { "1w": "1d", "1d": "4h", "12h": "4h", "8h": "2h", "4h": "1h", "2h": "1h", "1h": "15m", "30m": "15m", "15m": "15m" };
/** The timeframe a condition names, or null: the one he means is never swapped for another without a word. */
export function namedTf(said: string): CloseTf | null {
  const tfs: [RegExp, CloseTf][] = [
    [/\b(w1|1w|weekly)\b/i, "1w"],
    [/\b(d1|1d|daily)\b/i, "1d"],
    [/\b(h12|12h|12[- ]?(hr|hour)s?)\b/i, "12h"],
    [/\b(h8|8h|8[- ]?(hr|hour)s?)\b/i, "8h"],
    [/\b(h4|4h|4[- ]?(hr|hour)s?)\b/i, "4h"],
    [/\b(h2|2h|2[- ]?(hr|hour)s?)\b/i, "2h"],
    [/\b(h1|1h|hourly|1[- ]?(hr|hour))\b/i, "1h"],
    [/\b(m30|30m|30[- ]?min(ute)?s?)\b/i, "30m"],
    [/\b(m15|15m|15[- ]?min(ute)?s?)\b/i, "15m"],
  ];
  return tfs.find(([re]) => re.test(said))?.[1] ?? null;
}
/** His trend, the moving band, and not a trendline he drew: "downtrend" and "uptrend" are lines on his chart. */
const saysTrend = (said: string) => /\btrend\b/i.test(said);
/** What counts as a reclaim: so many finished candles of `tf` beyond the price, and for some the lower timeframe's 200 EMA flipped too. */
export interface Reclaim {
  tf: CloseTf;
  closes: number;
  ema?: CloseTf;
  /** The level is his trend, the 13/25/32 EMA band of `tf`: worked out again on every candle, not the price it was at when he said it. */
  band?: true;
}
/**
 * How each coach defines a reclaim, from his rule card. One whose card says nothing of it: a close on the timeframe he names.
 * - Trend flips: a close beyond the band AND the next timeframe down's 200 EMA flipped (H4 uses H1, D1 uses H4).
 * - "A reclaim with closes": two of them.
 * - Acceptance of 15 to 30 minutes beyond the level: two 15-minute closes when he names no timeframe.
 * - A trend reclaim without the second condition: a close beyond the band alone.
 * - Levels judged on their own timeframe: the four-hour close when none is named.
 */
export function reclaimOf(t: CoachTrade): Reclaim | null {
  // The owner's own condition is checked as he set it, not by a coach's habits.
  if (t.condBy === "you") return (t.condRule as Reclaim | null | undefined) ?? null;
  const said = `${typeof t.trigger === "string" ? t.trigger : ""} ${typeof t.tf === "string" ? t.tf : ""}`;
  if (!/reclaim|flip|clos(e|es|ing)|accept/i.test(said)) return null;
  const named = namedTf(said);
  const coach = String(t.source ?? "");
  if (/pierre/.test(coach)) return { tf: named ?? "4h", closes: 1, ema: LOWER[named ?? "4h"], ...(saysTrend(said) ? { band: true as const } : {}) };
  // The same 13/25/32 trend, taken on its own: a close beyond it on the timeframe he names, the hourly one otherwise.
  if (/krillin/.test(coach) && saysTrend(said)) return { tf: named ?? "1h", closes: 1, band: true };
  // A level is judged on its own timeframe; with none named, the four-hour close these two trade from.
  if (/cred|loma/.test(coach)) return { tf: named ?? "4h", closes: 1 };
  if (/daniel/.test(coach)) return { tf: named ?? "15m", closes: 2 };
  // Acceptance is 15 to 30 minutes beyond the level: two 15-minute closes, whether he names neither, the one or the other.
  if (/igor/.test(coach)) return !named || named === "15m" || named === "30m" ? { tf: "15m", closes: 2 } : { tf: named, closes: 1 };
  return { tf: named ?? "1h", closes: 1 };
}
/** The EMA of a run of closes, oldest first; null with too few to mean anything. */
export function emaOf(closes: number[], n: number): number | null {
  if (closes.length < n) return null;
  const k = 2 / (n + 1);
  let e = closes.slice(0, n).reduce((s, x) => s + x, 0) / n;
  for (const c of closes.slice(n)) e = c * k + e * (1 - k);
  return e;
}
export const ema200 = (closes: number[]): number | null => emaOf(closes, 200);
/** How many candles the band is read from: enough for its slowest average to have settled. */
export const BAND_BARS = 200;
/** The far edge of the 13/25/32 EMA band, the one a close has to get beyond; null with too little history. */
export function trendBand(closes: number[], dir: "above" | "below"): number | null {
  const es = [13, 25, 32].map((n) => emaOf(closes, n));
  if (es.some((e) => e == null) || closes.length < 96) return null;
  return dir === "above" ? Math.max(...(es as number[])) : Math.min(...(es as number[]));
}
/** Whether the reclaim has printed. `bars` and `lower` are finished candles' closes, oldest first. */
export function reclaimMet(r: Reclaim, price: number, dir: "above" | "below", bars: number[], lower: number[]): boolean {
  const past = (c: number, level: number) => (dir === "above" ? c > level : c < level);
  const level = r.band ? trendBand(bars, dir) : price;
  const last = bars.slice(-r.closes);
  if (level == null || last.length < r.closes || !last.every((c) => past(c, level))) return false;
  if (!r.ema) return true;
  const e = ema200(lower);
  return e != null && past(lower[lower.length - 1], e);
}
/** In words, for the page: "4h close above 92, 1h above its 200 EMA". */
export const reclaimSays = (r: Reclaim, price: string, dir: "above" | "below"): string =>
  `${r.closes > 1 ? `${r.closes} ${r.tf} closes` : `${r.tf} close`} ${dir} ${r.band ? `the ${r.tf} trend (${price})` : price}${r.ema ? `, ${r.ema} ${dir} its 200 EMA` : ""}`;

/** The price a waiting call's own condition names ("above 92"), where it points the trade's way, and what a reclaim of it takes. */
export function triggerOf(t: CoachTrade): { price: number; dir: "above" | "below"; close?: Reclaim } | null {
  const dir = t.side === "long" ? "above" : t.side === "short" ? "below" : null;
  if (!dir || typeof t.triggerPrice !== "number" || !(t.triggerPrice > 0) || t.triggerDir !== dir) return null;
  const close = reclaimOf(t);
  return { price: t.triggerPrice, dir, ...(close ? { close } : {}) };
}
export const triggerHit = (t: CoachTrade, mid: number): boolean => {
  const g = triggerOf(t);
  return !g || (g.dir === "above" ? mid >= g.price : mid <= g.price);
};

/**
 * A waiting call as it is traded here: the owner's own entry, stop, target and condition, where they set one since
 * this began (a time on each), in place of what was read from the coach. `stopBy` and `targetBy` say which are
 * his. The size stays as the call was read: what the owner gives does not make it a full-size trade. A call the
 * coach is in is his.
 */
export function proprCall(t: CoachTrade): CoachTrade {
  if (t.status !== "planned") return t;
  const own = ownOf(t);
  const at = own.at ?? {};
  const c = withCond(t);
  const up = t.side === "long";
  const price = (k: "entry" | "stop" | "target") => (at[k] && typeof own[k] === "number" && own[k]! > 0 ? own[k]! : null);
  const entry = price("entry");
  const stop = price("stop");
  const from = entry ?? (typeof c.entry === "number" ? c.entry : null);
  // A target on the wrong side of the entry is not one: the coach's stays.
  const target = price("target") != null && from != null && (up ? price("target")! > from : price("target")! < from) ? price("target") : null;
  if (entry == null && stop == null && target == null && c === t) return t;
  return { ...c, inferred: t.inferred, ...(entry != null ? { entry } : {}), ...(stop != null ? { stop, stopInitial: stop, stopBy: "you" } : {}), ...(target != null ? { target, targetBy: "you" } : {}) };
}

/** The coach who works his zone in parts, and from when his new calls are treated so. */
const LADDER = { source: /^haven-loma$/, from: Date.UTC(2026, 11, 25) / 1000 };
/** The owner's split of such a zone: this share at its near edge, the rest in equal parts at these shares of the way to its far edge. */
export const LADDER_PARTS = { first: 1 / 3, at: [0.25, 0.5, 0.75] } as const;
const hisWay = (t: CoachTrade): boolean => LADDER.source.test(String(t.source ?? "")) && (saidSec(t) ?? 0) >= LADDER.from;
/** What comes off at that coach's first of two targets, percent, and where he says "some" without a share: he takes 40 to 60. */
export const FIRST_SHARE = 50;
/** From here on, times the way to the first, a further target is one of its own. Nearer, the two are the ends of one area (735 to 720). */
const SEPARATE = 1.5;
/** From when (ms) his trades are sent so. The ones on before go whole at the target they were sent with, as the owner wants. */
const STEPS_FROM = Date.UTC(2026, 11, 28, 12);
/** Whether a trade, sent at `at` (ms), is that coach's, who takes his profit in steps. */
export const inSteps = (source: string, at: number): boolean => LADDER.source.test(source) && at >= STEPS_FROM;
/**
 * That coach's two targets, where he gave two and not the ends of one area: some comes off at `first`, the rest at
 * `last`. Null where all of it goes at the one target, as for any other coach, or where the owner set the target.
 */
export function twoTargets(t: CoachTrade): { first: number; last: number } | null {
  const plan = pilotPlan(t);
  if (!hisWay(t) || !plan || plan.target == null || t.targetBy === "you") return null;
  const way = (x: number) => (plan.side === "long" ? 1 : -1) * (x - plan.entry);
  const near = way(plan.target);
  const last = laterTargets(t).filter((x) => way(x) >= near * SEPARATE).sort((a, b) => way(a) - way(b))[0];
  return near > 0 && last != null ? { first: plan.target, last } : null;
}
const ladders = (t: CoachTrade): boolean => (t.status === "planned" || t.status === "open") && hisWay(t);
/** Where the stop on the book sits when the coach gets out on a candle's close: this many of his risk from his entry, to three figures (865 for 822.5 and 846, as the owner put it). */
export const CLOSE_STOP_R = 1.8;
const CLOSE_TF: Record<string, CloseTf> = { h1: "1h", h2: "2h", h4: "4h", d1: "1d", "1h": "1h", "2h": "2h", "4h": "4h", "1d": "1d" };
/** "H4 close above 846", and nothing else on the line. */
const closeLine = (text: unknown): { tf: CloseTf; price: number; dir: "above" | "below" } | null => {
  const said = /^\s*(H1|H2|H4|D1|1h|2h|4h|1d)\s+close\s+(above|below)\s+\$?(\d[\d,]*(?:\.\d+)?)\s*$/i.exec(String(text ?? ""));
  const price = said ? Number(said[3].replace(/,/g, "")) : 0;
  return said && price > 0 ? { tf: CLOSE_TF[said[1].toLowerCase()], price, dir: said[2].toLowerCase() as "above" | "below" } : null;
};
/**
 * That coach's stop where it is a candle closing beyond a price, said in one plain line ("H4 close above 846") that
 * names his stop: he is out on that close, and the stop resting on the book is a wider one for a price that runs
 * before the candle ends. Null for anything said another way: then his stop is a price, as ever.
 */
export function closeStop(t: CoachTrade): { tf: CloseTf; price: number; dir: "above" | "below"; hard: number } | null {
  if (!hisWay(t) || (t.side !== "long" && t.side !== "short") || typeof t.entry !== "number") return null;
  const said = closeLine((t as { invalidation?: unknown }).invalidation);
  const stop = initialStop(t);
  if (!said || stop == null) return null;
  const { tf, price, dir } = said;
  if (Math.abs(price - stop) > stop * 1e-9 || dir !== (t.side === "short" ? "above" : "below")) return null;
  const per = Math.abs(stop - t.entry);
  if (!(per > 0) || (t.side === "short" ? stop <= t.entry : stop >= t.entry)) return null;
  // To three figures (865, not 864.8) where that stays between 1.5 and 2.2 of his risk from his entry; as reckoned otherwise.
  const exact = t.entry + (t.side === "short" ? 1 : -1) * CLOSE_STOP_R * per;
  const round = Number(exact.toPrecision(3));
  const far = Math.abs(round - t.entry) / per;
  return { tf, price, dir, hard: far >= 1.5 && far <= 2.2 ? round : exact };
}
/** His close rule as a running trade holds it: the candle, the price, the stop on the book, and once he moved it, from when (ms). */
export type SoftStop = { tf: string; price: number; hard: number; from?: number };
/**
 * The same rule after he moved his stop and gave the new one as a candle's close too: his last move, its text one
 * plain line that names its price. The book's stop keeps its distance beyond the close (0.8 of his first risk), and
 * is never farther than the one held (`held`: on the book now). A move said any other way is a price, as ever: null.
 */
export function movedClose(t: CoachTrade, soft: SoftStop, held: number | null, nowMs: number): SoftStop | null {
  if (!hisWay(t) || t.stopBy === "you" || typeof t.entry !== "number") return null;
  const last = tradeEvents(t).filter((e) => e.kind === "stop" && Date.parse(e.at) <= nowMs).at(-1);
  const said = last ? closeLine(last.text) : null;
  const first = initialStop(t);
  const short = t.side === "short";
  if (!last || !said || first == null || Math.abs(said.price - last.price!) > said.price * 1e-9 || said.dir !== (short ? "above" : "below")) return null;
  const from = Date.parse(last.at);
  // The rule it already holds: taken before, or said again. Nothing has moved.
  if (Math.abs(soft.price - said.price) <= said.price * 1e-9 && soft.tf === said.tf) return null;
  const beyond = (a: number, b: number) => (short ? a > b : a < b);
  // Past the stop on the book it would never be reached: that one stands.
  if (!beyond(soft.hard, said.price)) return null;
  const per = Math.abs(first - t.entry);
  const exact = said.price + (short ? 1 : -1) * (CLOSE_STOP_R - 1) * per;
  const round = Number(exact.toPrecision(3));
  const far = (Math.abs(round - said.price) / per) * (beyond(round, said.price) ? 1 : -1);
  let hard = far >= 0.5 && far <= 1.2 ? round : exact;
  for (const x of [soft.hard, held]) if (x != null && beyond(hard, x)) hard = x;
  return { tf: said.tf, price: said.price, hard, from };
}
/**
 * The zone such a call is entered across: `near` is the edge price reaches first, `far` the one toward the stop.
 * Null for any other call, and for a zone that does not lie between the stop and the target.
 */
export function ladderZone(t: CoachTrade): { near: number; far: number } | null {
  if (!ladders(t) || (t.side !== "long" && t.side !== "short")) return null;
  const z = (t as { entryZone?: unknown }).entryZone;
  if (!Array.isArray(z) || z.length !== 2 || !z.every((x) => typeof x === "number" && x > 0) || z[0] === z[1]) return null;
  const [lo, hi] = [Math.min(z[0], z[1]), Math.max(z[0], z[1])];
  const stop = initialStop(t);
  if (stop == null || !(t.side === "long" ? stop < lo : stop > hi)) return null;
  return t.side === "long" ? { near: hi, far: lo } : { near: lo, far: hi };
}
/**
 * Whether a call not yet traded is held back from Propr until the owner lets it go: one saved with `hold`, or a new call
 * of the coach who works a zone that names no zone to work. The owner's own word (`own.hold`) stands over both.
 */
export function proprHeld(t: CoachTrade): boolean {
  // Also once the coach is in: it is not taken at the price now behind the owner's back.
  if (t.status !== "planned" && t.status !== "open") return false;
  const mine = ownOf(t).hold;
  if (typeof mine === "boolean") return mine;
  return t.hold === true || (ladders(t) && !ladderZone(t));
}

/** A timeframe not said is told by the stop: this near the entry, it is a low one. */
const LTF_STOP = 0.01;
/** A trade on a chart under an hour, or called a scalp or intraday one. */
function lowTf(t: CoachTrade, entry: number, stop: number): boolean {
  const tf = typeof t.tf === "string" ? t.tf : "";
  if (/\b(ltf|scalp|intraday|m\d+|\d+ ?(m|mins?|minutes?))\b/i.test(tf)) return true;
  if (/\b([hdw]\d+|\d+ ?(h|hrs?|hours?|d|days?|w|weeks?)|hourly|daily|weekly|monthly|swing|htf)\b/i.test(tf)) return false;
  return Math.abs(entry - stop) <= LTF_STOP * entry;
}
/** Whether something in the call was worked out and not said by the coach: a price, or the condition it waits for. */
const workedOut = (t: CoachTrade): boolean => isInferred(t, "entry") || isInferred(t, "stop") || isInferred(t, "target") || (Array.isArray(t.inferred) && t.inferred.some((x) => x === "trigger" || x === "tf"));
/** A call on a market beside crypto that gets a crypto trade's risk: his own entry, stop and target, and not on a low timeframe. The owner's own trades say their risk themselves. */
export function clearCall(t: CoachTrade): boolean {
  const plan = pilotPlan(t);
  return !!plan && plan.target != null && !t.id.startsWith("me:") && !workedOut(t) && !lowTf(t, plan.entry, plan.stop);
}
/** How far the owner may scale one call's risk, down and up. */
export const SCALE_MIN = 0.25;
export const SCALE_MAX = 2;
/** How far the owner may set one coach's risk per trade from the usual one, down and up. */
export const COACH_MIN = 0.25;
export const COACH_MAX = 2.5;
/** Both of the owner's words on a size, the one on the call and the one on its coach: together no more than a coach may be set to. */
const times = (scale: number, share: number): number => Math.min(COACH_MAX, Math.min(SCALE_MAX, Math.max(SCALE_MIN, scale)) * share);
/** The owner's dollars for a coach on an account of `size`, against the usual risk. 1 for a coach he set nothing for. */
export function coachShare(sizes: Record<string, number> | undefined, source: string, size: number): number {
  const usd = sizes && Object.prototype.hasOwnProperty.call(sizes, source) ? sizes[source] : null;
  if (typeof usd !== "number" || !(usd > 0) || !(size > 0)) return 1;
  return Math.min(COACH_MAX, Math.max(COACH_MIN, usd / (size * PROPR_LIMITS.risk)));
}

/** A reason that passes: the call is looked at again, not put aside. */
export const proprLater = (why: string | null): boolean => !!why && /^(no live price|needs too much margin|could pass the loss limit|the day's loss limit is reached|already (long|short) |opposes the |waits for a breakout|price is past the breakout|price is past his zone|price is far from his zone|price is too near the stop)/.test(why);

const no = (why: string) => ({ ticket: null, why });
/** The reason of a call that says too little to be traded: it lapses once the call says enough. */
export const NO_PLAN = "no usable entry and stop";
/** The reason of a waiting call with price at its target: the move may be over, unless price was there when he said it. */
export const RAN = "price got to the target first";
/** How long a scalp the coach is in can still be joined. */
const SCALP_MS = 24 * 3600_000;

/**
 * Whether a waiting call is entered as price goes through its entry, not on a pullback to it, as the paper pilot
 * does: one that was seen with price still short of its entry (`broke`), or one whose own condition sits at or
 * short of the entry, so that the condition being met is the breakout. Or one with a first step on the far side of
 * its entry: price comes from there through the entry.
 */
export function breaksIn(t: CoachTrade, plan: { side: "long" | "short"; entry: number }, broke: boolean): boolean {
  // A level is a limit only.
  if (t.status !== "planned" || t.id.startsWith("lv:")) return false;
  const g = triggerOf(t);
  const f = firstOf(t);
  if (f && !g && (plan.side === "long" ? f.price <= plan.entry : f.price >= plan.entry)) return true;
  return broke || (!!g && (plan.side === "long" ? plan.entry >= g.price : plan.entry <= g.price));
}

/**
 * A coach's trade against the rules above: the ticket it would be, or the first reason it is not one. `broke`: the
 * call was seen waiting for price to break its entry. `share`: the coach's own size (`coachShare`). `beyond`: price was
 * past its target already when he said it, so that he waits for it to come back. `inAt`: when he got in (ms), where
 * that was after he gave the plan. `through`: price has been through its entry since his first step, so that a move
 * back past the stop is the end of it, as for any other call.
 */
export function proprJudge(t: CoachTrade, m: ProprMarket | null, size: number, book: ProprBook, nowMs: number, scale = 1, broke = false, share = 1, { beyond = false, inAt, through = false }: { beyond?: boolean; inAt?: number; through?: boolean } = {}): { ticket: ProprTicket | null; why: string | null } {
  const plan = pilotPlan(t);
  if (!plan) return no(NO_PLAN);
  if (!m || (HL_TRADFI[t.instrument] && !m.other)) return no("not a market it trades");
  if (!(m.mid > 0)) return no("no live price");
  if (Array.isArray(t.inferred) && t.inferred.includes("setup")) return no("not a call he made");
  const posted = saidSec(t);
  if (posted == null) return no("no time on the call");
  const waiting = t.status === "planned";
  const age = nowMs - posted * 1000;
  if (tooOld(t, posted * 1000, nowMs, inAt)) return no("seen too late");
  if (!waiting && age > PROPR_LIMITS.staleOpenMs && touched(t, nowMs)) return no("he has changed it since");

  if (!waiting && nowMs - Math.max(posted * 1000, inAt ?? 0) > SCALP_MS && lowTf(t, plan.entry, plan.stop)) return no("seen too late");

  const long = plan.side === "long";
  const dir = long ? 1 : -1;
  const per = Math.abs(plan.entry - plan.stop);
  const two = twoTargets(t);
  // On its way from his first step through the entry: until then it may stand anywhere, past the stop too.
  const f = waiting && !through && breaksIn(t, plan, false) ? firstOf(t) : null;
  if (f && dir * (m.mid - plan.entry) <= 0) return no("waits for a breakout");
  if (dir * (m.mid - plan.stop) <= 0) return no("price is past the stop");
  if (plan.target != null && dir * (m.mid - plan.target) >= 0 && !(waiting && beyond)) return no(waiting ? RAN : "price is past the target");
  const zone = m.other ? null : ladderZone(t);
  // His own entry outside the zone is one price of his: a plain order there, as any call he corrected.
  const his = ownOf(t).at?.entry && typeof ownOf(t).entry === "number" ? ownOf(t).entry! : null;
  if (zone && (his == null || (dir * (his - zone.near) <= 0 && dir * (his - zone.far) > 0))) {
    // The coach is in and has taken some off or moved his stop: what is left is not the trade he entered.
    if (!waiting && touched(t, nowMs)) return no("he has changed it since");
    return laddered(t, plan, { near: his ?? zone.near, far: zone.far }, m, size, book, scale, share);
  }
  if (!waiting && (dir * (m.mid - plan.entry)) / per > PROPR_LIMITS.drift) return no("price has left the entry");
  // A limit on the far side of price fills at once, before the breakout the coach is waiting for: it waits for price to get there.
  if (waiting && dir * (m.mid - plan.entry) < 0) return no("waits for a breakout");
  // Through its entry: a breakout is taken now, at the price now. Run on too far, it waits for price to come back near.
  const now = !waiting || breaksIn(t, plan, broke);
  if (waiting && now && (dir * (m.mid - plan.entry)) / per > PROPR_LIMITS.drift) return no("price is past the breakout");

  // The coach is in, or it broke: taken now, at the price now, as the paper pilot does. Never at his entry on a later retest.
  const late = waiting ? 1 : lateShare((dir * (plan.entry - m.mid)) / per);
  if (!late) return no(NEAR);
  const entry = now ? m.mid * (1 + dir * PROPR_LIMITS.cross) : plan.entry;
  const away = Math.abs(entry - plan.stop);

  const fee = m.other?.fee ?? PROPR_FEE;
  if (m.other) {
    if (Math.abs(plan.entry - m.mid) > OTHER.far * m.mid) return no("its price is not this market's");
    if (2 * fee * entry > away) return no(late < 1 ? NEAR : "the stop is nearer than the fees");
    // Each of these markets is held on its own margin, and is closed when that is gone.
    if (away / entry > 0.8 / (m.leverage ?? 1)) return no("the stop is past where Propr closes it");
  }

  const taken = sideTaken(book, m.coin, plan.side, t, plan);
  if (taken) return no(taken);
  if (book.day <= -PROPR_LIMITS.dayLoss * size) return no("the day's loss limit is reached");

  // Half when a price was worked out, or the condition it waits for was: the scan lists what it inferred.
  const inferred = workedOut(t);
  const sized = (rate: number, of: number) => {
    // The owner's own word on this call's size, within what the limits below still allow.
    const risk = size * rate * (inferred ? 0.5 : 1) * times(scale, of) * late;
    return sizeHlPlan({ asset: 0, szDecimals: m.szDecimals, long, entry, stop: plan.stop, target: two?.last ?? plan.target, risk: (risk * away) / (away + entry * 2 * fee) });
  };
  const roomy = (notional: number) => book.margin + notional / (m.leverage ?? proprLeverage(m.coin)) <= PROPR_LIMITS.margin * size;
  const rate = !m.other || clearCall(t) ? PROPR_LIMITS.risk : OTHER.risk;
  let of = share;
  let z = sized(rate, of);
  // A coach set above the usual size, and no margin for that: the usual size, as he had before, not none.
  if (share > 1 && !z.problems.length && !roomy(z.notional)) z = sized(rate, (of = 1));
  // A near stop on a market with little leverage can need more margin than there is: the small size then, not none.
  if (m.other && clearCall(t) && !z.problems.length && !roomy(z.notional)) z = sized(OTHER.risk, of);
  // Too small for the market only because price is so far on its way: with it back, it is not.
  if (z.problems.length) return no(late < 1 ? NEAR : z.problems[0]);
  const loss = z.loss + z.notional * 2 * fee;
  if (!roomy(z.notional)) return no("needs too much margin");
  return { ticket: { coin: m.coin, side: plan.side, entry: z.entry, stop: z.stop, target: z.target, ...(two ? { part: hlPrice(two.first, m.szDecimals) } : {}), size: z.size, risk: Math.round(loss * 100) / 100, ...(of === 1 ? {} : { share: of }), ...(now ? { market: true as const } : {}) }, why: null };
}

/**
 * A zone worked in parts, as the owner set it for the coach who does: a third at its near edge, or at the price now
 * once price is inside it, and the rest in three equal orders resting on toward its far edge. One stop for all, and
 * the whole of it filled loses what one trade may. `zone.near` is the owner's own entry where he gave one inside it. Price beyond the
 * zone, between it and the stop, waits for price to come back into it.
 */
function laddered(t: CoachTrade, plan: { side: "long" | "short"; entry: number; stop: number; target: number | null }, zone: { near: number; far: number }, m: ProprMarket, size: number, book: ProprBook, scale: number, share: number): { ticket: ProprTicket | null; why: string | null } {
  const long = plan.side === "long";
  const dir = long ? 1 : -1;
  if (dir * (m.mid - zone.far) < 0) return no("price is past his zone");
  // Whether he is in or not: an order is not kept resting for a zone price has left far behind.
  if (Math.abs(zone.near - m.mid) > PROPR_LIMITS.near * m.mid) return no("price is far from his zone");
  const near = zone.near;
  const inside = dir * (m.mid - near) <= 0;
  // Whole anywhere in his zone, but not with the stop all but reached.
  const gone = (px: number) => (dir * (near - px)) / Math.abs(near - plan.stop);
  if (gone(m.mid) >= PROPR_LIMITS.lateNone) return no(NEAR);
  const start = inside ? m.mid : near;
  const first = inside ? m.mid * (1 + dir * PROPR_LIMITS.cross) : near;

  const taken = sideTaken(book, m.coin, plan.side, t, plan);
  if (taken) return no(taken);
  if (book.day <= -PROPR_LIMITS.dayLoss * size) return no("the day's loss limit is reached");

  // The zone is his own: the one price written down for it is not what is traded, so it does not halve the size.
  const inferred = isInferred(t, "stop") || isInferred(t, "target") || (Array.isArray(t.inferred) && t.inferred.some((x) => x === "trigger" || x === "tf"));
  const risk = size * PROPR_LIMITS.risk * (inferred ? 0.5 : 1) * times(scale, share);
  const stop = hlPrice(plan.stop, m.szDecimals);
  const two = twoTargets(t);
  const rest = (1 - LADDER_PARTS.first) / LADDER_PARTS.at.length;
  const parts = [{ px: hlPrice(first, m.szDecimals), w: LADDER_PARTS.first }, ...LADDER_PARTS.at.map((f) => ({ px: hlPrice(start + f * (zone.far - start), m.szDecimals), w: rest }))];
  // What one unit of the whole loses at the stop, fees in and out, every part filled.
  const per = parts.reduce((x, p) => x + p.w * (Math.abs(p.px - stop) + p.px * 2 * PROPR_FEE), 0);
  if (!(per > 0)) return no("stop is at the entry");
  const all = risk / per;
  const z = sizeHlPlan({ asset: 0, szDecimals: m.szDecimals, long, entry: first, stop: plan.stop, target: two?.last ?? plan.target, risk: all * LADDER_PARTS.first * Math.abs(parts[0].px - stop) });
  if (z.problems.length) return no(z.problems[0]);
  // Only parts still beyond the first, on the stop's side of it and well short of the stop, and large enough to be an order.
  const rungs = parts
    .slice(1)
    .map((p) => ({ entry: p.px, size: hlSize(all * p.w, m.szDecimals) }))
    .filter((r) => dir * (r.entry - z.entry) < 0 && dir * (r.entry - stop) > 0 && gone(r.entry) < PROPR_LIMITS.lateNone && r.size * r.entry >= HL_MIN_NOTIONAL);
  const every = [{ entry: z.entry, size: z.size }, ...rungs];
  const loss = every.reduce((x, r) => x + r.size * (Math.abs(r.entry - z.stop) + r.entry * 2 * PROPR_FEE), 0);
  const notional = every.reduce((x, r) => x + r.size * r.entry, 0);
  if (book.margin + notional / (m.leverage ?? proprLeverage(m.coin)) > PROPR_LIMITS.margin * size) return share > 1 ? laddered(t, plan, zone, m, size, book, scale, 1) : no("needs too much margin");
  return { ticket: { coin: m.coin, side: plan.side, entry: z.entry, stop: z.stop, target: z.target, ...(two ? { part: hlPrice(two.first, m.szDecimals) } : {}), size: z.size, risk: Math.round(loss * 100) / 100, ...(share === 1 ? {} : { share }), ...(inside ? { market: true as const } : {}), rungs }, why: null };
}

/** The least the owner may push a call through with, in dollars. */
export const TAKE_MIN = 10;
/**
 * A call the owner pushes through himself, whatever kept it out (price near the stop, a condition not met, held, seen
 * late): in at the price now, for `risk` dollars at the stop, fees in and out included. What stays are the things no
 * wish changes: a stop on the losing side of price, a target still ahead, and a coin the account can take it on.
 * `room`: the most dollars the position may come to; a larger one is cut to that.
 */
export function takeNow(t: CoachTrade, m: ProprMarket | null, risk: number, book: ProprBook, nowMs: number, room = Infinity): { ticket: ProprTicket | null; why: string | null } {
  const plan = pilotPlan(t);
  if (!plan) return no(NO_PLAN);
  if (t.status !== "planned" && t.status !== "open") return no("the coach is out");
  if (saidSec(t) == null) return no("no time on the call");
  if (!m || (HL_TRADFI[t.instrument] && !m.other)) return no("not a market it trades");
  if (!(m.mid > 0)) return no("no live price");
  const long = plan.side === "long";
  const dir = long ? 1 : -1;
  // Where he has moved his stop since, that is the one it would be closed at.
  const his = t.stopBy === "you" ? null : stopAt(stopPath({ ...t, own: undefined }), nowMs / 1000);
  const moved = his != null && his > 0 && dir * (his - plan.stop) > 0;
  const stop = moved ? his : plan.stop;
  if (dir * (m.mid - stop) <= 0) return no("price is past the stop");
  if (plan.target != null && dir * (m.mid - plan.target) >= 0) return no("price is past the target");
  const taken = sideTaken(book, m.coin, plan.side, t, plan);
  if (taken) return no(taken);

  const entry = hlPrice(m.mid * (1 + dir * PROPR_LIMITS.cross), m.szDecimals);
  if (m.other && Math.abs(entry - stop) / entry > 0.8 / (m.leverage ?? 1)) return no("the stop is past where it would be closed for want of margin");
  // Out on a candle's close, the stop on the book is the wider one: the dollars are what is lost there.
  const soft = m.other || moved || t.stopBy === "you" ? null : closeStop(t);
  const last = soft ? hlPrice(soft.hard, m.szDecimals) : hlPrice(stop, m.szDecimals);
  const per = Math.abs(entry - last) + entry * 2 * (m.other?.fee ?? PROPR_FEE);
  const size = Math.min(risk / per, Math.max(0, room) / entry);
  const two = twoTargets(t);
  const z = sizeHlPlan({ asset: 0, szDecimals: m.szDecimals, long, entry, stop, target: two?.last ?? plan.target, risk: size * Math.abs(entry - hlPrice(stop, m.szDecimals)) });
  if (z.problems.length) return no(room < HL_MIN_NOTIONAL ? "needs too much margin" : z.problems[0]);
  return { ticket: { coin: m.coin, side: plan.side, entry: z.entry, stop: z.stop, target: z.target, ...(two ? { part: hlPrice(two.first, m.szDecimals) } : {}), size: z.size, risk: Math.round(z.size * per * 100) / 100, market: true }, why: null };
}

/* -------------------------------- the orders ------------------------------- */

export interface ProprOrder {
  accountId: string;
  /** The API places one order per intent, so the same one sent again after a dropped line is not a second order. */
  intentId: string;
  exchange: "hyperliquid";
  productType: "perp";
  type: "limit" | "stop_market" | "take_profit_limit";
  side: "buy" | "sell";
  positionSide: "long" | "short";
  timeInForce: "GTC";
  asset: string;
  base: string;
  quote: "USDC";
  quantity: string;
  price?: string;
  triggerPrice?: string;
  reduceOnly: boolean;
}

const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/**
 * A ULID that is always the same for the same call and part: worked out again after a restart it names the same
 * order. `ms` is when the call was decided; `hash` is the rest, 16 bytes or more.
 */
export function ulidOf(ms: number, hash: Uint8Array): string {
  let out = "";
  for (let i = 0, t = Math.floor(ms); i < 10; i++, t = Math.floor(t / 32)) out = B32[t % 32] + out;
  for (let i = 0; i < 16; i++) out += B32[hash[i] & 31];
  return out;
}

/** The time a ULID was made with (ms), or null when it is not one. */
export function ulidMs(id: string): number | null {
  if (typeof id !== "string" || id.length !== 26) return null;
  let ms = 0;
  for (const ch of id.slice(0, 10)) {
    const v = B32.indexOf(ch);
    if (v < 0) return null;
    ms = ms * 32 + v;
  }
  return ms;
}

/** The entry with its stop and target in one group, so the position is never on without its stop. `id` names each part. */
export function proprOrders(accountId: string, k: ProprTicket, id: (part: "group" | "entry" | "stop" | "target") => string): { orderGroupId: string; orders: ProprOrder[] } {
  const long = k.side === "long";
  const common = { accountId, exchange: "hyperliquid", productType: "perp", positionSide: k.side, timeInForce: "GTC", asset: k.coin, base: k.coin, quote: "USDC", quantity: hlWire(k.size) } as const;
  const out = long ? "sell" : "buy";
  const orders: ProprOrder[] = [
    { ...common, intentId: id("entry"), type: "limit", side: long ? "buy" : "sell", price: hlWire(k.entry), reduceOnly: false },
    { ...common, intentId: id("stop"), type: "stop_market", side: out, triggerPrice: hlWire(k.stop), reduceOnly: true },
  ];
  if (k.target != null) orders.push({ ...common, intentId: id("target"), type: "take_profit_limit", side: out, price: hlWire(k.target), triggerPrice: hlWire(k.target), reduceOnly: true });
  return { orderGroupId: id("group"), orders };
}
