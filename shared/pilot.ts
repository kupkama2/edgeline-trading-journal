/**
 * The pilot: a paper account that takes every coach trade on the Call Sheet and manages it the way the coach
 * does, so there is a record of what following all of them, mechanically, would have made.
 *
 * - Size is a fixed risk a trade: the full risk when the coach gave the entry and the stop himself (tier 1), half
 *   of it when any of entry, stop or target was worked out from his words or his chart (tier 2). The two tiers
 *   are counted apart.
 * - A trade waits as a limit at the coach's entry and fills when price trades there. When the coach says he is in
 *   and price never came back to the entry, it is bought at the market on the next bar, with the size cut to the
 *   same risk against the stop.
 * - Once in, it follows him: the stop where he has it (each move from the time he posted it), profit taken where
 *   he took it, closed when he closes. Price reaching the stop or the target closes it without waiting for a post.
 * - Where one bar reaches both the stop and the target, the stop is taken: the bar does not say which came first.
 * - No fees and no slippage are charged. It is a record of the calls, not of an execution.
 *
 * Everything here is pure: the server reads the trades and the bars, and saves what this returns.
 */
import { initialStop, isInferred, postedAtSec, stopAt, stopPath, tradeEvents } from "./call-sheet-trades";
import type { CoachTrade } from "./call-sheet-view";

export const PILOT_START = 10_000;
export const PILOT_RISK = 100;
export const PILOT_RISK_INFERRED = 50;
/** A limit nobody filled is dropped after this long. */
export const PILOT_WAIT_MS = 7 * 86_400_000;
/** Finished trades kept in the log. */
const KEEP_DONE = 600;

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
  side: "long" | "short";
  /** 1: the coach's own numbers. 2: something was inferred, half risk. */
  tier: 1 | 2;
  risk: number;
  entry: number;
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
  /** Money made on what has been closed so far. */
  realised: number;
  /** The coach's profit-takes already applied, by their time. */
  took: string[];
  how?: "target" | "stop" | "coach" | "cancelled" | "expired" | "missed" | "time";
  exit?: number;
  /** In R, once done. */
  r?: number;
  /** Filled at the market because price never came back to the coach's entry. */
  chased?: boolean;
  /** Set on a trade the pilot built from a level, not from a coach's trade: which of its two ways. */
  strategy?: "confirm" | "limit";
}
export interface PilotDoc {
  start: number;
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

/** What the pilot would take from a trade, or null when it cannot be traded (no side, no entry, no stop, or a stop on the wrong side). */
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
  const posted = postedAtSec(t);
  if (t.status === "planned") return posted == null || nowMs - posted * 1000 < PILOT_WAIT_MS;
  if (t.status === "open") return posted != null && posted >= from;
  return false;
}

const dirOf = (p: PilotPos) => (p.side === "long" ? 1 : -1);
/** Take `share` of the original position off at `px`. */
function take(p: PilotPos, share: number, px: number): void {
  const s = Math.min(p.left, Math.max(0, share));
  if (!(s > 0)) return;
  p.realised += dirOf(p) * (px - p.entry) * p.qty * s;
  p.left = Math.max(0, p.left - s);
}
function finish(p: PilotPos, how: NonNullable<PilotPos["how"]>, px: number | null, at: number): void {
  if (px != null) take(p, p.left, px);
  p.left = 0;
  p.state = "done";
  p.how = how;
  p.closedAt = at;
  if (px != null) p.exit = px;
  p.r = p.risk > 0 ? Math.round((p.realised / p.risk) * 100) / 100 : 0;
  p.realised = Math.round(p.realised * 100) / 100;
}

/**
 * One trade's position moved on through the bars after the last one read. `pos` null: the pilot has not seen the
 * trade yet. Returns the position as it stands (null when there is nothing to take), never the object passed in.
 */
