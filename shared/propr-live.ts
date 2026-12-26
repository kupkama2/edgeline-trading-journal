/**
 * The pilot's trades on a real Propr account: what is kept of each, and what to do with one given what the coach
 * has said and what the account shows. No reading or sending here (server/propr-live.ts does both).
 */
import { hlPrice, hlWire } from "./hl-orders";
import { initialStop, stopAt, stopPath, tradeEvents } from "./call-sheet-trades";
import type { CoachTrade } from "./call-sheet-view";
import { pilotPlan, type CallConfidence } from "./pilot";
import { PROPR_FEE, PROPR_LIMITS, expired, touched, proprLeverage, type ProprBook, type ProprDecision, type ProprOrder, type ProprTicket } from "./propr";

/** What ends or passes a one-step challenge, of the account's size. */
export const PROPR_RULES = { day: 0.03, total: 0.06, target: 0.1 } as const;
export const LIVE_LIMITS = {
  /** Of the account's size. Everything at risk going wrong at once may not lose more than this in a day: Propr's end is 3%. */
  dayWorst: 0.025,
  /** The day's loss, open trades included, at which everything is closed and the sender switches itself off. */
  dayOut: 0.026,
  /** The same for the loss in all, where Propr's end is 6%. */
  totalOut: 0.055,
} as const;

/** An order as Propr lists it; numbers come as strings. */
export interface PxOrder {
  orderId: string;
  intentId: string;
  positionId: string | null;
  /** "xyz:GOLD" for a market beside crypto. */
  asset?: string;
  type: string;
  side: string;
  positionSide: string;
  status: string;
  base: string;
  quantity: string;
  triggerPrice: string | null;
  cumulativeQuantity: string;
}
export interface PxPosition {
  positionId: string;
  asset?: string;
  base: string;
  positionSide: string;
  quantity: string;
  entryPrice: string;
  markPrice: string;
  unrealizedPnl: string;
  marginUsed: string;
}
export interface PxFill {
  tradeId: string;
  positionId: string;
  base: string;
  realizedPnl: string;
  fee: string;
  executedAt: string;
}

/** One request to send. Kept until Propr is seen to have it, and sent again with the same ids until then. */
export interface LiveSend {
  orderGroupId?: string;
  orders: LiveOrder[];
  sent: number;
  /** The first of those was by a pass that was woken, between two of the loop's. */
  woken?: boolean;
  /** When the first of those had been answered, or had not (ms, the server's clock). Not in records kept before it was. */
  at?: number;
  /** Propr said no. Believed only once the order is not in its list. */
  refused?: string;
  /** For a stop: the one in force before it, put back in the record when this one is refused. */
  was?: number;
  /** For a stop: the position had none when it was sent. */
  bare?: boolean;
}
export type LiveOrder = Omit<ProprOrder, "type" | "timeInForce"> & { type: ProprOrder["type"] | "market"; timeInForce: "GTC" | "IOC"; positionId?: string; closePosition?: boolean };

