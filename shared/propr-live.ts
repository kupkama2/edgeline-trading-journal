/**
 * The pilot's trades on a real Propr account: what is kept of each, and what to do with one given what the coach
 * has said and what the account shows. No reading or sending here (server/propr-live.ts does both).
 */
import { hlPrice, hlWire } from "./hl-orders";
import { initialStop, stopAt, stopPath, tradeEvents } from "./call-sheet-trades";
import type { CoachTrade } from "./call-sheet-view";
import { pilotPlan, type CallConfidence } from "./pilot";
import { FIRST_SHARE, PROPR_FEE, PROPR_LIMITS, expired, inSteps, ranOut, tooOld, touched, proprLeverage, takeSide, type ProprBook, type ProprDecision, type ProprOrder, type ProprTicket, type SoftStop } from "./propr";

/** What ends or passes a one-step challenge, of the account's size. */
export const PROPR_RULES = { day: 0.03, total: 0.06, target: 0.1 } as const;
export const LIVE_LIMITS = {
  /** Of the account's size: the day's loss, open trades included, at which everything is closed and the sender switches itself off. Propr's end is 3%. */
  dayOut: 0.022,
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
  averageFillPrice?: string | null;
  reduceOnly?: boolean;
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
  orderId?: string;
  price?: string;
  quantity?: string;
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
  /** The part that comes off at the coach's first target. */
  first?: true;
  /** It closes the trade. */
  out?: true;
  /** For that part: how much was on when it was sent. */
  had?: number;
}
export type LiveOrder = Omit<ProprOrder, "type" | "timeInForce"> & { type: ProprOrder["type"] | "market"; timeInForce: "GTC" | "IOC"; positionId?: string; closePosition?: boolean };

export interface LiveTrade {
  id: string;
  source: string;
  instrument: string;
  ticket: ProprTicket;
  leverage: number;
  /** How many decimals the market's sizes have, as Hyperliquid lists it: kept so the trade is managed when that list cannot be read. */
  sz?: number;
  /** What the coach's prices are above this market's: he quotes the future. */
  gap?: number;
  /** When it was sent (ms). */
  at: number;
  /** When the coach posted it (ms). */
  posted: number;
  /** On a market beside crypto: the call was clear enough for a crypto trade's risk when it was sent. */
  clear?: boolean;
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
  /** What each of its own orders has filled, by the id it went out under: how much, at what price, in or out, and Propr's name for it. */
  did?: Record<string, { q: number; px: number; out?: true; oid: string }>;
  /** Propr keeps one position a side of a coin. This trade shares it, or did, with another: what it holds is told by its own orders alone, to its end. */
  shared?: true;
  /** Of one that shares its position: the last stop and target sent for it, as price and size. */
  stopAs?: string;
  /** A stop Propr refused for it: the one before stands until another is wanted. */
  stopNo?: number;
  /** A target Propr refused for it, as price and size. */
  targetNo?: string;
  targetAs?: string;
  /** Of what it held, what went without an order of its own (sold in Propr's app, say), and the passes in a row that some is missing. */
  off?: number;
  short?: number;
  filledAt?: number;
  /** The coach's profit-takes already sent, by their time. */
  took: string[];
  /** What it got in at, once some came off at the coach's first target: its stop is no farther than this. */
  even?: number;
  /** How many times Propr refused that sale: after `FIRST_TRIES` the coach's own word is waited for. */
  firstNo?: number;
  /** When the last of those parts went out (ms). */
  tookAt?: number;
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
  /** The owner's own stop and target, in this market's prices. They stand over the coach's until taken away. */
  mine?: { stop?: number; target?: number };
  /** It has no target, though it may have been sent with one. "clear": the owner took his away and the coach has none, so what is on the book as one goes. */
  noTarget?: "clear" | "none";
  /** The price it was filled at, as Propr has the position. */
  fill?: number;
  /** The scale its size was worked out with (1 left out). */
  scale?: number;
  /** Parts the owner took off himself: when, and what share of what was on then. `key` names the press: sent again after a lost answer, it is the same part. */
  cuts?: { at: string; pct: number; key?: string }[];
  /** When a stop was last sent for the position (ms). */
  stopSent?: number;
  /** How much of it that stop was for. */
  stopQty?: number;
  /** A zone worked in parts: the orders resting beyond the first, once sent, each with the stop and target that come with it. */
  rungs?: { id: string; stop: string; target?: string }[];
  /** The coach is out on a candle closing beyond `price`: the stop on the book is the wider `hard`, for a price that runs before the candle ends. */
  soft?: SoftStop;
  /** What those still resting would lose at the stop in force, and how many have filled. Without a zone: what is left of its one order, filled in part. */
  rest?: number;
  added?: number;
  /** Of `rungs`, the ids taken back only because too much was on: sent again once there is room. `again` counts the times. */
  room?: string[];
  again?: number;
  /** A woken pass saw it filled. */
  filledWoken?: true;
  /** How often a close was sent at a loss limit. */
  outs?: number;
  /** When an order that takes all of it off last went out (ms), of which position, and whether a woken pass sent it. */
  closeSent?: { at: number; of?: string; woken?: true };
  /** The owner asked for it to be closed. */
  quit?: true;
  /** He asked as the cancel of an order: if it turns out to have filled, it is kept, with its stop. */
  cancelOnly?: true;
  /** That happened: what had filled stays on, and nothing more of the trade goes out. */
  noMore?: true;
  /** Pushed through by the owner, whatever kept it out: the press it came from, and what stood on the call until then, its decision and its earlier order, which stand again if this does not fill. */
  forced?: { key: string; was?: ProprDecision; had?: LiveTrade };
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
  /** The coin it was made on, when it is not always the same one, and the moment its orders' ids are made of (ms). */
  coin?: string;
  ms?: number;
  /** An order of it that filled after it had failed was told. */
  told?: true;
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
  /** Several trades of one coin at once: a long and a short held apart, two longs each with a stop of its own. Passed, a coin takes one trade each way. */
  testBoth?: LiveTest;
  /** Coaches' levels being worked: when each was first seen (seconds), and the gap then. */
  levels?: Record<string, { at: number; gap: number }>;
  /** Why it switched itself off. */
  halted?: string;
  /**
   * While everything is closed at a loss limit, since `at` (ms): what else was on the account then. Its positions (how
   * often a close was sent and when last, for how many passes it is gone), and its orders, null
   * until read: those that open one, and the stops and targets of a position (`exit`).
   */
  pull?: { at: number; positions: Record<string, { n: number; at: number; gone?: number }>; orders: Record<string, { exit?: string; gone?: number }> | null };
  trades: LiveTrade[];
  decisions: ProprDecision[];
  /** When a call that was seen waiting was first seen with the coach in (ms): the sheet keeps only when he gave the plan. */
  inAt?: Record<string, number>;
  /** Plans that had been put aside and are looked at again because the coach got in: his own time for that, and what was decided before. It stands again once the call no longer says so. */
  taken?: Record<string, { openedAt: string; was: ProprDecision }>;
  /** The first of a call's two steps as it stands, from when it counts (ms), and once price got there, when. `through`: the side and entry (his own price) price was through since. `off`: the price that ends the plan (`voidOf`) came before the first. */
  first?: Record<string, { as: string; since: number; at?: number; through?: string; off?: number }>;
  /** When the calls were last looked at (ms), to five minutes. */
  lookedAt?: number;
  /** Calls not sent yet, as last looked at: price still far off (`off`, a share of it), or their own condition not met (`cond`). */
  waiting?: { id: string; source: string; instrument: string; side: string; entry: number; off?: number; cond?: string }[];
  /** The owner's scale of a call's risk (1 left out): half, double. Kept by call, so it stands when the order is sent again. */
  scale?: Record<string, number>;
  /** The owner's risk per trade for a coach, in dollars, by the coach's id, for what is sent from then on. One not in it trades at the usual size. */
  coach?: Record<string, number>;
  /** Calls whose order was out as its coach's size changed, or was scaled: the share of the usual risk it went out at. */
  sized?: Record<string, { coach: string; share: number }>;
  /** By call: when the owner took away, on the trade, the target he had given on the call sheet (ms). An order sent again goes without it. */
  untarget?: Record<string, number>;
  /** Waiting calls seen with price still short of their entry, as they stood then: taken as price goes through it, not on a pullback. */
  broke?: Record<string, { side: string; entry: number }>;
  /** Orders for a breakout that did not fill, by call. */
  unfilled?: Record<string, number>;
  /** Calls the coach is in that wait here, for price to come back from near his stop or for room, and since when (ms): a touch of the stop from there on ends them. */
  near?: Record<string, number>;
  /** The owner's last presses that sent a call through and came to nothing: each stays used. */
  spent?: { key: string; how: string }[];
  /** Waiting calls whose own condition price has since been reached: when (ms). */
  triggered?: Record<string, number>;
  /** The condition each of those was met as: one the coach changes since is checked anew. */
  metAs?: Record<string, string>;
  /** Each waiting call's condition as last seen. */
  condAs?: Record<string, string>;
  /** Each waiting call's side, entry and stop as last seen, and since when they are these (ms; 0: as it was given). */
  planAs?: Record<string, { as: string; at: number }>;
  /** The day (UTC, as Propr counts them) whose end is told next. */
  reported?: string;
  /** Dollars, as last read. */
  day?: number;
  total?: number;
  /** What is on the account, whoever opened it. */
  positions?: LivePosition[];
  /** Positions with more on them than the trades that share them hold, by id, and for how many passes. */
  extra?: Record<string, number>;
}
export interface LivePosition {
  id: string;
  coin: string;
  side: string;
  mark: number;
  /** Dollars, before the fee out. */
  pnl: number;
  /** How much is on now (absent in a record read before it was kept). */
  qty?: number;
}
export const livePositions = (list: PxPosition[]): LivePosition[] => list.map((p) => ({ id: p.positionId, coin: p.base, side: p.positionSide, mark: num(p.markPrice), pnl: Math.round(num(p.unrealizedPnl) * 100) / 100, qty: num(p.quantity) }));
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
/**
 * What is still lost if the stop in force is hit; nothing once it is past the entry. `on` is how much of it is on now,
 * where the account says: a trade with part taken off risks what is left, not the most it held.
 */
