/**
 * Chosen coaches' calls as real trades on a Hyperliquid sub-account: what is kept of each, and what the venue's
 * answers mean. No reading or sending here (server/coach-hl.ts does both).
 *
 * What a call asks for (whether to take it, when its stop moves, what comes off) is read by the same rules as on
 * Propr (./propr, ./propr-live), so a coach is understood one way. What is the venue's own is here.
 */
import { tradeEvents, type TradeEvent } from "./call-sheet-trades";
import type { CoachTrade } from "./call-sheet-view";
import type { HlOwn } from "./hl-own";
import type { ProprDecision, ProprTicket } from "./propr";
import type { LivePosition, LiveTest, LiveTrade, ProprLive, PxOrder, PxPosition } from "./propr-live";
import type { HlOpenOrder, HlPosition } from "./hyperliquid";

/** The coaches traded so, and what the owner set each to risk per trade (28 Dec 2026). */
export const HL_COACHES: Record<string, number> = { "haven-mayne": 500, "rp-tims": 250, "crypto-ub": 500, "haven-cbs": 300, "haven-loma": 200, "tz-daniel": 200 };
export const HL_RISK_MIN = 10;
export const HL_RISK_MAX = 1000;
/** The sub-account it trades is the one named so. Hyperliquid nets a coin's trades: on the owner's own account a coach's would meet theirs. */
export const HL_SUB_NAME = /^\s*coach(es)?\s*$/i;
/** Nothing new once the day (UTC) has lost this many full trades of the largest size set. */
export const HL_DAY_LOSSES = 5;

/** An order on its way, kept before it is sent. Its name is made once, so whether it arrived can always be asked. */
export interface HlOp {
  cloid: string;
  kind: "entry" | "part" | "stop" | "target" | "reduce" | "close";
  /** Past this (ms) the venue refuses it: not known there after it, it was never placed. */
  until: number;
  price?: number;
  qty?: number;
  /** For a part taken off: whose word it was, and where the stop goes to with it. */
  at?: string;
  even?: number;
  /** For a stop: the position had none. */
  bare?: boolean;
}
export interface HlTrade extends LiveTrade {
  hl: {
    asset: number;
    /** The most leverage the market gives: what is held against a position is half of what it needs at that. */
    max: number;
    op?: HlOp;
    /** How its entry ended: all of it filled, or gone with this much filled. */
    end?: { filled: boolean; cum: number };
    /** The same for each further order of a zone worked in parts, by its name. */
    parts?: Record<string, { filled: boolean; cum: number }>;
    /** What of its orders may still fill, as last looked at: the first (0) and the parts of its zone after it. For the pages to show. */
    left?: { n: number; price: number; size: number }[];
    /** The orders of its zone that had not been sent when it was switched off: they stay unsent. */
    noParts?: true;
    /** Held on a margin of its own, not the shared one. */
    own?: true;
    /** What it would have risked, where the money covered less and it went out smaller. */
    full?: number;
    /** Orders found on the book that are not ours and were taken for the owner's hand. */
    seen?: number[];
    /** Refusals in a row, by kind. */
    no?: Partial<Record<HlOp["kind"] | "move", number>>;
    /** A target price the venue refused, not tried again. */
    tpNo?: number;
    /** The same for a stop, while another holds the position. */
    stopNo?: number;
    /** Passes in a row in which it could not be looked at. */
    blind?: number;
    /** The target last sent. */
    tp?: number;
    /** When it was last counted as missing (ms). */
    goneAt?: number;
  };
}
export interface HlCoachDoc {
  on: boolean;
  /** The journal account that holds the key and the main wallet, by name. */
  account: string | null;
  sub: string | null;
  /** Seconds: calls given before it was switched on are left alone. */
  from: number;
  risk: Record<string, number>;
  test?: LiveTest;
  /** Stocks, metals and indices passed the test too. */
  other?: boolean;
  trades: HlTrade[];
  decisions: ProprDecision[];
  waiting?: ProprLive["waiting"];
  positions?: LivePosition[];
  /** What new trades may count on; `one`: both draw on the same money; `total`: the balance with open gains. */
  equity?: { crypto: number; other: number; one?: boolean; total?: number };
  readAt?: number;
  /** What the owner opened there himself, for the lists alone. */
  own?: HlOwn[];
  first?: ProprLive["first"];
  triggered?: ProprLive["triggered"];
  metAs?: ProprLive["metAs"];
  condAs?: ProprLive["condAs"];
  /** Calls put aside and looked at again as the coach got in: his time for it, so each is looked at once more only. */
  taken?: Record<string, string>;
  /** Waiting calls seen with price still short of their entry: taken as price goes through it. */
  broke?: ProprLive["broke"];
  /** Orders at the price of then that did not fill, by call. */
  unfilled?: Record<string, number>;
  spent?: ProprLive["spent"];
  /** Markets found to take no shared margin, and when (ms). */
  alone?: Record<string, number>;
  /** Calls the owner was told there is not enough money for. */
  short?: string[];
}
export const emptyHlCoach = (): HlCoachDoc => ({ on: false, account: null, sub: null, from: 0, risk: { ...HL_COACHES }, trades: [], decisions: [] });

