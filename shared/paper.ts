/**
 * The paper account: pretend money a visitor trades from a chart, on real prices.
 *
 * It follows the pilot's fills (shared/pilot.ts), so the two paper records read the same way:
 * - A limit rests at its price and fills when price trades there. It never fills worse than the market: with
 *   price already through it, it fills where the bar opened (or at the live price, when one is given).
 * - A stop is taken at its price, or where the bar opened when price gapped through it. A target is taken at
 *   its price. Where one bar reaches both, the stop is taken: the bar does not say which came first.
 * - The bar a position filled in is never read for its exit, and a bar that opened before an order was placed
 *   is never read for its fill: both hold prices from before the thing existed.
 * - No fees and no slippage.
 *
 * Between closed bars the live price does the same work (`tickPaper`): a market order fills at it, a resting
 * limit fills when it gets there, a stop it is through is taken at the live price.
 *
 * Everything here is pure, and nothing here is saved by a server: the account is kept by whoever calls this.
 */

export const PAPER_START = 10_000;
/** What is open and resting may be worth this many times the account, no more. */
export const PAPER_MAX_LEVERAGE = 20;
/** The markets a paper account trades: a fixed list, since the server reads their prices for anyone who asks. */
export const PAPER_MARKETS = ["BTC", "ETH", "SOL", "HYPE"] as const;
export type PaperMarket = (typeof PAPER_MARKETS)[number];
export const PAPER_TFS = ["1m", "5m", "15m", "1h", "4h", "1d"] as const;
export type PaperTf = (typeof PAPER_TFS)[number];
export const PAPER_TF_MS: Record<PaperTf, number> = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 };
/** Bars in one read of a market. */
export const PAPER_BARS = 500;
/** Finished trades kept. */
const KEEP_DONE = 200;

export type PaperSide = "long" | "short";
/** How big: the dollars lost at the stop, or the dollars' worth bought. */
export type PaperSize = { risk: number } | { notional: number };

export interface PaperBar {
  /** Milliseconds, the bar's open. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}
export interface PaperSeries {
  barMs: number;
  bars: PaperBar[];
}
export interface PaperPosition {
  id: string;
  symbol: string;
  side: PaperSide;
  qty: number;
  entry: number;
  /** The stop R is measured against: the first one it had. */
  stop0: number | null;
  stop: number | null;
  target: number | null;
  openedAt: number;
  /** Prices up to here (milliseconds) have been read. */
  checkedTo: number;
}
export interface PaperOrder {
  id: string;
  symbol: string;
  side: PaperSide;
  /** The limit. */
  price: number;
  size: PaperSize;
  stop: number | null;
  target: number | null;
  placedAt: number;
  checkedTo: number;
}
export interface PaperTrade {
  id: string;
  symbol: string;
  side: PaperSide;
  qty: number;
  entry: number;
  exit: number;
  pnl: number;
  /** Null when it never had a stop. */
  r: number | null;
  how: "stop" | "target" | "market";
  openedAt: number;
  closedAt: number;
}
export interface PaperAccount {
  v: 1;
  start: number;
  /** Money made and lost on what is closed. */
  realised: number;
  seq: number;
  positions: PaperPosition[];
  orders: PaperOrder[];
  /** Newest first. */
  history: PaperTrade[];
}
export interface PaperTicket {
  symbol: string;
  side: PaperSide;
  type: "market" | "limit";
  /** The limit's price. */
  price?: number | null;
  stop?: number | null;
  target?: number | null;
  size: PaperSize;
}
export type PaperResult = { ok: true; account: PaperAccount } | { ok: false; error: string };
export type Marks = Record<string, number | undefined>;

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isPrice = (x: unknown): x is number => isNum(x) && x > 0;
const cents = (x: number) => Math.round(x * 100) / 100;
const dir = (side: PaperSide) => (side === "long" ? 1 : -1);
const no = (error: string): PaperResult => ({ ok: false, error });

export const newPaperAccount = (): PaperAccount => ({ v: 1, start: PAPER_START, realised: 0, seq: 0, positions: [], orders: [], history: [] });