export const stopRisk = (t: LiveTrade, on?: number | null): number => Math.max(0, (t.ticket.side === "long" ? 1 : -1) * (t.ticket.entry - t.stop)) * (on ?? (t.qty || t.ticket.size));

/** A part the owner asked off that has not been taken yet, or whose order is still on its way. */
export const cutWaits = (t: LiveTrade): boolean => t.state === "open" && !!t.cuts?.length && (t.cuts.some((k) => !t.took.includes(k.at)) || t.sends.some((s) => s.orders[0]?.type === "market" && !s.orders[0].closePosition));
/** Whether the record holds the part a press named: the next press is another one. */
export const cutSeen = (t: LiveTrade, key: string | null): boolean => key != null && (t.cuts ?? []).some((k) => k.key === key);
/** The risk the owner asked for on a call, against the usual size: what he pressed, whether or not the order has been sent again at it. */
export const scaleWanted = (t: LiveTrade, asked: Record<string, number> | undefined): number => (asked ? asked[t.id] ?? 1 : t.scale ?? 1);
/** Sizes are compared to this. */
const EPS_Q = 1e-9;
const tidy = (q: number) => Math.round(q * 1e8) / 1e8;
/** What the trade's own orders took in and out: how much, and for how much. */
function ownFlow(t: LiveTrade) {
  const of = (out: boolean) => Object.values(t.did ?? {}).filter((d) => !!d.out === out);
  const sum = (l: { q: number; px: number }[]) => ({ q: l.reduce((x, d) => x + d.q, 0), paid: l.reduce((x, d) => x + d.q * d.px, 0) });
  return { in: sum(of(false)), out: sum(of(true)) };
}
/** How much of its coin a trade holds by its own orders. Null when none of them is known to have filled. */
export function ownQty(t: LiveTrade): number | null {
  const f = ownFlow(t);
  return f.in.q > 0 ? Math.max(0, tidy(f.in.q - f.out.q - (t.off ?? 0))) : null;
}
/** The price it got in at, over all its entries. */
export const ownEntry = (t: LiveTrade): number => {
  const f = ownFlow(t);
  return f.in.q > 0 ? f.in.paid / f.in.q : t.ticket.entry;
};
/** What was made on it at `mark`, by its own entry. */
const ownPnl = (t: LiveTrade, mark: number, qty: number) => (mark > 0 ? (t.ticket.side === "long" ? 1 : -1) * (mark - ownEntry(t)) * qty : 0);
/**
 * Keep what a trade's own orders have filled, from `listing`. Never less than was seen before: an order that has
 * dropped off the list has still filled. An order that sells at the market counts whole from when it is listed, so
 * that nobody sends it a second time for what it has yet to fill.
 */