export function stepPilot(pos: PilotPos | null, t0: CoachTrade, bars: PilotBar[], from: number, nowMs: number): PilotPos | null {
  const t = coachOnly(t0);
  let p: PilotPos;
  if (!pos) {
    if (!pilotTakes(t, from, nowMs)) return null;
    const plan = pilotPlan(t)!;
    const seen = Math.max(postedAtSec(t) ?? Math.floor(nowMs / 1000), t.status === "planned" ? 0 : from);
    p = {
      id: t.id,
      source: String(t.source ?? ""),
      instrument: t.instrument,
      side: plan.side,
      tier: plan.tier,
      risk: plan.risk,
      entry: plan.entry,
      stop0: plan.stop,
      stop: plan.stop,
      target: plan.target,
      qty: plan.risk / Math.abs(plan.entry - plan.stop),
      state: "waiting",
      seenAt: seen,
      // A limit the pilot meets late only fills from now on: it was not resting before.
      checkedTo: Math.max(seen, Math.floor(nowMs / 1000) - 3 * 86_400),
      left: 1,
      realised: 0,
      took: [],
    };
  } else {
    p = { ...pos, took: [...pos.took] };
  }
  if (p.state === "done") return p;

  const long = p.side === "long";
  const path = stopPath(t);
  const events = tradeEvents(t);
  const coachDone = DONE.includes(t.status);
  const coachIn = t.status === "open" || coachDone;
  const openedAt = typeof t.openedAt === "string" && Number.isFinite(Date.parse(t.openedAt)) ? Math.floor(Date.parse(t.openedAt) / 1000) : null;
  const closedAt = typeof t.closedAt === "string" && Number.isFinite(Date.parse(t.closedAt)) ? Math.floor(Date.parse(t.closedAt) / 1000) : null;
  // The coach's own target, should he have moved it.
  if (isNum(t.target) && (long ? t.target > p.entry : t.target < p.entry)) p.target = t.target;

  for (const b of bars) {
    if (b.t <= p.checkedTo) continue;
    // A bar after the coach closed belongs to nobody.
    if (closedAt != null && b.t >= closedAt) break;
    p.checkedTo = b.t;

    if (p.state === "waiting") {
      const touched = long ? b.l <= p.entry : b.h >= p.entry;
      if (touched) {
        // A limit never fills worse than the market: price already through it fills where the bar opened.
        const px = long ? Math.min(p.entry, b.o) : Math.max(p.entry, b.o);
        // Met with price already beyond the stop: the trade is over, not one to take.
        if (long ? px <= p.stop0 : px >= p.stop0) {
          finish(p, "missed", null, b.t);
          break;
        }
        if (px !== p.entry) {
          p.entry = px;
          p.qty = p.risk / Math.abs(px - p.stop0);
        }
        p.state = "open";
        p.filledAt = b.t;
      } else if (coachIn && openedAt != null && b.t >= openedAt) {
        // He is in and price never came back: in at the market, the same risk against his stop.
        const stopNow = stopAt(path, b.t) ?? p.stop0;
        const px = b.c;
        if (long ? px <= stopNow : px >= stopNow) {
          finish(p, "missed", null, b.t);
          break;
        }
        p.entry = px;
        p.stop0 = stopNow;
        p.qty = p.risk / Math.abs(px - stopNow);
        p.state = "open";
        p.filledAt = b.t;
        p.chased = true;
      }
      // The bar it filled in is not read for an exit: it does not say what came first.
      continue;
    }

    // What the coach did by this bar: profit taken, or out.
    for (const e of events) {
      const at = Math.floor(Date.parse(e.at) / 1000);
      if (at > b.t + 1 || at < (p.filledAt ?? 0) || p.took.includes(e.at)) continue;
      if (e.kind === "tp" && isNum(e.pct) && e.pct > 0) {
        p.took.push(e.at);
        take(p, e.pct / 100, isNum(e.price) ? e.price : b.o);
      } else if (e.kind === "close") {
        p.took.push(e.at);
        finish(p, "coach", isNum(e.price) ? e.price : b.o, b.t);
      }
    }
    if ((p.state as PilotPos["state"]) === "done") break;
    if (p.left <= 0) {
      finish(p, "coach", null, b.t);
      break;
    }

    p.stop = stopAt(path, b.t) ?? p.stop;
    if (long ? b.l <= p.stop : b.h >= p.stop) {
      // Through the stop on a gap: out where it opened, not at a price that never traded.
      finish(p, "stop", long ? Math.min(b.o, p.stop) : Math.max(b.o, p.stop), b.t);
      break;
    }
    if (p.target != null && (long ? b.h >= p.target : b.l <= p.target)) {
      finish(p, "target", p.target, b.t);
      break;
    }
  }

  if (p.state === "waiting") {
    if (coachDone) finish(p, "cancelled", null, closedAt ?? Math.floor(nowMs / 1000));
    else if (nowMs - p.seenAt * 1000 > PILOT_WAIT_MS) finish(p, "expired", null, Math.floor(nowMs / 1000));
  } else if (p.state === "open" && coachDone) {
    // He is out and price had not closed it: out where he said, else where his result puts it.
    const last = bars.length ? bars[bars.length - 1].c : null;
    const exit = isNum(t.exit) ? t.exit : t.status === "win" && p.target != null ? p.target : t.status === "loss" ? p.stop : t.status === "be" ? p.entry : last;
    finish(p, "coach", exit ?? p.entry, closedAt ?? Math.floor(nowMs / 1000));
  }
  return p;
}