/** An account as it was kept, or a new one when what was kept is not an account. */
export function readPaperAccount(raw: unknown): PaperAccount {
  const a = raw as Partial<PaperAccount> | null;
  if (!a || typeof a !== "object" || a.v !== 1 || !isNum(a.start) || !isNum(a.realised) || !isNum(a.seq)) return newPaperAccount();
  const side = (x: any) => x?.side === "long" || x?.side === "short";
  const opt = (x: unknown) => x == null || isPrice(x);
  const base = (x: any) => x && typeof x.id === "string" && typeof x.symbol === "string" && side(x) && opt(x.stop) && opt(x.target) && isNum(x.checkedTo);
  const positions = (Array.isArray(a.positions) ? a.positions : []).filter((p) => base(p) && isPrice(p.qty) && isPrice(p.entry) && opt(p.stop0) && isNum(p.openedAt));
  const orders = (Array.isArray(a.orders) ? a.orders : []).filter((o: any) => base(o) && isPrice(o.price) && isNum(o.placedAt) && o.size && (isPrice(o.size.risk) || isPrice(o.size.notional)));
  const history = (Array.isArray(a.history) ? a.history : []).filter((t) => t && typeof t.id === "string" && typeof t.symbol === "string" && side(t) && isNum(t.pnl) && isNum(t.entry) && isNum(t.exit) && isNum(t.closedAt)).slice(0, KEEP_DONE);
  return { v: 1, start: a.start, realised: a.realised, seq: a.seq, positions, orders, history };
}

/** What an open position has made at a price. */
export const openPnl = (p: PaperPosition, mark: number): number => dir(p.side) * (mark - p.entry) * p.qty;
/** The dollars a position loses at the stop it began with; null without one. */
export const riskOf = (p: Pick<PaperPosition, "qty" | "entry" | "stop0">): number | null => (p.stop0 == null ? null : p.qty * Math.abs(p.entry - p.stop0) || null);
/** A position's standing in R at a price; null when it never had a stop. */
export function openR(p: PaperPosition, mark: number): number | null {
  const risk = riskOf(p);
  return risk ? openPnl(p, mark) / risk : null;
}
/** The account's worth: what it began with, what is banked, and what is open at the marks (at its entry where no mark is known). */
export function paperEquity(a: PaperAccount, marks: Marks = {}): number {
  let open = 0;
  for (const p of a.positions) {
    const m = marks[p.symbol];
    if (isPrice(m)) open += openPnl(p, m);
  }
  return cents(a.start + a.realised + open);
}
/** The dollars' worth open and resting. */
export const paperExposure = (a: PaperAccount): number => a.positions.reduce((s, p) => s + p.qty * p.entry, 0) + a.orders.reduce((s, o) => s + qtyFor(o.size, o.price, o.stop) * o.price, 0);

function qtyFor(size: PaperSize, entry: number, stop: number | null): number {
  if ("risk" in size) return stop == null ? 0 : size.risk / Math.abs(entry - stop);
  return size.notional / entry;
}

/** Why a stop or a target cannot stand against a price, or null when both can. */
function wrongSide(side: PaperSide, ref: number, stop: number | null, target: number | null): string | null {
  if (stop != null && (side === "long" ? stop >= ref : stop <= ref)) return side === "long" ? "Stop must be below the price" : "Stop must be above the price";
  if (target != null && (side === "long" ? target <= ref : target >= ref)) return side === "long" ? "Target must be above the price" : "Target must be below the price";
  return null;
}

function opened(o: Pick<PaperOrder, "symbol" | "side" | "size" | "stop" | "target">, px: number, at: number, checkedTo: number, id: string): PaperPosition {
  return { id, symbol: o.symbol, side: o.side, qty: qtyFor(o.size, px, o.stop), entry: px, stop0: o.stop, stop: o.stop, target: o.target, openedAt: at, checkedTo };
}

function closed(a: PaperAccount, p: PaperPosition, exit: number, how: PaperTrade["how"], at: number): PaperAccount {
  const pnl = cents(openPnl(p, exit));
  const risk = riskOf(p);
  const t: PaperTrade = { id: p.id, symbol: p.symbol, side: p.side, qty: p.qty, entry: p.entry, exit, pnl, r: risk ? Math.round((pnl / risk) * 100) / 100 : null, how, openedAt: p.openedAt, closedAt: at };
  return { ...a, realised: cents(a.realised + pnl), positions: a.positions.filter((x) => x.id !== p.id), history: [t, ...a.history].slice(0, KEEP_DONE) };
}

/**
 * An order placed. A market order fills now at the mark; a limit rests, unless price is already through it,
 * when it fills now at the mark too. Refused with the reason when the numbers do not make a trade.
 */