export interface LiveTrade {
  id: string;
  source: string;
  instrument: string;
  ticket: ProprTicket;
  leverage: number;
  /** What the coach's prices are above this market's: he quotes the future. */
  gap?: number;
  /** When it was sent (ms). */
  at: number;
  /** When the coach posted it (ms). */
  posted: number;
  /** How much of the call was the coach's own when it was taken. */
  conf?: CallConfidence;
  /** The coach's own numbers, to notice him changing them. */
  plan: { entry: number; stop: number };
  state: "resting" | "open" | "done";
  /** The stop in force; only ever moved nearer. */
  stop: number;
  positionId?: string;
  /** Most the position held. */
  qty?: number;
  filledAt?: number;
  /** The coach's profit-takes already sent, by their time. */
  took: string[];
  sends: LiveSend[];
  /** Counts the orders sent after the first, so each has an id of its own. */
  n: number;
  /** Refusals in a row. */
  bad?: number;
  /** Refused stops in a row: only these count toward closing a position that cannot be given one. */
  badStop?: number;
  /** The owner was told that no stop shows for it. Once. */
  noStopTold?: boolean;
  /** When the owner's target was last sent (ms): one at a time, as with the stop. */
  targetSent?: number;
  /** Passes in a row the position was not in Propr's list. */
  gone?: number;
  /** When the position was last in Propr's list (ms), and how many of its fills had a result then. */
  seen?: number;
  outs?: number;
  /** The owner's own stop and target, in this market's prices. They stand over the coach's until taken away. */
  mine?: { stop?: number; target?: number };
  /** The price it was filled at, as Propr has the position. */
  fill?: number;
  /** The scale its size was worked out with (1 left out). */
  scale?: number;
  /** Parts the owner took off himself: when, and what share of what was on then. */
  cuts?: { at: string; pct: number }[];
  /** When a stop was last sent for the position (ms). */
  stopSent?: number;
  /** A zone worked in parts: the orders resting beyond the first, once sent, each with the stop and target that come with it. */
  rungs?: { id: string; stop: string; target?: string }[];
  /** The coach is out on a candle closing beyond `price`: the stop on the book is the wider `hard`, for a price that runs before the candle ends. */
  soft?: { tf: string; price: number; hard: number };
  /** What those still resting would lose at the stop in force, and how many have filled. */
  rest?: number;
  added?: number;
  /** A woken pass saw it filled. */
  filledWoken?: true;
  /** When an order that takes all of it off last went out (ms), and whether a woken pass sent it. */
  closeSent?: { at: number; woken?: true };
  /** The owner asked for it to be closed. */
  quit?: true;
  /** Why it is being closed or cancelled, and in the end why it ended. */
  how?: string;
  /** Dollars, fees taken off, once done. */
  pnl?: number;
  closedAt?: number;
}
export interface LiveTest {
  at: string;
  state: "running" | "passed" | "failed";
  steps: { what: string; ok: boolean; note?: string }[];
  /** What each fill cost, as a share of its size. */
  fee?: number;
}
export interface ProprLive {
  on: boolean;
  account: string | null;
  size: number;
  /** Seconds: when it was switched on. */
  from: number;
  test?: LiveTest;
  /** The same on a market beside crypto. Passed, those are traded too. */
  testOther?: LiveTest;
  /** Coaches' levels being worked: when each was first seen (seconds), and the gap then. */
  levels?: Record<string, { at: number; gap: number }>;
  /** Why it switched itself off. */
  halted?: string;
  trades: LiveTrade[];
  decisions: ProprDecision[];
  /** Calls not sent yet, as last looked at: price still far off (`off`, a share of it), or their own condition not met (`cond`). */
  waiting?: { id: string; source: string; instrument: string; side: string; entry: number; off?: number; cond?: string }[];
  /** The owner's scale of a call's risk (1 left out): half, double. Kept by call, so it stands when the order is sent again. */
  scale?: Record<string, number>;
  /** Waiting calls seen with price still short of their entry, as they stood then: taken as price goes through it, not on a pullback. */
  broke?: Record<string, { side: string; entry: number }>;
  /** Orders for a breakout that did not fill, by call. */
  unfilled?: Record<string, number>;
  /** Waiting calls whose own condition price has since been reached: when (ms). */
  triggered?: Record<string, number>;
  /** The condition each of those was met as: one the coach changes since is checked anew. */
  metAs?: Record<string, string>;
  /** Each waiting call's condition as last seen. */
  condAs?: Record<string, string>;
  /** The day (UTC, as Propr counts them) whose end is told next. */
  reported?: string;
  /** Dollars, as last read. */
  day?: number;
  total?: number;
  /** What is on the account, whoever opened it. */
  positions?: LivePosition[];
}
export interface LivePosition {
  id: string;
  coin: string;
  side: string;
  mark: number;
  /** Dollars, before the fee out. */
  pnl: number;
}
export const livePositions = (list: PxPosition[]): LivePosition[] => list.map((p) => ({ id: p.positionId, coin: p.base, side: p.positionSide, mark: num(p.markPrice), pnl: Math.round(num(p.unrealizedPnl) * 100) / 100 }));
/** The same call on the paper pilot: where it got in and how it ended, in R. */
export interface PaperTrade {
  entry: number;
  state: "waiting" | "open" | "done";
  r?: number;
}
/**
 * What the fill cost against the coach's own entry, in R of his trade: 0.1 is a tenth of his risk worse, negative
 * is better than his. Null before it is filled.
 */