export function noteFills(t: LiveTrade, own: Set<string>, listing: PxOrder[], fills: PxFill[] = []): void {
  for (const o of listing) {
    if (!own.has(o.intentId)) continue;
    const out = o.reduceOnly === true || num(o.triggerPrice) > 0 || /stop|take|market/i.test(o.type);
    const whole = o.status === "filled" || (out && isLive(o) && /^market$/i.test(o.type));
    const q = Math.max(num(o.cumulativeQuantity), whole ? num(o.quantity) : 0);
    const had = t.did?.[o.intentId];
    // One that was taken as sold whole and ended with less: what it did in the end.
    const ended = out && !isLive(o) && o.status !== "filled";
    // One still waiting is noted too: the fills name an order only as Propr does, and may be ahead of this list.
    if (!(q > 0) && !had && !isLive(o)) continue;
    const px = num(o.averageFillPrice) || had?.px || num((o as { price?: string }).price) || num(o.triggerPrice);
    (t.did ??= {})[o.intentId] = { q: ended ? q : Math.max(q, had?.q ?? 0), px, ...(out ? { out: true as const } : {}), oid: o.orderId };
  }
  const by = new Map(Object.values(t.did ?? {}).map((d) => [d.oid, d]));
  const got = new Map<string, number>();
  for (const f of fills) if (f.orderId && by.has(f.orderId)) got.set(f.orderId, (got.get(f.orderId) ?? 0) + num(f.quantity));
  got.forEach((q, oid) => void (by.get(oid)!.q = Math.max(by.get(oid)!.q, tidy(q))));
  // Gone with nothing filled: nothing to know of it.
  for (const o of listing) if (t.did?.[o.intentId]?.q === 0 && !isLive(o)) delete t.did[o.intentId];
}
/** A sale of its own is out and Propr has yet to list it. */
export const sellsOn = (t: LiveTrade): boolean => t.sends.some((s) => s.orders[0]?.type === "market");
/** What an order has yet to fill. */
export const leftOf = (o: PxOrder): number => Math.max(0, num(o.quantity) - num(o.cumulativeQuantity));
/** The trades on one side of a coin, those running. */
export const sideOn = (trades: LiveTrade[], coin: string, side: string): LiveTrade[] => trades.filter((t) => t.state !== "done" && t.ticket.coin === coin && t.ticket.side === side);
/** Two or more on one side of a coin: each goes by its own orders from now on. */
export function markShared(doc: Pick<ProprLive, "trades">): void {
  for (const t of doc.trades) if (t.state !== "done" && !t.shared && sideOn(doc.trades, t.ticket.coin, t.ticket.side).length > 1) t.shared = true;
}
/** What it holds by its orders alone, before anything taken off by guess. */
const byOrders = (t: LiveTrade): number => {
  const f = ownFlow(t);
  return Math.max(0, tidy(f.in.q - f.out.q));
};
/**
 * How much less the account holds than its trades on that side do together, and which of them it is taken from. What
 * was taken by guess before is given back first, as far as an order that showed late says where it went.
 */
export function missing(trades: LiveTrade[], pos: PxPosition | null): { t: LiveTrade; q: number }[] {
  if (!pos) return [];
  let back = tidy(num(pos.quantity) + trades.reduce((x, t) => x + (t.off ?? 0) - byOrders(t), 0));
  for (const t of [...trades].sort((a, b) => byOrders(a) - (a.off ?? 0) - (byOrders(b) - (b.off ?? 0)))) {
    if (!(back > EPS_Q)) break;
    const q = Math.min(back, t.off ?? 0);
    if (!(q > 0)) continue;
    t.off = tidy(t.off! - q);
    if (!(t.off > 0)) delete t.off;
    back = tidy(back - q);
  }
  const on = trades.filter((t) => (ownQty(t) ?? 0) > 0);
  let left = tidy(on.reduce((x, t) => x + ownQty(t)!, 0) - num(pos.quantity));
  // From one with a sale on its way that is not listed, then one whose stop or target price is reached, then the newest.
  const mark = num(pos.markPrice);
  const at = (t: LiveTrade, px: number | null | undefined, up: boolean) => px != null && mark > 0 && (up === (t.ticket.side === "long") ? mark >= px : mark <= px);
  const selling = (t: LiveTrade) => (sellsOn(t) ? 2 : at(t, t.stop, false) || at(t, t.mine?.target ?? (t.noTarget ? null : t.ticket.target), true) ? 1 : 0);
  const out: { t: LiveTrade; q: number }[] = [];
  for (const t of [...on].sort((a, b) => selling(b) - selling(a) || b.at - a.at)) {
    if (!(left > EPS_Q)) break;
    const q = Math.min(left, ownQty(t)!);
    out.push({ t, q });
    left = tidy(left - q);
  }
  return out;
}
/** A trade's own part of the position it shares, as a position; null when it holds none. */
export function partOf(t: LiveTrade, pos: PxPosition | null): PxPosition | null {
  const q = ownQty(t) ?? 0;
  if (!pos || !(q > 0)) return null;
  return { ...pos, quantity: String(q), entryPrice: String(ownEntry(t)), unrealizedPnl: String(ownPnl(t, num(pos.markPrice), q)) };
}
/** The same of a position as the record keeps it. */
export const livePart = (t: LiveTrade, p: LivePosition | undefined | null): LivePosition | null => {
  if (!p || !t.shared) return p ?? null;
  const qty = ownQty(t) ?? 0;
  return { ...p, qty, pnl: Math.round(ownPnl(t, p.mark, qty) * 100) / 100 };
};
/** What a trade that shared its position made, fees taken off: from its own orders, as Propr books each sale against the average of them all. */
export function ownResult(t: LiveTrade, fills: PxFill[]): number {
  const f = ownFlow(t);
  const mine = new Set(Object.values(t.did ?? {}).map((d) => d.oid));
  const fees = fills.filter((x) => x.orderId && mine.has(x.orderId)).reduce((x, y) => x + num(y.fee), 0);
  // What went without an order of its own: at the last price anything of the position was sold at.
  const last = fills.filter((x) => x.positionId === t.positionId && num(x.price) > 0).sort((a, b) => Date.parse(b.executedAt) - Date.parse(a.executedAt))[0];
  const rest = Math.max(0, f.in.q - f.out.q);
  // An exit for more than was left counts for what there was.
  // At the prices of the fills, where Propr has them: an order done a moment ago may not say its own yet.
  const paid = Object.values(t.did ?? {}).filter((d) => d.out && d.q > 0).reduce((x, d) => {
    const its = fills.filter((y) => y.orderId === d.oid && num(y.price) > 0 && num(y.quantity) > 0);
    const q = its.reduce((s, y) => s + num(y.quantity), 0);
    return x + d.q * (q > 0 ? its.reduce((s, y) => s + num(y.quantity) * num(y.price), 0) / q : d.px || (last ? num(last.price) : ownEntry(t)));
  }, 0);
  const got = paid * (f.out.q > f.in.q ? f.in.q / f.out.q : 1) + rest * (last ? num(last.price) : ownEntry(t));
  return (t.ticket.side === "long" ? 1 : -1) * (got - f.in.paid) - fees;
}
/** The step of the test that lets several trades share a side: the account says what each order filled. */
export const TEST_TELLS = "Each order says what it filled";
export const severalOn = (doc: { testBoth?: LiveTest | null }): boolean => doc.testBoth?.state === "passed" && doc.testBoth.steps.some((s) => s.ok && s.what === TEST_TELLS);
/**
 * Where another trade may join: only trades followed here are on that side, none is being closed, and what they hold
 * by their own orders is what the account holds. `own` names a trade's orders. An order of the owner's keeps it shut.
 */