export function placeOrder(a: PaperAccount, t: PaperTicket, marks: Marks, now: number): PaperResult {
  if (typeof t.symbol !== "string" || !t.symbol) return no("No market");
  if (t.side !== "long" && t.side !== "short") return no("No side");
  const mark = marks[t.symbol];
  if (!isPrice(mark)) return no("No price yet");
  if (!isNum(now)) return no("No time");
  const stop = t.stop ?? null;
  const target = t.target ?? null;
  if (stop != null && !isPrice(stop)) return no("Stop is not a price");
  if (target != null && !isPrice(target)) return no("Target is not a price");
  let rests = false;
  let ref = mark;
  if (t.type === "limit") {
    if (!isPrice(t.price)) return no("Limit needs a price");
    // Already through: it fills now, where the market is.
    rests = t.side === "long" ? t.price < mark : t.price > mark;
    if (rests) ref = t.price;
  } else if (t.type !== "market") return no("No order type");
  const wrong = wrongSide(t.side, ref, stop, target);
  if (wrong) return no(wrong);

  const size = t.size as Partial<{ risk: number; notional: number }> | null;
  const equity = paperEquity(a, marks);
  let clean: PaperSize;
  if (size && size.risk != null) {
    if (!isPrice(size.risk)) return no("Risk must be more than zero");
    if (stop == null) return no("Risk needs a stop");
    if (size.risk > equity) return no("Risk is more than the account");
    clean = { risk: size.risk };
  } else if (size && size.notional != null) {
    if (!isPrice(size.notional)) return no("Size must be more than zero");
    clean = { notional: size.notional };
  } else return no("No size");
  const qty = qtyFor(clean, ref, stop);
  if (!isPrice(qty)) return no("Size must be more than zero");
  if (paperExposure(a) + qty * ref > PAPER_MAX_LEVERAGE * equity) return no(`Too large: over ${PAPER_MAX_LEVERAGE}× the account`);

  const id = `p${a.seq + 1}`;
  const next = { ...a, seq: a.seq + 1 };
  const order = { symbol: t.symbol, side: t.side, size: clean, stop, target };
  if (rests) return { ok: true, account: { ...next, orders: [...a.orders, { ...order, id, price: ref, placedAt: now, checkedTo: now }] } };
  return { ok: true, account: { ...next, positions: [...a.positions, opened(order, ref, now, now, id)] } };
}

/** A position closed at the market. */
export function closePosition(a: PaperAccount, id: string, marks: Marks, now: number): PaperResult {
  const p = a.positions.find((x) => x.id === id);
  if (!p) return no("No such position");
  const mark = marks[p.symbol];
  if (!isPrice(mark)) return no("No price yet");
  return { ok: true, account: closed(a, p, mark, "market", now) };
}

/** A resting order taken back. */
export function cancelOrder(a: PaperAccount, id: string): PaperResult {
  if (!a.orders.some((o) => o.id === id)) return no("No such order");
  return { ok: true, account: { ...a, orders: a.orders.filter((o) => o.id !== id) } };
}

/**
 * The stop or the target of a position or a resting order moved. A field left out stays; null takes it away.
 * A position's are held against the mark (a stop that price is already through would be taken at once), an
 * order's against its limit.
 */
export function amend(a: PaperAccount, id: string, change: { stop?: number | null; target?: number | null }, marks: Marks): PaperResult {
  for (const k of ["stop", "target"] as const) {
    const v = change[k];
    if (v != null && !isPrice(v)) return no(k === "stop" ? "Stop is not a price" : "Target is not a price");
  }
  const p = a.positions.find((x) => x.id === id);
  if (p) {
    const mark = marks[p.symbol];
    if (!isPrice(mark)) return no("No price yet");
    const stop = change.stop === undefined ? p.stop : change.stop;
    const target = change.target === undefined ? p.target : change.target;
    const wrong = wrongSide(p.side, mark, change.stop === undefined ? null : stop, change.target === undefined ? null : target);
    if (wrong) return no(wrong);
    // R is measured against the first stop it is given, when that stop is a risk at all.
    const stop0 = p.stop0 ?? (stop != null && (p.side === "long" ? stop < p.entry : stop > p.entry) ? stop : null);
    return { ok: true, account: { ...a, positions: a.positions.map((x) => (x.id === id ? { ...x, stop, target, stop0 } : x)) } };
  }
  const o = a.orders.find((x) => x.id === id);
  if (!o) return no("No such position");
  const stop = change.stop === undefined ? o.stop : change.stop;
  const target = change.target === undefined ? o.target : change.target;
  const wrong = wrongSide(o.side, o.price, stop, target);
  if (wrong) return no(wrong);
  if ("risk" in o.size && stop == null) return no("Risk needs a stop");
  return { ok: true, account: { ...a, orders: a.orders.map((x) => (x.id === id ? { ...x, stop, target } : x)) } };
}