export function fillCost(t: LiveTrade): number | null {
  const per = Math.abs(t.plan.entry - t.plan.stop);
  if (t.fill == null || !(per > 0)) return null;
  const his = t.plan.entry - (t.gap ?? 0);
  return ((t.ticket.side === "long" ? 1 : -1) * (t.fill - his)) / per;
}
/** Over the trades that were filled: what the fills cost on average, and the closed ones' result here against the paper pilot's. */
export function fillTally(trades: LiveTrade[], paper: Record<string, PaperTrade>): { n: number; cost: number | null; both: number; live: number; paper: number } {
  const costs = trades.map(fillCost).filter((x): x is number => x != null);
  const out = { n: costs.length, cost: costs.length ? costs.reduce((s, x) => s + x, 0) / costs.length : null, both: 0, live: 0, paper: 0 };
  for (const t of trades) {
    const p = paper[t.id];
    if (t.state !== "done" || !t.filledAt || p?.state !== "done" || p.r == null || !(t.ticket.risk > 0)) continue;
    out.both++;
    out.live += (t.pnl ?? 0) / t.ticket.risk;
    out.paper += p.r;
  }
  return out;
}
/** What is still lost if the stop in force is hit; nothing once it is past the entry. */
export const stopRisk = (t: LiveTrade): number => Math.max(0, (t.ticket.side === "long" ? 1 : -1) * (t.ticket.entry - t.stop)) * (t.qty || t.ticket.size);
/** The finished trades' running result, a point a day (UTC). */
export function liveCurve(trades: LiveTrade[]): { day: string; cumulativeR: number; cumulativePnL: number }[] {
  const out: { day: string; cumulativeR: number; cumulativePnL: number }[] = [];
  let r = 0;
  let pnl = 0;
  for (const t of trades.filter((x) => x.state === "done" && x.filledAt && x.closedAt).sort((a, b) => a.closedAt! - b.closedAt!)) {
    r += t.ticket.risk > 0 ? (t.pnl ?? 0) / t.ticket.risk : 0;
    pnl += t.pnl ?? 0;
    const day = new Date(t.closedAt!).toISOString().slice(0, 10);
    if (out.at(-1)?.day === day) out.pop();
    out.push({ day, cumulativeR: Math.round(r * 100) / 100, cumulativePnL: Math.round(pnl * 100) / 100 });
  }
  return out;
}
export const emptyLive = (size: number): ProprLive => ({ on: false, account: null, size, from: 0, trades: [], decisions: [] });

export const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const LIVE_ORDER = ["pending", "open", "partially_filled"];
export const isLive = (o: Pick<PxOrder, "status">): boolean => LIVE_ORDER.includes(o.status);
const DONE = ["win", "loss", "be", "closed"];
const EPS = 1e-9;
/** How long a stop that was sent is waited for before another is. Price past the stop closes the position meanwhile. */
export const STOP_EVERY_MS = 3 * 60_000;
/** Passes in a row a position must be missing from Propr's list before it is taken as closed: one bad read must not strip its stop. */
export const GONE_PASSES = 3;
/** And how long it is waited for when no fill that took it off is listed either: one of the two lists is behind. */
export const GONE_WAIT_MS = 15 * 60_000;
/** How many of a position's fills came with a result: the ones that took some or all of it off. */
export const outsOf = (positionId: string | null | undefined, fills: PxFill[]): number => (positionId ? fills.filter((f) => f.positionId === positionId && num(f.realizedPnl) !== 0).length : 0);
/**
 * Whether Propr's fills show the trade's position taken off: one more fill with a result than it had when the
 * position was last listed. A position cannot go without one. A fill with a result of exactly nothing does not
 * count, so such a trade ends after the wait.
 */