export function joinsOf(doc: ProprLive, positions: PxPosition[], orders: PxOrder[], own: (t: LiveTrade) => Set<string>): Set<string> {
  const out = new Set<string>();
  if (!severalOn(doc)) return out;
  for (const t of doc.trades) {
    if (t.state === "done") continue;
    const { coin, side } = t.ticket;
    const all = sideOn(doc.trades, coin, side);
    if (all.some((x) => x.quit || x.noMore || (x.state === "open" && (x.how || !(ownQty(x)! > 0))))) continue;
    const held = num(positions.find((p) => p.base === coin && p.positionSide === side)?.quantity);
    if (Math.abs(held - all.reduce((x, y) => x + (ownQty(y) ?? 0), 0)) > held * 1e-6 + EPS_Q) continue;
    const ours = all.map(own);
    if (orders.some((o) => isLive(o) && o.base === coin && orderSide(o) === side && !ours.some((s) => s.has(o.intentId)))) continue;
    out.add(`${coin} ${side}`);
  }
  return out;
}
/** Whether something the owner pressed has not been carried out yet: a close, a part off, another size, his stop, orders to take back after Stop. */
export function livePending(d: { on: boolean; trades: LiveTrade[]; scale?: Record<string, number> }): boolean {
  return d.trades.some((t) => {
    // Taken back to go out again at the size he asked for: the pass saves that before it sends the new order, and
    // read just then the page saw nothing left to wait for and looked again only fifteen seconds later.
    if (t.state === "done") return t.how === "resized" && !t.filledAt && !t.quit;
    if (t.quit || t.sends.length > 0 || cutWaits(t)) return true;
    if (t.state === "resting") return !d.on || scaleWanted(t, d.scale) !== (t.scale ?? 1);
    // The one in force is rounded to the market's steps.
    return t.mine?.stop != null && Math.abs(t.mine.stop - t.stop) > t.stop * 1e-4;
  });
}
/** The page asks every fifteen seconds; every two for a while after a press, until what was pressed has happened. */
export const LIVE_POLL_MS = 15_000;
export const LIVE_SOON_MS = 2_000;
export const LIVE_SOON_FOR_MS = 90_000;
export const livePollMs = (d: Parameters<typeof livePending>[0] | null | undefined, pressedAt: number, now: number): number => (d && now - pressedAt < LIVE_SOON_FOR_MS && livePending(d) ? LIVE_SOON_MS : LIVE_POLL_MS);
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
/**
 * Whether a zone about to be worked in parts was worked already: a trade of the same coach, coin and side that met it
 * was on when the call was posted, so it is that plan told again (or saved twice), not a new one after it ended. One
 * that never filled counts where the plan itself was over (the coach out, its time up, the owner's word), not where
 * its order failed or its call was replaced by another on the sheet.
 */
export function zoneWorked(doc: Pick<ProprLive, "trades">, c: { id: string; source: string; posted: number; coin: string; side: string; zone: { near: number; far: number } }, onSheet: (id: string) => boolean): boolean {
  const [lo, hi] = [Math.min(c.zone.near, c.zone.far), Math.max(c.zone.near, c.zone.far)];
  return doc.trades.some((t) => {
    if (t.id === c.id || t.source !== c.source || t.ticket.coin !== c.coin || t.ticket.side !== c.side || !t.ticket.rungs) return false;
    if (t.state === "done" && !t.filledAt && !t.quit && !(onSheet(t.id) && ["the coach is out", "not filled in time"].includes(t.how ?? ""))) return false;
    const at = [t.ticket.entry, ...t.ticket.rungs.map((r) => r.entry)];
    return Math.min(...at) <= hi && Math.max(...at) >= lo && c.posted <= (t.closedAt ?? Infinity);
  });
}

export const emptyLive = (size: number): ProprLive => ({ on: false, account: null, size, from: 0, trades: [], decisions: [] });

export const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const LIVE_ORDER = ["pending", "open", "partially_filled"];
export const isLive = (o: Pick<PxOrder, "status">): boolean => LIVE_ORDER.includes(o.status);
/**
 * The side of the position an order opens or takes off, told by what it does: one that takes off sells a long. Not by
 * the position side Propr lists: it gives the stop and target of a short as "long" (seen on 26 Dec 2026).
 */
export const orderSide = (o: Pick<PxOrder, "side" | "type" | "triggerPrice" | "reduceOnly">): "long" | "short" => {
  // A `reduceOnly` listed as false is not believed over a trigger: whether Propr lists it right for these is not known.
  const exit = o.reduceOnly === true || num(o.triggerPrice) > 0 || /stop|take/i.test(o.type);
  return exit === (o.side === "sell") ? "long" : "short";
};
const DONE = ["win", "loss", "be", "closed"];
const EPS = 1e-9;
/** How long a stop that was sent is waited for before another is. Price past the stop closes the position meanwhile. */
export const STOP_EVERY_MS = 3 * 60_000;
/** Passes in a row a position must be missing from Propr's list before it is taken as closed: one bad read must not strip its stop. */
export const GONE_PASSES = 3;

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

/**
 * The positions, each losing one that was sold from in the last minute counted for no more than its fills leave of it:
 * the list may be late, and the loss of what is gone is in the fills already.
 */