/** The venue's orders and positions in the words the shared rules read. */
export const pxOrder = (o: HlOpenOrder): PxOrder => ({
  orderId: String(o.oid),
  intentId: o.cloid ?? `oid:${o.oid}`,
  positionId: null,
  base: o.coin,
  type: o.isTrigger ? (/take/i.test(o.orderType) ? "take_profit_market" : "stop_market") : "limit",
  side: o.side === "B" ? "buy" : "sell",
  positionSide: "",
  status: "open",
  quantity: String(o.isTrigger ? o.sz : Math.max(o.origSz ?? o.sz, o.sz)),
  triggerPrice: o.isTrigger && o.triggerPx != null ? String(o.triggerPx) : null,
  cumulativeQuantity: String(o.isTrigger ? 0 : Math.max(0, Number(((o.origSz ?? o.sz) - o.sz).toFixed(8)))),
  reduceOnly: o.reduceOnly,
});
export const pxPosition = (p: HlPosition): PxPosition => ({
  positionId: p.coin,
  base: p.coin,
  positionSide: p.szi > 0 ? "long" : "short",
  quantity: String(Math.abs(p.szi)),
  entryPrice: String(p.entryPx),
  markPrice: String(p.markPx ?? 0),
  unrealizedPnl: String(p.unrealizedPnl),
  marginUsed: "0",
});

/** The most leverage used on a margin of its own. */
const LEVERAGE = 20;
/**
 * What a market that takes no shared margin is set to for a trade whose stop is `away` (a share of its price): as much as it gives, short of the
 * point where the position would be closed for want of margin before its stop is reached. A short is closed once price
 * is up by (1/L - k) / (1 + k), with k the half of what it needs at the market's most: that is kept a quarter past the stop.
 */
export function hlLeverage(max: number, away: number): number {
  const keep = 1 / (2 * Math.max(1, max));
  return Math.max(1, Math.min(LEVERAGE, Math.floor(max), Math.floor(1 / (1.25 * away * (1 + keep) + keep))));
}

export interface HlHeld {
  coin: string;
  notional: number;
  risk: number;
  leverage: number;
  max: number;
  /** On a margin of its own: that much is locked away, and the most it can lose. */
  own?: boolean;
}
/**
 * Dollars missing for one trade more beside those on or waiting; 0 when there is enough. Two things have to hold: the
 * margin all of it takes to open, and that with every stop hit what is left still carries what the positions need.
 */