export const closedSeen = (t: LiveTrade, fills: PxFill[]): boolean => outsOf(t.positionId, fills) > (t.outs ?? 0);

/** Today's result (from midnight UTC, open trades included, as Propr counts it) and the result in all. */
export function results(fills: PxFill[], positions: PxPosition[], nowMs: number): { day: number; total: number } {
  const midnight = Math.floor(nowMs / 86_400_000) * 86_400_000;
  const open = positions.reduce((s, p) => s + num(p.unrealizedPnl), 0);
  let day = open;
  let total = open;
  for (const f of fills) {
    const net = num(f.realizedPnl) - num(f.fee);
    total += net;
    if (Date.parse(f.executedAt) >= midnight) day += net;
  }
  return { day, total };
}

/** Where the account stands for the next call: its own trades, and anything else found on it. */
export function liveBook(doc: ProprLive, positions: PxPosition[], orders: PxOrder[], day: number): ProprBook {
  const book: ProprBook = { openRisk: 0, filled: 0, margin: 0, day, sides: new Map() };
  for (const p of positions) book.sides.set(p.base, p.positionSide === "short" ? "short" : "long");
  for (const o of orders) if (isLive(o)) book.sides.set(o.base, o.positionSide === "short" ? "short" : "long");
  for (const t of doc.trades) {
    if (t.state === "done") continue;
    const k = t.ticket;
    const pos = positions.find((p) => p.positionId === t.positionId);
    const left = t.state === "open" && pos ? num(pos.quantity) : k.size;
    const dir = k.side === "long" ? 1 : -1;
    if (k.rungs) {
      // In parts: what is on, from where it was filled, and what still rests. Before any is sent, the whole of it.
      const all = k.size + k.rungs.reduce((x, r) => x + r.size, 0);
      const fill = pos && num(pos.entryPrice) > 0 ? num(pos.entryPrice) : k.entry;
      const on = t.state === "open" ? Math.max(0, dir * (fill - t.stop)) * left * (1 + (2 * PROPR_FEE * fill) / Math.max(Math.abs(fill - t.stop), fill * 1e-6)) : 0;
      book.openRisk += t.state === "open" ? on + (t.rest ?? 0) : k.risk;
      book.filled! += on;
      book.margin += (Math.max(left, all) * k.entry) / (t.leverage || proprLeverage(k.coin));
      book.sides.set(k.coin, k.side);
      continue;
    }
    // With the wider stop its risk was reckoned to that stop, so the fees are taken on their own.
    const fees = t.soft ? k.size * k.entry * 2 * PROPR_FEE : Math.max(0, k.risk - k.size * Math.abs(k.entry - k.stop));
    const risk = Math.max(0, dir * (k.entry - t.stop)) * left + fees * (left / k.size);
    book.openRisk += risk;
    if (t.state === "open") book.filled! += risk;
    book.margin += (left * k.entry) / (t.leverage || proprLeverage(k.coin));
    book.sides.set(k.coin, k.side);
  }
  return book;
}
/** Whether one more trade of `risk` dollars could, with everything else going wrong too, end the day past the limit. */
export const dayHolds = (size: number, book: ProprBook, risk: number): boolean => Math.min(0, book.day) - book.openRisk - risk >= -LIVE_LIMITS.dayWorst * size;

export type LiveStep =
  | { do: "cancel"; orders: string[]; why?: string }
  | { do: "close"; why: string; positionId: string; qty: number }
  | { do: "reduce"; at: string; positionId: string; qty: number }
  | { do: "stop"; price: number; positionId: string; qty: number; bare: boolean }
  | { do: "target"; price: number; positionId: string; qty: number }
  | { do: "opened"; positionId: string | null }
  | { do: "ended"; how: string };