export const stillOn = (fills: PxFill[], positions: PxPosition[], nowMs: number): PxPosition[] =>
  positions.map((p) => {
    if (!(num(p.unrealizedPnl) < 0)) return p;
    const its = fills.filter((f) => f.positionId === p.positionId);
    const sold = its.filter((f) => num(f.realizedPnl) !== 0);
    const opened = its.filter((f) => num(f.realizedPnl) === 0).reduce((x, f) => x + num(f.quantity), 0);
    // What it was opened with is not known: counted whole.
    if (!(opened > 0) || !sold.some((f) => nowMs - Date.parse(f.executedAt) < 60_000)) return p;
    const left = Math.max(0, opened - sold.reduce((x, f) => x + num(f.quantity), 0)) / num(p.quantity);
    return left < 1 - 1e-6 ? { ...p, unrealizedPnl: String(num(p.unrealizedPnl) * left) } : p;
  });

/**
 * Where the challenge ends, as results in all, and how far the account is from each end. The day's limit is of the
 * closed balance at midnight UTC, so it moves with the account. Null where the limit in all would come first.
 */
export function challengeEnds(size: number, total: number, day: number | null) {
  const fail = -PROPR_RULES.total * size;
  const pass = PROPR_RULES.target * size;
  const midnight = day == null ? null : total - day;
  const daily = midnight == null ? null : midnight - PROPR_RULES.day * (size + midnight);
  const room = (end: number) => Math.max(0, total - end);
  return {
    fail: { at: fail, room: room(fail) },
    daily: daily == null || daily <= fail ? null : { at: daily, room: room(daily) },
    pass: { at: pass, room: Math.max(0, pass - total) },
  };
}

/** Where the account stands for the next call: its own trades, and anything else found on it. `fills` as Propr lists them, for what is booked already. */
export function liveBook(doc: ProprLive, positions: PxPosition[], orders: PxOrder[], fills: PxFill[], nowMs: number): ProprBook {
  const { day, total } = results(fills, positions, nowMs);
  const book: ProprBook = { openRisk: 0, filled: 0, margin: 0, day, sides: new Map(), plans: [] };
  // What the followed trades stand at now is in both results: taken out, as their risk is counted whole, from the entry.
  let now = 0;
  for (const p of positions) takeSide(book, p.base, p.positionSide === "short" ? "short" : "long");
  for (const o of orders) if (isLive(o)) takeSide(book, o.base, orderSide(o));
  for (const t of doc.trades) {
    if (t.state === "done") continue;
    const k = t.ticket;
    book.plans!.push({ source: t.source, coin: k.coin, side: k.side, entry: t.plan.entry, stop: t.plan.stop });
    const whole = positions.find((p) => p.positionId === t.positionId);
    // One that shares its position counts by its own part; none of it left, it is closed though the record has yet to say so.
    const pos = whole && t.shared ? partOf(t, whole) ?? { ...whole, quantity: "0", unrealizedPnl: "0" } : whole;
    const left = t.state === "open" && pos ? num(pos.quantity) : k.size;
    // Price through the stop before it is out: it has lost more than its risk.
    const down = t.state === "open" && pos ? -num(pos.unrealizedPnl) : 0;
    now -= down;
    // Gone from the list with a result booked: closed, though the record waits a few passes to call it so. Its loss is in the day.
    const gone = t.state === "open" && !pos && !!t.positionId && fills.some((f) => f.positionId === t.positionId && num(f.realizedPnl) !== 0);
    // Out of what was filled, the fee of the way in is in the day too.
    const paid = t.state === "open" ? 1 : 2;
    const dir = k.side === "long" ? 1 : -1;
    if (k.rungs) {
      // In parts: what is on, from where it was filled, and what still rests. Before any is sent, the whole of it.
      const all = k.size + k.rungs.reduce((x, r) => x + r.size, 0);
      const fill = pos && num(pos.entryPrice) > 0 ? num(pos.entryPrice) : k.entry;
      const on = t.state === "open" && !gone ? Math.max(down, Math.max(0, dir * (fill - t.stop)) * left * (1 + (paid * PROPR_FEE * fill) / Math.max(Math.abs(fill - t.stop), fill * 1e-6))) : 0;
      book.openRisk += t.state === "open" ? on + (t.rest ?? 0) : k.risk;
      book.filled! += t.state === "open" ? on : k.market ? k.risk : 0;
      book.margin += (Math.max(left, all) * k.entry) / (t.leverage || proprLeverage(k.coin));
      takeSide(book, k.coin, k.side);
      continue;
    }
    // With the wider stop its risk was reckoned to that stop, so the fees are taken on their own.
    const fees = t.soft ? k.size * k.entry * 2 * PROPR_FEE : Math.max(0, k.risk - k.size * Math.abs(k.entry - k.stop));
    const risk = gone ? 0 : Math.max(down, Math.max(0, dir * (k.entry - t.stop)) * left + (fees / 2) * paid * (left / k.size));
    // An order that filled in part still rests for what is left: that may fill too, and is counted beside what is on.
    book.openRisk += risk + (t.state === "open" ? t.rest ?? 0 : 0);
    // One sent at the price now is as good as on.
    if (t.state === "open" || k.market) book.filled! += risk;
    book.margin += (left * k.entry) / (t.leverage || proprLeverage(k.coin));
    takeSide(book, k.coin, k.side);
  }
  book.lost = Math.min(0, day - now);
  book.lostAll = Math.min(0, total - now);
  return book;
}
/**
 * The trades whose resting orders no longer fit beside what is on, by id. Each is held against what is on alone: they
 * are not all going to fill, and as one does, those that no longer fit are pulled.
 */
export function noRoom(size: number, book: ProprBook, trades: LiveTrade[]): Set<string> {
  const out = new Set<string>();
  for (const t of trades) {
    const rests = t.state === "resting" && !t.ticket.market ? t.ticket.risk : t.state === "open" ? t.rest ?? 0 : 0;
    if (rests > 0 && !lossHolds(size, book, rests)) out.add(t.id);
  }
  return out;
}
/**
 * Whether `risk` dollars more may go on. By the day, it is held against what is lost already, on its own: the owner does
 * not count on every stop being hit in one day, and near the day's limit everything is closed (`dayOut`). By the
 * account, with everything that is on going wrong too. What only rests is not counted.
 */