/**
 * The account moved on through the closed bars it has not read. Bars still forming at `now` are left for the
 * next call. Returns the account passed in when nothing in it changed.
 */
export function stepPaper(a0: PaperAccount, series: Record<string, PaperSeries | undefined>, now: number): PaperAccount {
  let a = a0;
  for (const symbol of Array.from(new Set([...a0.orders.map((o) => o.symbol), ...a0.positions.map((p) => p.symbol)]))) {
    const s = series[symbol];
    if (!s || !(s.barMs > 0) || !Array.isArray(s.bars)) continue;
    for (const b of s.bars) {
      const end = b.t + s.barMs;
      if (end > now) break;
      if (![b.t, b.o, b.h, b.l, b.c].every(isNum)) continue;

      for (const o of a.orders) {
        if (o.symbol !== symbol || b.t < o.checkedTo) continue;
        const long = o.side === "long";
        if (long ? b.l > o.price : b.h < o.price) {
          a = { ...a, orders: a.orders.map((x) => (x.id === o.id ? { ...x, checkedTo: end } : x)) };
          continue;
        }
        // A limit never fills worse than the market: price already through it fills where the bar opened.
        const px = long ? Math.min(o.price, b.o) : Math.max(o.price, b.o);
        const orders = a.orders.filter((x) => x.id !== o.id);
        // Met with price already beyond its stop: not a trade to take.
        if (o.stop != null && (long ? px <= o.stop : px >= o.stop)) a = { ...a, orders };
        // The bar it filled in is not read for an exit: it does not say what came first.
        else a = { ...a, orders, positions: [...a.positions, opened(o, px, b.t, end, o.id)] };
      }

      for (const p of a.positions) {
        if (p.symbol !== symbol || b.t < p.checkedTo) continue;
        const long = p.side === "long";
        if (p.stop != null && (long ? b.l <= p.stop : b.h >= p.stop)) {
          // Through the stop on a gap: out where it opened, not at a price that never traded.
          a = closed(a, p, long ? Math.min(b.o, p.stop) : Math.max(b.o, p.stop), "stop", end);
        } else if (p.target != null && (long ? b.h >= p.target : b.l <= p.target)) {
          a = closed(a, p, p.target, "target", end);
        } else {
          a = { ...a, positions: a.positions.map((x) => (x.id === p.id ? { ...x, checkedTo: end } : x)) };
        }
      }
    }
  }
  return a;
}

/** The same at the live price: a resting limit price has reached fills, a stop or a target it has reached is taken. */
export function tickPaper(a0: PaperAccount, marks: Marks, now: number): PaperAccount {
  let a = a0;
  for (const o of a0.orders) {
    const mark = marks[o.symbol];
    if (!isPrice(mark) || now < o.checkedTo) continue;
    const long = o.side === "long";
    if (long ? mark > o.price : mark < o.price) continue;
    const px = long ? Math.min(o.price, mark) : Math.max(o.price, mark);
    const orders = a.orders.filter((x) => x.id !== o.id);
    if (o.stop != null && (long ? px <= o.stop : px >= o.stop)) a = { ...a, orders };
    else a = { ...a, orders, positions: [...a.positions, opened(o, px, now, now, o.id)] };
  }
  for (const p of a0.positions) {
    const mark = marks[p.symbol];
    if (!isPrice(mark) || now < p.checkedTo) continue;
    const long = p.side === "long";
    if (p.stop != null && (long ? mark <= p.stop : mark >= p.stop)) a = closed(a, p, mark, "stop", now);
    else if (p.target != null && (long ? mark >= p.target : mark <= p.target)) a = closed(a, p, p.target, "target", now);
  }
  return a;
}

/** The finest bars whose one read still reaches back to `since`: what to step an account through after an absence. */
export function stepTf(since: number, now: number): PaperTf {
  for (const tf of PAPER_TFS) if (now - since < (PAPER_BARS - 2) * PAPER_TF_MS[tf]) return tf;
  return "1d";
}

/** The oldest moment any open thing in a market has been read to; null when the market holds nothing. */
export function unreadSince(a: PaperAccount, symbol: string): number | null {
  const at = [...a.positions, ...a.orders].filter((x) => x.symbol === symbol).map((x) => x.checkedTo);
  return at.length ? Math.min(...at) : null;
}