/** The log with this position in it, finished trades newest first and no more than are kept. */
export function withPosition(doc: PilotDoc, p: PilotPos): PilotDoc {
  const rest = doc.positions.filter((x) => x.id !== p.id);
  const live = [...rest.filter((x) => x.state !== "done"), ...(p.state !== "done" ? [p] : [])];
  const done = [...rest.filter((x) => x.state === "done"), ...(p.state === "done" ? [p] : [])].sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0)).slice(0, KEEP_DONE);
  return { ...doc, positions: [...live, ...done] };
}

export interface PilotTierStats {
  /** Trades that were filled and are finished. */
  n: number;
  wins: number;
  r: number;
  pnl: number;
  open: number;
  waiting: number;
}
export interface PilotStats {
  equity: number;
  start: number;
  tiers: Record<1 | 2, PilotTierStats>;
  /** The trades built from levels, each way apart; not in the tiers. */
  levels: Record<"confirm" | "limit", PilotTierStats>;
}
const NEVER_IN = ["cancelled", "expired", "missed"];
/** Whether a finished position was ever in the market. */
export const wasFilled = (p: PilotPos): boolean => p.state !== "waiting" && !(p.state === "done" && NEVER_IN.includes(p.how ?? ""));

/** Where the account stands: what is banked (open trades count what they have taken off so far), and each tier on its own. */
export function pilotStats(doc: PilotDoc): PilotStats {
  const tier = (): PilotTierStats => ({ n: 0, wins: 0, r: 0, pnl: 0, open: 0, waiting: 0 });
  const tiers: Record<1 | 2, PilotTierStats> = { 1: tier(), 2: tier() };
  const levels = { confirm: tier(), limit: tier() };
  let banked = 0;
  for (const p of doc.positions) {
    const s = p.strategy ? levels[p.strategy] : tiers[p.tier];
    banked += p.realised;
    if (p.state === "waiting") s.waiting++;
    else if (p.state === "open") s.open++;
    else if (wasFilled(p)) {
      s.n++;
      if (p.realised > 0) s.wins++;
      s.r += p.r ?? 0;
      s.pnl += p.realised;
    }
  }
  for (const t of [tiers[1], tiers[2], levels.confirm, levels.limit]) {
    t.r = Math.round(t.r * 100) / 100;
    t.pnl = Math.round(t.pnl * 100) / 100;
  }
  return { equity: Math.round((doc.start + banked) * 100) / 100, start: doc.start, tiers, levels };
}

/**
 * Why the pilot took a trade that was not all the coach's own numbers, in one line: which of entry, stop and
 * target was worked out, or the rule a level was traded by; and that it went in at the market, when it did.
 * Null for a trade taken exactly as given.
 */
export function pilotWhy(p: PilotPos, t?: CoachTrade | null): string | null {
  const said: string[] = [];
  if (p.strategy) {
    const level = p.id.split(":").pop();
    const way = p.side === "long" ? "from above, long" : "from below, short";
    said.push(
      p.strategy === "confirm"
        ? `No trade given: price came to the level ${level} ${way}, a candle turned there in New York hours, entry at half that candle, stop behind the turn`
        : `No trade given: a resting order at the edge of the box ${level}, ${way}, stop 1.5 average candles behind the box`,
    );
  } else if (p.tier === 2) {
    const which = t ? (["entry", "stop", "target"] as const).filter((k) => isInferred(coachOnly(t), k)) : [];
    said.push(which.length ? `The coach gave no ${which.join(" or ")} in numbers: worked out from the words or the chart, so half risk` : "Part of this setup was worked out, not given: half risk");
  }
  if (p.chased) said.push("the coach said he was in and price never came back to his entry, so it went in at the market with the size cut to the same risk");
  if (!said.length) return null;
  const line = said.join("; ");
  return line[0].toUpperCase() + line.slice(1);
}