export const lossHolds = (size: number, book: ProprBook, risk: number): boolean =>
  (book.lost ?? Math.min(0, book.day)) - risk >= -LIVE_LIMITS.dayOut * size && (book.lostAll ?? 0) - (book.filled ?? book.openRisk) - risk >= -LIVE_LIMITS.totalOut * size;
/** Whether the loss is where everything is closed. */
export const lossOut = (size: number, day: number, total: number): boolean => day <= -LIVE_LIMITS.dayOut * size || total <= -LIVE_LIMITS.totalOut * size;
/** What the prices now make of the open trades, against the marks they were last read at. One without a price stands as read. */
export const movedBy = (positions: LivePosition[], mids: Record<string, number>): number =>
  positions.reduce((x, p) => x + (mids[p.coin] > 0 && p.mark > 0 ? (p.side === "short" ? -1 : 1) * (mids[p.coin] - p.mark) * (p.qty ?? 0) : 0), 0);

export type LiveStep =
  | { do: "cancel"; orders: string[]; why?: string }
  | { do: "close"; why: string; positionId: string; qty: number }
  | { do: "reduce"; at: string; positionId: string; qty: number; stop?: number; exits?: string[]; even?: number }
  /** Sharing its position: take `orders` off, then put one on for `qty` at `price` (none where it is null). `have` is what it held when this was worked out. */
  | { do: "swap"; what: "stop" | "target"; orders: string[]; price: number | null; positionId: string; have: number; qty: number; bare: boolean }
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
  // An order still waiting: a stop on the wrong side of its entry would close it at the market as it fills.
  if (stop != null && t.state === "resting" && dir * (t.ticket.entry - stop) <= 0) return "The stop has to be behind the entry.";
  if (stop != null && mark != null && mark > 0 && dir * (mark - stop) <= 0) return "That stop is past the price now. Use Close trade.";
  if (target != null && dir * (target - (mark != null && mark > 0 && t.state === "open" ? mark : t.ticket.entry)) <= 0) return "The target has to be past the price.";
  if (stop != null && target != null && dir * (target - stop) <= 0) return "The target has to be past the stop.";
  return null;
}

/** The coach's stop as it stands, never farther from the entry than the one the trade was sized to. The owner's own stands over it. */
export function wantedStop(t: LiveTrade, c: CoachTrade | null, nowSec: number, szDecimals: number): number {
  if (t.mine?.stop != null) return hlPrice(t.mine.stop, szDecimals);
  const his = hisStop(t, c, nowSec, szDecimals);
  if (t.even == null) return his;
  const even = hlPrice(t.even, szDecimals);
  return t.ticket.side === "long" ? Math.max(his, even) : Math.min(his, even);
}
function hisStop(t: LiveTrade, c: CoachTrade | null, nowSec: number, szDecimals: number): number {
  // A stop the owner put on the call sheet is for an order not yet sent: a trade's stop is moved on the trade.
  const his = c && c.stopBy !== "you" && initialStop(c) != null ? stopAt(stopPath({ ...c, own: undefined }), nowSec) : null;
  if (his == null || !(his > 0)) return t.stop;
  const px = hlPrice(his, szDecimals);
  // His stop still where a close takes it out: the book holds the wider one. Moved by him since, his is a price again.
  // Never back out from a stop that has since been brought nearer than his price.
  if (t.soft && Math.abs(px - hlPrice(t.soft.price, szDecimals)) <= px * EPS) return (t.ticket.side === "long" ? t.stop > px * (1 + EPS) : t.stop < px * (1 - EPS)) ? t.stop : hlPrice(t.soft.hard, szDecimals);
  return t.ticket.side === "long" ? Math.max(t.stop, px) : Math.min(t.stop, px);
}

/** In `took`: what came off at the coach's first target, before he said so. */
export const AT_FIRST = "first target";
export const FIRST_TRIES = 3;
/** Nothing is added to a zone once the coach takes profit, the stop is moved by him or by the owner, or the owner takes some off. */
const worked = (t: LiveTrade, c: CoachTrade | null, stop: number, szDecimals: number): boolean =>
  !!(c && tradeEvents(c).some((e) => e.kind === "tp")) || !!t.cuts?.length || t.took.includes(AT_FIRST) || !!t.soft?.from || Math.abs(stop - (t.soft ? hlPrice(t.soft.hard, szDecimals) : t.ticket.stop)) > t.ticket.stop * EPS;

/** How many times the parts of a zone go out again after being taken back for want of room. */
export const ROOM_TRIES = 5;
/** Why an order that waited too long is taken back. */
type Pushed = { trades: LiveTrade[]; decisions: ProprDecision[]; spent?: ProprLive["spent"] };
/** What stands on a call the owner is about to push through: kept with the press. */
export function standing(doc: Pick<Pushed, "trades" | "decisions">, id: string): Pick<NonNullable<LiveTrade["forced"]>, "was" | "had"> {
  const had = doc.trades.find((t) => t.id === id);
  // Pushed through a moment ago and come to nothing: what stood before that.
  if (had?.forced && !had.quit) return { ...(had.forced.was ? { was: had.forced.was } : {}), ...(had.forced.had ? { had: had.forced.had } : {}) };
  const was = doc.decisions.find((d) => d.id === id);
  // Only the last one: a chain of them would grow with every press.
  return { ...(was ? { was } : {}), ...(had ? { had: had.forced ? { ...had, forced: { key: had.forced.key } } : had } : {}) };
}
/** Pushed-through orders that came to nothing give the call back as it was: its decision, its earlier order, or neither. */
export function putBack(doc: Pushed, again: (t: LiveTrade) => boolean): LiveTrade[] {
  const off = doc.trades.filter((t) => t.forced && t.state === "done" && !t.filledAt && !t.quit && (again(t) || /^(refused: |never reached Propr$|rejected$|expired$)/.test(t.how ?? "")));
  if (!off.length) return off;
  const ids = new Set(off.map((t) => t.id));
  doc.trades = [...off.flatMap((t) => t.forced!.had ?? []), ...doc.trades.filter((t) => !off.includes(t))];
  doc.decisions = [...off.flatMap((t) => t.forced!.was ?? []), ...doc.decisions.filter((d) => !ids.has(d.id))];
  doc.spent = [...off.map((t) => ({ key: t.forced!.key, how: t.how! })), ...(doc.spent ?? [])].slice(0, 50);
  return off;
}
export const TIMED_OUT = "not filled in time";
/** What part `i` of a zone would lose, stopped where the stop is now, fees included. */
export const partRisk = (t: LiveTrade, i: number): number => t.ticket.rungs![i].size * (Math.abs(t.ticket.rungs![i].entry - t.stop) + t.ticket.rungs![i].entry * 2 * PROPR_FEE);
/**
 * Which parts of a zone, taken back only because too much was on, may go out again, by their place in `rungs`: the
 * trade is on and stands as it did, and price has not passed them (sent then, they would fill at once). Whether there
 * is room is the caller's to say. A part is one of them only when Propr lists its order as gone with nothing filled.
 */