export function hlMissing(equity: number, held: HlHeld[], more: HlHeld): number {
  const all = [...held, more];
  const margin = all.reduce((x, t) => x + t.notional / Math.max(1, t.leverage), 0) / 0.9;
  const worst = all.reduce((x, t) => x + (t.own ? t.notional / Math.max(1, t.leverage) : t.risk + (1.5 * t.notional) / (2 * Math.max(1, t.max))), 0);
  return Math.max(0, Math.ceil(Math.max(margin, worst) - equity));
}
/** The least of a trade's full risk it is taken at when the money covers no more. Under that it waits. */
export const HL_LEAST = 0.5;
/** The share of a trade the money covers, in whole hundredths: 1 for all of it, 0 for less than the least it is taken at. */
export function hlFits(equity: number, held: HlHeld[], more: HlHeld): number {
  for (let of = 100; of >= HL_LEAST * 100; of--) if (hlMissing(equity, held, { ...more, notional: (more.notional * of) / 100, risk: (more.risk * of) / 100 }) === 0) return of / 100;
  return 0;
}
/** Dollars all of a ticket's orders come to, those beyond its first included. */
export const wholeOf = (k: ProprTicket): number => [{ entry: k.entry, size: k.size }, ...(k.rungs ?? [])].reduce((x, r) => x + r.size * r.entry, 0);
export const heldOf = (t: HlTrade, risk: number, notional: number): HlHeld => ({ coin: t.ticket.coin, notional, risk, leverage: t.leverage, max: t.hl.max, own: t.hl.own });
/** Whether a market draws on the balance beside crypto's, in an account that keeps the two apart. */
export const besideCrypto = (coin: string): boolean => coin.includes(":");
/** Where a trade's target belongs now: the owner's own, else the coach's as he has it, where it is on the right side of his entry. */
export function hlTarget(t: LiveTrade, his: number | null | undefined): number | null {
  if (t.mine?.target != null) return t.mine.target;
  const ok = his != null && (t.ticket.side === "long" ? his > t.ticket.entry : his < t.ticket.entry);
  return ok ? his! : t.ticket.target;
}

/** Coaches who mostly hold past the target they post: nothing of their trades comes off at it, the stop or their own word ends them. */
const PAST_TARGET = new Set(["rp-tims"]);
export const pastTarget = (source: unknown): boolean => PAST_TARGET.has(String(source));
/** What such a coach's call is sent as: judged with his target, sent without it. One the owner set on the call stands. */
export const sentAs = (c: CoachTrade, k: ProprTicket): ProprTicket => (pastTarget(c.source) && c.targetBy !== "you" ? { ...k, target: null } : k);
/** Written by the scan from price alone: not said by the coach, nor confirmed by him since. */
const byScan = (e: TradeEvent): boolean => /\bprice replay\b|\bby price\b/i.test(e.text ?? "") && !/\bconfirm(s|ed)\b/i.test((e.text ?? "").replace(/\b(not|never|nor)\b[^.;,)]*\bconfirmed\b/gi, ""));
/**
 * Such a coach's call for a trade that is on. The scan ends a call once price has touched the target; he has not said he
 * is out, so it reads as open still, with what he does after. Any other end, by him or at his stop, stays as it is.
 * Told by what the scan wrote, not by the target of now: he may have moved that on since.
 */
export function heldPast(c: CoachTrade): CoachTrade {
  if (!pastTarget(c.source)) return c;
  const events = tradeEvents(c).filter((e) => e.kind !== "tp" || !byScan(e));
  const closes = events.filter((e) => e.kind === "close");
  const last = closes.at(-1);
  const atTarget = () => {
    const text = last?.text ?? "";
    if (!/^\W*target\b/i.test(text) && /\bstop/i.test(text)) return false;
    if (/\btarget\b|\btp\d?\b/i.test(text)) return true;
    const at = last?.price ?? c.exit;
    // Ended by price as won, and no more said of it: a stop that was hit has taken the position off by itself.
    if (at == null) return c.status === "win";
    return typeof at === "number" && typeof c.target === "number" && (c.side === "long" ? at >= c.target * (1 - 1e-6) : at <= c.target * (1 + 1e-6));
  };
  if (c.resolvedBy !== "price" || !closes.every(byScan) || !atTarget()) return { ...c, events } as CoachTrade;
  return { ...c, status: "open", events: events.filter((e) => e.kind !== "close") } as CoachTrade;
}