/**
 * Whether the owner may put his own stop or target there: null, or why not. A stop is never farther than the one the
 * trade was sized to, so the risk it was allowed with is never raised. `mark` is the price now, when known.
 */
export function mineProblem(t: LiveTrade, mine: { stop?: number; target?: number }, mark: number | null): string | null {
  const dir = t.ticket.side === "long" ? 1 : -1;
  const { stop, target } = mine;
  const bad = (x: number | undefined) => x != null && !(Number.isFinite(x) && x > 0);
  if (bad(stop) || bad(target)) return "That is not a price.";
  if (stop != null && dir * (stop - t.ticket.stop) < 0) return "The stop can be moved nearer, not farther than the one the trade was sized to.";
  if (stop != null && mark != null && mark > 0 && dir * (mark - stop) <= 0) return "That stop is past the price now. Use Close trade.";
  if (target != null && dir * (target - (mark != null && mark > 0 && t.state === "open" ? mark : t.ticket.entry)) <= 0) return "The target has to be past the price.";
  if (stop != null && target != null && dir * (target - stop) <= 0) return "The target has to be past the stop.";
  return null;
}

/** The coach's stop as it stands, never farther from the entry than the one the trade was sized to. The owner's own stands over it. */
export function wantedStop(t: LiveTrade, c: CoachTrade | null, nowSec: number, szDecimals: number): number {
  if (t.mine?.stop != null) return hlPrice(t.mine.stop, szDecimals);
  // A stop the owner put on the call sheet is for an order not yet sent: a trade's stop is moved on the trade.
  const his = c && c.stopBy !== "you" && initialStop(c) != null ? stopAt(stopPath({ ...c, own: undefined }), nowSec) : null;
  if (his == null || !(his > 0)) return t.stop;
  const px = hlPrice(his, szDecimals);
  // His stop still where a close takes it out: the book holds the wider one. Moved by him since, his is a price again.
  // Never back out from a stop that has since been brought nearer than his price.
  if (t.soft && Math.abs(px - hlPrice(t.soft.price, szDecimals)) <= px * EPS) return (t.ticket.side === "long" ? t.stop > px * (1 + EPS) : t.stop < px * (1 - EPS)) ? t.stop : hlPrice(t.soft.hard, szDecimals);
  return t.ticket.side === "long" ? Math.max(t.stop, px) : Math.min(t.stop, px);
}

/**
 * What one trade needs now. `entry` is the order it began with, `orders` every order of its coin, `off` a reason to
 * take nothing new (switched off, or a loss limit). Steps are carried out in order; the next pass reads again.
 */