export function partsAgain(t: LiveTrade, c: CoachTrade | null, entry: PxOrder | null, orders: PxOrder[], pos: PxPosition | null, szDecimals: number, nowMs: number, inAt?: number): number[] {
  const { rungs, side } = t.ticket;
  if (!t.room?.length || !t.rungs || !rungs || t.state !== "open" || !pos || t.how || t.quit || t.noMore || t.sends.length || (t.again ?? 0) >= ROOM_TRIES) return [];
  if (!c || (c.status !== "open" && c.status !== "planned") || pilotPlan(c)?.side !== side || tooOld(c, t.posted, nowMs, inAt) || expired(c, nowMs)) return [];
  if (tradeEvents(c).some((e) => e.kind === "close") || worked(t, c, wantedStop(t, c, Math.floor(nowMs / 1000), szDecimals), szDecimals)) return [];
  // Less on than was filled: a fill the position does not show yet, whose risk is counted nowhere, or some taken off on Propr itself.
  const filled = num(entry?.cumulativeQuantity) + t.rungs.reduce((x, r) => x + num(orders.find((o) => o.intentId === r.id)?.cumulativeQuantity), 0);
  if (num(pos.quantity) < Math.max(filled, t.qty ?? 0) * (1 - EPS)) return [];
  const dir = side === "long" ? 1 : -1;
  const mark = num(pos.markPrice);
  return t.rungs.flatMap((r, i) => {
    const o = orders.find((x) => x.intentId === r.id);
    return t.room!.includes(r.id) && o && !isLive(o) && !(num(o.cumulativeQuantity) > 0) && mark > 0 && dir * (mark - rungs[i].entry) > 0 ? [i] : [];
  });
}

/**
 * What one trade needs now. `entry` is the order it began with, `orders` every order of its coin, `off` a reason to
 * take nothing new (switched off, or a loss limit). `leaving` are orders cancelled a moment ago, which the list may
 * still show. Steps are carried out in order; the next pass reads again.
 */
