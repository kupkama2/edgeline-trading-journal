/**
 * The markets beside crypto on a Propr account: which of Hyperliquid's perps a call is traded on, how a futures
 * price is put onto the index perp it is traded with, and a coach's levels as calls. Low-timeframe and undefined calls
 * are traded far smaller than crypto.
 */
import { HL_TRADFI } from "./call-sheet";
import { marketOf } from "./call-sheet-live";
import type { CoachTrade } from "./call-sheet-view";
import { voidOf, type PilotBar } from "./pilot";
import { LEVEL_LIFE_S, confirmation, runLevel, type LevelStrategy, type PilotLevel } from "./pilot-levels";

export const OTHER = {
  /** The least Propr allows on any of them is 4. */
  leverage: 4,
  /** Of the account's size, on one trade that is a low-timeframe one or not fully defined (`clearCall` in ./propr); the rest get a crypto trade's. Half when something in the call was inferred. */
  risk: 0.0005,
  /** How far from the live price an entry may be before it is taken for another market of the same name. */
  far: 0.15,
  /** A level's resting order goes out when price is this near, and comes back when it is `leave` away: one order a market. */
  near: 0.003,
  leave: 0.01,
  /** How much nearer to price, as a share of it, another level's entry has to be to take the place of the order that rests. */
  nearer: 0.001,
} as const;

/** The futures the coaches quote, and the symbol the Call Sheet prices the matching index perp under. */
const FUTURE: Record<string, { coin: string; future: string; cash: string }> = {
  ES: { coin: "xyz:SP500", future: "ES", cash: "SPX" },
  MES: { coin: "xyz:SP500", future: "ES", cash: "SPX" },
  NQ: { coin: "xyz:XYZ100", future: "NQ", cash: "NDX" },
  MNQ: { coin: "xyz:XYZ100", future: "NQ", cash: "NDX" },
};
const SAME: Record<string, string> = { GOLD: "xyz:GOLD", SILVER: "xyz:SILVER", CL: "xyz:CL", BRENTOIL: "xyz:BRENTOIL" };

export interface OtherMarket {
  coin: string;
  /** Set for a future: whose prices are measured against each other. */
  future?: string;
  cash?: string;
}
/** The perp a symbol outside crypto is traded on, or null for a coin or a market with none (it may still not be listed). */
export function otherMarket(instrument: string): OtherMarket | null {
  const k = instrument.toUpperCase();
  if (FUTURE[k]) return FUTURE[k];
  const coin = HL_TRADFI[k] ?? SAME[k];
  if (coin) return { coin };
  return marketOf(k) === "stock" ? { coin: `xyz:${k}` } : null;
}

/** Bars both have, from which the gap is read, and how old the newest may be: futures closed longer than that are closed. */
const GAP_BARS = 12;
const GAP_FRESH_S = 45 * 60;
/** The most the gap may differ between those bars, as a share of price. */
const GAP_SPREAD = 0.001;

/**
 * The days the futures change contract (the week before the third Friday of March, June, September and December,
 * and the weekend after): a coach and the price feed may be on different ones, dozens of points apart.
 */
export function contractRoll(nowMs: number): boolean {
  const d = new Date(nowMs);
  if (d.getUTCMonth() % 3 !== 2) return false;
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).getUTCDay();
  const friday = 1 + ((5 - first + 7) % 7) + 14;
  return d.getUTCDate() >= friday - 8 && d.getUTCDate() <= friday + 3;
}

/**
 * The future's price less the perp's, read from the same minutes of both: the future's feed is a quarter hour late,
 * its gap to the index hardly moves in that time. Null when it cannot be told: the future is closed, the two do not
 * agree from bar to bar, or its contract is changing.
 */
export function gapOf(future: PilotBar[], perp: PilotBar[], nowMs: number): number | null {
  if (contractRoll(nowMs)) return null;
  const at = new Map(perp.map((b) => [b.t, b.c]));
  const both = future.filter((b) => at.has(b.t)).slice(-GAP_BARS);
  if (both.length < GAP_BARS || nowMs / 1000 - both[both.length - 1].t > GAP_FRESH_S) return null;
  const gaps = both.map((b) => b.c - at.get(b.t)!).sort((a, b) => a - b);
  if (gaps[gaps.length - 1] - gaps[0] > GAP_SPREAD * both[0].c) return null;
  return Math.round(gaps[GAP_BARS / 2] * 100) / 100;
}

/** A call quoted on the future, in the perp's prices. */
export function shiftCall(c: CoachTrade, gap: number): CoachTrade {
  if (!gap) return c;
  const out: CoachTrade = { ...c, own: undefined };
  for (const k of ["entry", "stop", "target", "stopInitial", "coachStop", "triggerPrice", "firstPrice"]) if (typeof c[k] === "number") out[k] = (c[k] as number) - gap;
  // Read from his words in his own prices only: 0 says there is none.
  const end = voidOf(c);
  out.offPrice = end ? end.price - gap : 0;
  if (Array.isArray(c.targets)) out.targets = c.targets.map((x) => (typeof x === "number" ? x - gap : x));
  if (Array.isArray(c.events)) out.events = c.events.map((e) => (typeof e?.price === "number" ? { ...e, price: e.price - gap } : e));
  return out;
}

/**
 * A coach's level traded one way, as the call it amounts to now, in the perp's prices; null while there is nothing
 * to send. `bars` are the perp's, finished ones only; `since` is when the level was first seen (seconds).
 */
export function levelCall(id: string, s: LevelStrategy, l: PilotLevel, gap: number, bars: PilotBar[], since: number, mid: number, nowMs: number, running: boolean): CoachTrade | null {
  const level = { ...l, price: l.price - gap, priceHigh: l.priceHigh == null ? null : l.priceHigh - gap };
  const p = runLevel(s, level, bars, since, nowMs);
  if (!p) return null;
  const entry = p.want ?? p.entry;
  let status = p.state === "done" ? "closed" : p.state === "open" ? "open" : "planned";
  if (status === "planned") {
    const off = Math.abs(mid - entry) / mid;
    if (nowMs / 1000 >= since + LEVEL_LIFE_S) status = "closed";
    else if (s === "limit") {
      if (off > (running ? OTHER.leave : OTHER.near)) status = "closed";
    } else {
      // The pullback is the next candle's or nobody's.
      const c = confirmation(level, bars, since);
      if (c && bars.length - 1 > c.idx) status = "closed";
    }
  }
  if (!running && status !== "planned") return null;
  const at = new Date(since * 1000).toISOString();
  return { id, source: l.source, instrument: l.instrument, side: p.side, status, entry, stop: p.stop, stopInitial: p.stop0, openedAt: at, postedAt: at, inferred: ["entry", "stop"] };
}