export function liveSteps(t: LiveTrade, c: CoachTrade | null, entry: PxOrder | null, orders: PxOrder[], pos: PxPosition | null, szDecimals: number, nowMs: number, off: string | null, closed = true): LiveStep[] {
  const out: LiveStep[] = [];
  const mine = orders.filter((o) => o.base === t.ticket.coin && isLive(o));
  // Any part of it: one beyond the first may fill while the first is being taken back.
  const filled = (entry ? num(entry.cumulativeQuantity) : 0) + orders.filter((o) => t.rungs?.some((r) => r.id === o.intentId)).reduce((x, o) => x + num(o.cumulativeQuantity), 0);
  // A call that cannot be read is not a coach's exit: an order still waiting is taken back, a position keeps its stop.
  const over = !!c && DONE.includes(c.status);
  const plan = c ? pilotPlan(c) : null;

  // The parts of a zone still resting beyond the first, and the stops and targets that come with them: not yet this position's.
  const rungs = mine.filter((o) => t.rungs?.some((r) => r.id === o.intentId));
  const theirs = new Set((t.rungs ?? []).filter((r) => rungs.some((o) => o.intentId === r.id)).flatMap((r) => [r.stop, r.target ?? ""]));
  // Taken back with the stop and target that came with each.
  const parts = [...rungs, ...mine.filter((o) => theirs.has(o.intentId))].map((o) => o.orderId);
  const resting = [...(entry && isLive(entry) ? [entry.orderId] : []), ...parts];
  let drop: string | null = null;
  if (resting.length) {
    if (off) drop = off;
    else if (over || !c) drop = "the coach is out";
    // Once some of a zone is on, the price written for his entry may be his fill: only the side says it is another trade.
    else if (!plan || plan.side !== t.ticket.side || (entry && isLive(entry) && (plan.entry !== t.plan.entry || (filled === 0 && plan.stop !== t.plan.stop && c?.status === "planned")))) drop = "the coach changed it";
    else if (nowMs - t.posted > PROPR_LIMITS.staleWaitMs || (c && expired(c, nowMs))) drop = "not filled in time";
    // A zone still waiting whole while the coach, in, takes some off or moves his stop: no longer the trade he entered.
    else if (t.ticket.rungs && filled === 0 && c?.status === "open" && touched(c, nowMs)) drop = "he has changed it since";
  }

  if (t.state === "resting" && !(filled > 0) && !pos) {
    if (!entry) return out;
    if (drop) return [{ do: "cancel", orders: resting, why: drop }];
    if (!isLive(entry) && entry.status !== "filled") return [{ do: "cancel", orders: mine.map((o) => o.orderId) }, { do: "ended", how: t.how ?? entry.status }];
    return out;
  }
  if (t.state === "resting") out.push({ do: "opened", positionId: entry?.positionId ?? pos?.positionId ?? null });
  if (drop && resting.length) out.push({ do: "cancel", orders: resting });

  if (!pos) {
    // Just filled, it may not be listed yet, and one read can miss it: gone only when several passes in a row say so,
    // and the fills show what took it off (`closed`). Without that, Propr's list of positions or of fills is behind:
    // the stop stays on the book and the trade's risk stays counted, until the fill shows or the wait is over.
    if ((t.gone ?? 0) >= GONE_PASSES && (closed || nowMs - (t.seen ?? t.filledAt ?? 0) > GONE_WAIT_MS)) {
      const left = mine.map((o) => o.orderId);
      if (left.length) out.push({ do: "cancel", orders: left });
      out.push({ do: "ended", how: t.how ?? "stop or target" });
    }
    return out;
  }
  const qty = num(pos.quantity);
  const positionId = pos.positionId;
  const long = t.ticket.side === "long";
  const since = t.filledAt ?? nowMs;
  const events = c ? tradeEvents(c).filter((e) => Date.parse(e.at) >= since) : [];
  // Nothing is added to a trade that is being closed: what still rests of it goes first.
  const pull = !drop && parts.length ? [{ do: "cancel" as const, orders: parts }] : [];
  if (over || t.how || events.some((e) => e.kind === "close")) {
    out.push(...pull, { do: "close", why: t.how ?? "the coach is out", positionId, qty });
    return out;
  }
  const stop = wantedStop(t, c, Math.floor(nowMs / 1000), szDecimals);
  const mark = num(pos.markPrice);
  if (mark > 0 && (long ? mark <= stop : mark >= stop)) {
    out.push(...pull, { do: "close", why: "price is past the stop", positionId, qty });
    return out;
  }
  // Nor once the coach takes profit, the stop is moved by him or by the owner, or the owner takes some off: the zone has been worked.
  if ((c && tradeEvents(c).some((e) => e.kind === "tp")) || t.cuts?.length || Math.abs(stop - (t.soft ? hlPrice(t.soft.hard, szDecimals) : t.ticket.stop)) > t.ticket.stop * EPS) out.push(...pull);
  // Told by what they do, not by how Propr names them: an order that takes the position off at a trigger price.
  const exits = mine.filter((o) => o !== entry && !theirs.has(o.intentId) && o.side === (long ? "sell" : "buy") && num(o.triggerPrice) > 0);
  // By its name where Propr gives one: a target the price has just reached must not read as a spare stop. Otherwise a target waits past the price, a stop behind it.
  const isTarget = (o: PxOrder) => (/take/i.test(o.type) ? true : /stop/i.test(o.type) ? false : mark > 0 && (long ? num(o.triggerPrice) > mark : num(o.triggerPrice) < mark));
  const stops = exits.filter((o) => !isTarget(o));
  const good = stops.find((o) => Math.abs(num(o.triggerPrice) - stop) <= stop * EPS && num(o.quantity) >= qty * (1 - EPS));
  // One at a time: a stop sent a moment ago is given time to show before another is thought of.
  if (!good && nowMs - (t.stopSent ?? 0) > STOP_EVERY_MS) out.push({ do: "stop", price: stop, positionId, qty, bare: !stops.length });
  else if (good && stops.length > 1) out.push({ do: "cancel", orders: stops.filter((o) => o !== good).map((o) => o.orderId) });
  // The owner's target: put on, and the old one cleared only once it is.
  if (t.mine?.target != null) {
    const want = hlPrice(t.mine.target, szDecimals);
    const tps = exits.filter(isTarget);
    const there = tps.find((o) => Math.abs(num(o.triggerPrice) - want) <= want * EPS && num(o.quantity) >= qty * (1 - EPS));
    if (!there) {
      if (nowMs - (t.targetSent ?? 0) > STOP_EVERY_MS) out.push({ do: "target", price: want, positionId, qty });
    }
    else if (tps.length > 1) out.push({ do: "cancel", orders: tps.filter((o) => o !== there).map((o) => o.orderId) });
  }
  let left = qty;
  // The coach's share is of his whole trade: of ours, less what the owner has already taken off himself.
  const kept = (t.cuts ?? []).filter((k) => t.took.includes(k.at)).reduce((x, k) => x * (1 - Math.min(100, Math.max(0, k.pct)) / 100), 1);
  for (const e of events) {
    if (e.kind !== "tp" || !e.pct || !(e.pct > 0) || t.took.includes(e.at)) continue;
    const cut = Math.min(left, (Math.max(t.qty ?? 0, qty) * kept * e.pct) / 100);
    if (cut > 0) out.push({ do: "reduce", at: e.at, positionId, qty: cut });
    left -= cut;
  }
  // And what the owner takes off himself, of what is on now.
  for (const k of t.cuts ?? []) {
    if (t.took.includes(k.at)) continue;
    const cut = (left * k.pct) / 100;
    if (cut > 0) out.push({ do: "reduce", at: k.at, positionId, qty: cut });
    left -= cut;
  }
  return out;
}