export function liveSteps(t: LiveTrade, c: CoachTrade | null, entry: PxOrder | null, orders: PxOrder[], pos: PxPosition | null, szDecimals: number, nowMs: number, off: string | null, leaving: Set<string> = new Set(), inAt?: number): LiveStep[] {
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
    else if (!t.forced && (tooOld(c, t.posted, nowMs, inAt) || ranOut(c, nowMs, inAt))) drop = TIMED_OUT;
    // Some came off at his first target: what has not filled by now would fill at the stop.
    else if (t.took.includes(AT_FIRST)) drop = "past his first target";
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
    // Just filled, it may not be listed yet, and one read can miss it: gone only when several passes in a row say so.
    if ((t.gone ?? 0) >= GONE_PASSES) {
      // Sharing its position, a sale of its own still on its way is not taken back.
      const left = mine.filter((o) => !t.shared || !/^market$/i.test(o.type)).map((o) => o.orderId);
      if (left.length) out.push({ do: "cancel", orders: left });
      // A stop left behind would sell what another trade holds of the position: not let go of before the last is off the list.
      if (!t.shared || !mine.length) out.push({ do: "ended", how: t.how ?? "stop or target" });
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
  const asked = wantedStop(t, c, Math.floor(nowMs / 1000), szDecimals);
  // Sharing its position, a price Propr has refused is not tried again: the stop would be off the book for each try.
  const stop = t.shared && t.stopNo != null && Math.abs(asked - t.stopNo) <= asked * EPS ? t.stop : asked;
  const mark = num(pos.markPrice);
  if (mark > 0 && (long ? mark <= asked : mark >= asked)) {
    out.push(...pull, { do: "close", why: "price is past the stop", positionId, qty });
    return out;
  }
  if (worked(t, c, stop, szDecimals)) out.push(...pull);
  // Told by what they do, not by how Propr names them: an order that takes the position off at a trigger price.
  const exits = mine.filter((o) => o !== entry && !theirs.has(o.intentId) && o.side === (long ? "sell" : "buy") && num(o.triggerPrice) > 0);
  // By its name where Propr gives one: a target the price has just reached must not read as a spare stop. Otherwise a target waits past the price, a stop behind it.
  const isTarget = (o: PxOrder) => (/take/i.test(o.type) ? true : /stop/i.test(o.type) ? false : mark > 0 && (long ? num(o.triggerPrice) > mark : num(o.triggerPrice) < mark));
  const stops = exits.filter((o) => !isTarget(o));
  if (t.shared) return [...out, ...sharedSteps()];
  // One he goes back to, cancelled a moment ago when he moved on from it, may be listed and gone: the stop that is there would be cleared for it.
  const good = stops.find((o) => !leaving.has(o.orderId) && Math.abs(num(o.triggerPrice) - stop) <= stop * EPS && num(o.quantity) >= qty * (1 - EPS));
  // More is on than the last stop was sent for, and than every stop on the book together: an order that had filled in
  // part filled further after its own stop gave way to a moved one. What was added has no stop at all, and is not left
  // without one for the wait below.
  const grown = t.stopQty != null && qty > t.stopQty * (1 + EPS) && stops.reduce((x, o) => x + (leaving.has(o.orderId) ? 0 : num(o.quantity)), 0) < qty * (1 - EPS);
  // One at a time: a stop sent a moment ago is given time to show before another is thought of.
  if (!good && (grown || nowMs - (t.stopSent ?? 0) > STOP_EVERY_MS)) out.push({ do: "stop", price: stop, positionId, qty, bare: !stops.length });
  else if (good && stops.length > 1) out.push({ do: "cancel", orders: stops.filter((o) => o !== good).map((o) => o.orderId) });
  // The owner's target: put on, and the old one cleared only once it is.
  if (t.mine?.target != null) {
    const want = hlPrice(t.mine.target, szDecimals);
    const tps = exits.filter(isTarget);
    const there = tps.find((o) => !leaving.has(o.orderId) && Math.abs(num(o.triggerPrice) - want) <= want * EPS && num(o.quantity) >= qty * (1 - EPS));
    if (!there) {
      if (nowMs - (t.targetSent ?? 0) > STOP_EVERY_MS) out.push({ do: "target", price: want, positionId, qty });
    }
    else if (tps.length > 1) out.push({ do: "cancel", orders: tps.filter((o) => o !== there).map((o) => o.orderId) });
  } else if (t.noTarget === "clear") {
    const tps = exits.filter(isTarget);
    if (tps.length) out.push({ do: "cancel", orders: tps.map((o) => o.orderId) });
  }
  out.push(...parted());
  return out;

  /**
   * One that shares its position: what its stops may sell, and its targets, is what it holds and no more, or they
   * would sell another trade's. Too much is taken off before the right one is put on, too little is added to.
   */
  function sharedSteps(): LiveStep[] {
    const cut = parted()[0];
    if (cut?.do === "reduce") return [{ ...cut, stop, exits: exits.map((o) => o.orderId) }];
    const steps: LiveStep[] = [];
    // An order that has filled in part came with a stop and target for all of it. The stop stands while it waits for the
    // rest, as price comes past the rest first. The target does not: price turning to it would sell another trade's.
    const partly = [entry, ...rungs].filter((o): o is PxOrder => !!o && isLive(o) && num(o.cumulativeQuantity) > 0);
    const waits = partly.reduce((x, o) => x + leftOf(o), 0);
    const came = mine.filter((o) => t.rungs?.some((r) => [r.stop, r.target].includes(o.intentId) && partly.some((p) => p.intentId === r.id)));
    const own = [...exits, ...came];
    const aim = (what: "stop" | "target", want: number | null, sent: { at?: number; as?: string }) => {
      const list = own.filter((o) => isTarget(o) === (what === "target"));
      const wrong = list.some((o) => (want == null ? what === "target" && t.noTarget === "clear" : Math.abs(num(o.triggerPrice) - want) > want * EPS));
      const on = tidy(list.reduce((x, o) => x + leftOf(o), 0));
      const over = on > (qty + (what === "stop" ? waits : 0)) * (1 + 1e-6);
      if (!wrong && !over && (want == null || on >= qty * (1 - 1e-6))) return;
      const px = want ?? (t.noTarget === "clear" ? null : num(list[0].triggerPrice));
      const swap = wrong || over;
      const size = swap ? qty : tidy(qty - on);
      // Refused at that price and size: tried again once it holds another.
      if (px != null && what === "target" && !swap && t.targetNo === `${hlWire(px)} ${hlWire(size)}`) return;
      // The same one sent a moment ago is given time to show.
      if (px != null && sent.as === `${hlWire(px)} ${hlWire(size)}` && nowMs - (sent.at ?? 0) <= STOP_EVERY_MS) return;
      steps.push({ do: "swap", what, orders: swap ? list.map((o) => o.orderId) : [], price: px, positionId, have: qty, qty: size, bare: what === "stop" && (swap || !list.length) });
    };
    aim("stop", stop, { at: t.stopSent, as: t.stopAs });
    const target = t.mine?.target ?? (t.noTarget ? null : t.ticket.target);
    aim("target", target == null ? null : hlPrice(target, szDecimals), { at: t.targetSent, as: t.targetAs });
    return steps;
  }
  /** What the coach, and then the owner, takes off now. */
  function parted(): LiveStep[] {
    const out: LiveStep[] = [];
    let left = qty;
    // The coach's share is of his whole trade: of ours, less what the owner has already taken off himself.
    const kept = (t.cuts ?? []).filter((k) => t.took.includes(k.at)).reduce((x, k) => x * (1 - Math.min(100, Math.max(0, k.pct)) / 100), 1);
    const his = events.filter((e) => e.kind === "tp");
    const whole = Math.max(t.qty ?? 0, qty) * kept;
    // At the first of his two targets, some comes off before he has said it, and the stop goes to where the trade got
    // in. Not once he has taken some off, nor where the owner set the target or took it away.
    const part = t.ticket.part;
    const early = t.took.includes(AT_FIRST);
    if (part != null && !early && (t.firstNo ?? 0) < FIRST_TRIES && !his.length && t.mine?.target == null && !t.noTarget && mark > 0 && (long ? mark >= part : mark <= part)) {
      const even = num(pos!.entryPrice) || t.fill;
      const cut = Math.min(left, (whole * FIRST_SHARE) / 100);
      out.push({ do: "reduce", at: AT_FIRST, positionId, qty: cut, ...(even ? { even } : {}) });
      left -= cut;
    }
    // What came off early counts toward what he then says he took.
    let ahead = early ? FIRST_SHARE : 0;
    for (const e of his) {
      // "Some off", without a share: half of what is left, or what came off early.
      const some = e.pct == null && (part != null || inSteps(t.source, t.at));
      const said = e.pct ?? 0;
      const pct = some ? (ahead > 0 ? 0 : FIRST_SHARE) : said - Math.min(ahead, said);
      ahead = some ? 0 : ahead - (said - pct);
      if (!(pct > 0) || t.took.includes(e.at)) continue;
      const cut = Math.min(left, ((some ? left : whole) * pct) / 100);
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
}

const base = (accountId: string, coin: string, side: "long" | "short") => ({ accountId, exchange: "hyperliquid", productType: "perp", positionSide: side, asset: coin, base: coin, quote: "USDC", side: side === "long" ? "sell" : "buy", reduceOnly: true }) as const;
/** An order that takes some or all of a position off now. */
export const outOrder = (accountId: string, coin: string, side: "long" | "short", positionId: string, qty: number, all: boolean, intentId: string): LiveOrder => ({ ...base(accountId, coin, side), intentId, positionId, type: "market", timeInForce: "IOC", quantity: hlWire(qty), closePosition: all });
/** A target for a position that is on. */
export const targetOrder = (accountId: string, coin: string, side: "long" | "short", positionId: string, qty: number, price: number, intentId: string): LiveOrder => ({ ...base(accountId, coin, side), intentId, positionId, type: "take_profit_limit", timeInForce: "GTC", quantity: hlWire(qty), price: hlWire(price), triggerPrice: hlWire(price) });
/** A stop for a position that is on. */
export const stopOrder = (accountId: string, coin: string, side: "long" | "short", positionId: string, qty: number, price: number, intentId: string): LiveOrder => ({ ...base(accountId, coin, side), intentId, positionId, type: "stop_market", timeInForce: "GTC", quantity: hlWire(qty), triggerPrice: hlWire(price) });