const base = (accountId: string, coin: string, side: "long" | "short") => ({ accountId, exchange: "hyperliquid", productType: "perp", positionSide: side, asset: coin, base: coin, quote: "USDC", side: side === "long" ? "sell" : "buy", reduceOnly: true }) as const;
/** An order that takes some or all of a position off now. */
export const outOrder = (accountId: string, coin: string, side: "long" | "short", positionId: string, qty: number, all: boolean, intentId: string): LiveOrder => ({ ...base(accountId, coin, side), intentId, positionId, type: "market", timeInForce: "IOC", quantity: hlWire(qty), closePosition: all });
/** A target for a position that is on. */
export const targetOrder = (accountId: string, coin: string, side: "long" | "short", positionId: string, qty: number, price: number, intentId: string): LiveOrder => ({ ...base(accountId, coin, side), intentId, positionId, type: "take_profit_limit", timeInForce: "GTC", quantity: hlWire(qty), price: hlWire(price), triggerPrice: hlWire(price) });
/** A stop for a position that is on. */
export const stopOrder = (accountId: string, coin: string, side: "long" | "short", positionId: string, qty: number, price: number, intentId: string): LiveOrder => ({ ...base(accountId, coin, side), intentId, positionId, type: "stop_market", timeInForce: "GTC", quantity: hlWire(qty), triggerPrice: hlWire(price) });
