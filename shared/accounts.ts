/**
 * Every account that trades the coaches' calls, side by side: which calls are on or waiting where, and what each
 * loses at its stop. Read from the accounts' own records; nothing here decides or sends anything.
 */
import { callLinks, type LinkState, type LiveRecord } from "./call-audit";
import { PROPR_FEE } from "./propr";
import type { HlCoachDoc, HlTrade } from "./coach-hl";
import { hlOwnNow } from "./hl-own";
import { isHand } from "./propr-desk";
import { ownitBeside } from "./ownit-own";
import { FOLLOW, isEntered, pendingRisk, running, type FollowTrade, type OwnitLive } from "./ownit-follow";
import { sameTrade, type Meant } from "./same-trade";
import { livePart, ownEntry, ownQty, type LivePosition, type LiveTrade, type ProprLive } from "./propr-live";

/** In the order they are shown. One is shown once it has a record of its own. */
export const ACCOUNTS = { propr: "Propr", hl: "Hyperliquid", ownit: "Ownit" } as const;
export type AccountId = keyof typeof ACCOUNTS;

/** What a trade that is on holds now. Null just after its fill, before the account has said how much. */
function held(t: LiveTrade, pos: LivePosition | undefined): number | null {
  // Its part of a position it shares is told by its own orders alone.
  if (t.shared) return ownQty(t);
  // Not in the account's list: by its own orders, as the most it ever held may have been sold in part since.
  return pos?.qty ?? ownQty(t) ?? t.qty ?? null;
}
/** Every order of a ticket: how much, and at what price. */
const parts = (k: LiveTrade["ticket"]) => [{ entry: k.entry, size: k.size }, ...(k.rungs ?? [])];
const wholeSize = (k: LiveTrade["ticket"]) => parts(k).reduce((x, p) => x + p.size, 0);
/** One way's cost, as a share. A market beside crypto has a fee of its own: the one its ticket was sized with. */
export function feeOf(k: LiveTrade["ticket"]): number {
  if (!k.coin.includes(":")) return PROPR_FEE;
  const gross = parts(k).reduce((x, p) => x + p.size * Math.abs(p.entry - k.stop), 0);
  const paid = parts(k).reduce((x, p) => x + p.size * p.entry, 0);
  return paid > 0 ? Math.max(0, k.risk - gross) / (2 * paid) : PROPR_FEE;
}
/** What it got in at, on average. */
function inAt(t: LiveTrade, pos: LivePosition | undefined): number {
  const own = ownQty(t) != null ? ownEntry(t) : t.fill ?? t.ticket.entry;
  // The account's own average, where it is all this trade's: the owner may have added to it by hand.
  const now = !t.shared && pos?.qty && pos.mark > 0 ? pos.mark - ((t.ticket.side === "short" ? -1 : 1) * pos.pnl) / pos.qty : own;
  // The profit is told in whole cents: a price that close to one that is known is that one, so a stop at entry reads as such.
  const near = 0.005 / (pos?.qty || Infinity) + now * 1e-9;
  return [t.fill, own].find((p) => p != null && Math.abs(p - now) <= near) ?? now;
}
/**
 * What it loses at the stop in force, the costs of both ways included as they are in the size it was sent at: filled
 * and left alone it is still the 1R it was as an order. Below nothing: that much is kept at the stop.
 */
function atStop(t: LiveTrade, pos: LivePosition | undefined): number {
  const qty = held(t, pos);
  if (qty == null) return Math.max(0, t.ticket.risk - (t.rest ?? 0));
  const dir = t.ticket.side === "short" ? -1 : 1;
  const entry = inAt(t, pos);
  return (dir * (entry - t.stop) + entry * 2 * feeOf(t.ticket)) * qty;
}
const partHeld = (t: LiveTrade, positions: LivePosition[]): LivePosition | undefined =>
  livePart(t, positions.find((p) => p.id === t.positionId) ?? positions.find((p) => p.coin === t.ticket.coin && p.side === t.ticket.side)) ?? undefined;

/** A trade as its own account names it: a Propr or coach trade by its id, one of the journal as "journal:12". */
export interface Ref {
  id: string;
  /** Placed by the owner himself, and put with this trade by its prices ("guess") or by his own word. */
  hand?: "guess" | "said";
  /** Opened by the owner: by hand, or a coach's call he sent off himself. */
  mine?: true;
}
/** One call on one account. */
export interface AccountCell {
  state: LinkState;
  /** Dollars lost at the stop by what is on, costs included; below nothing when the stop keeps some of it. Null: it has no stop. */
  open?: number | null;
  /** Dollars the orders still resting would lose at the stop. */
  rest?: number;
  /** Dollars the trade was sent to risk, all of it filled: its 1R here. */
  unit?: number;
  pnl?: number;
  /** For an account that tells no profit: what is on, and from where. */
  at?: { entry: number; qty: number };
  /** The account's own trades in it, by the names they have there. */
  refs?: Ref[];
  /** What it waits for, why it is not there, or how it ended. */
  why?: string;
}
/** A call that is on, has an order out, or waits, on one account at least. */
export interface AccountRow {
  id: string;
  source: string;
  instrument: string;
  side: string;
  /** The market its prices are of, once an order has gone out. */
  coin?: string;
  entry: number;
  stop?: number | null;
  target?: number | null;
  /** What the coach's prices are above these. */
  gap?: number;
  /** When it was filled, or sent (ms). */
  from?: number;
  /** 1R of price: what it was sent to risk, over the size that is on, or that its orders are for. */
  riskUnit?: number;
  /** As it was meant, by which one the owner places himself elsewhere is known. */
  meant?: Meant;
  /** What it waits for, with no order out yet. */
  cond?: string;
  cells: Partial<Record<AccountId, AccountCell>>;
}
export interface AccountView {
  id: AccountId;
  on: boolean;
  /** Edgeline sends nothing there: what is on it the owner placed himself. */
  own?: true;
  halted?: string;
  /** When the account was last read (ms). */
  at: number | null;
  /** Positions on it, or parts of one, that no trade here follows: their risk is in no figure. */
  extra?: number;
  rows: Omit<AccountRow, "cells">[];
  cells: Record<string, AccountCell>;
}

/** Passes a surplus on a shared position has to last. */
const LASTS = 9;
/** The record of an account that Edgeline sends to itself, as one of the board's. */
export function liveView(id: AccountId, doc: LiveRecord & Pick<ProprLive, "positions" | "extra">, enabled: boolean, at: number | null, now: number): AccountView {
  const running = doc.trades.filter((t) => t.state !== "done");
  const positions = doc.positions ?? [];
  const works = enabled && doc.on;
  const cells: AccountView["cells"] = { ...callLinks(null, doc, { pilot: false, propr: enabled }, now).propr };
  const rows: AccountView["rows"] = [];
  const mine = new Set<string>();
  for (const t of running) {
    const k = t.ticket;
    const open = t.state === "open";
    const pos = open ? partHeld(t, positions) : undefined;
    if (pos) mine.add(pos.id);
    rows.push({ id: t.id, source: t.source, instrument: t.instrument, side: k.side, coin: k.coin, entry: open ? inAt(t, pos) : k.entry, stop: t.stop, target: t.mine?.target ?? (t.noTarget ? null : k.target), ...(t.gap ? { gap: t.gap } : {}), from: t.filledAt ?? t.at, riskUnit: k.risk / ((open && held(t, pos)) || wholeSize(k)), meant: { symbol: t.instrument, coin: k.coin, side: k.side, entry: t.fill ?? k.entry, stop: k.stop, target: k.target, at: t.at, to: t.filledAt ?? now, ...(t.mine || t.noTarget ? { moved: { stop: t.mine?.stop ?? t.stop, target: t.mine?.target ?? (t.noTarget ? null : k.target) } } : {}) } });
    cells[t.id] = {
      ...cells[t.id],
      refs: [{ id: t.id, ...(isHand(t.id) || t.forced ? { mine: true as const } : {}) }],
      unit: k.risk,
      // The stop in the record is not on the account's book: what it can lose is not known.
      ...(open ? { open: t.noStopTold ? null : atStop(t, pos), ...(t.noStopTold ? { why: "no stop" } : {}) } : {}),
      ...(open ? (t.rest ? { rest: t.rest } : {}) : { rest: k.risk }),
      ...(pos ? { pnl: pos.pnl } : {}),
    };
  }
  // Switched off, nothing is waited for: the list is as it was when it stopped.
  for (const w of works ? doc.waiting ?? [] : []) if (!rows.some((r) => r.id === w.id)) rows.push({ id: w.id, source: w.source, instrument: w.instrument, side: w.side, entry: w.entry, ...(w.cond ? { cond: w.cond } : {}) });
  // More on a shared position than its trades hold is said once it has lasted, as the sender does.
  const extra = positions.filter((p) => !mine.has(p.id) || (doc.extra?.[p.id] ?? 0) >= LASTS).length;
  return { id, on: works, ...(doc.halted ? { halted: doc.halted } : {}), at, ...(extra ? { extra } : {}), rows, cells };
}

/** Whether a stop holds all of a trade that is on there. One comes with each order and works once that has filled whole; for the rest, and after, the sender puts one of its own. */
function hlStopped(t: HlTrade, qty: number): boolean {
  const no = t.hl.no?.stop ?? 0;
  // Refused three times it is given up for: it is being closed.
  if (no >= 3) return false;
  // One of ours that was taken, for all that is on: what was asked since may be to move it. Or his own, from the exchange's app.
  if (!(no > 0) && ((t.stopQty != null && t.stopQty >= qty * (1 - 1e-9)) || (t.mine?.stop != null && t.hl.seen?.length))) return true;
  const whole = (t.hl.end?.filled ? t.ticket.size : 0) + (t.rungs ?? []).reduce((x, r, i) => x + (t.hl.parts?.[r.id]?.filled ? t.ticket.rungs?.[i]?.size ?? 0 : 0), 0);
  return whole > 0 && whole >= qty * (1 - 1e-9);
}
/** The coaches' sub-account on Hyperliquid. */
export function hlView(doc: HlCoachDoc, enabled: boolean, now: number): AccountView {
  const trades = doc.trades.map((t) => ({
    ...t,
    // One the owner put on the book in Hyperliquid's own app is kept as his, beside the last that was sent.
    stop: t.mine?.stop ?? t.stop,
    ...(t.state === "open" && !hlStopped(t, partHeld(t, doc.positions ?? [])?.qty ?? 0) ? { noStopTold: true as const } : {}),
  }));
  // Off and with nothing on, the account is no longer read: what was there then says nothing of now.
  // The owner's own are listed as his.
  const own = hlOwnNow(doc, enabled);
  const read = (enabled && doc.on) || trades.some((t) => t.state !== "done");
  return liveView("hl", { ...doc, trades, positions: read ? doc.positions?.filter((p) => !own.some((o) => o.coin === p.coin && o.side === p.side)) : [] }, enabled, doc.readAt ?? null, now);
}

/** Propr's trades as they are followed on Ownit, each by Propr's name for it. Ownit's costs are not known: they are in no figure. */
export function ownitView(doc: OwnitLive, now: number, propr?: Pick<ProprLive, "trades"> | null): AccountView {
  const rows: AccountView["rows"] = [];
  const cells: AccountView["cells"] = {};
  if (doc.on) for (const s of doc.skipped ?? []) cells[s.id] = { state: "skipped", why: s.why };
  // The newest first, so an older one of the same call does not hide it.
  for (const t of doc.trades) if (t.state === "done" && !cells[t.id]) cells[t.id] = { state: t.held ? "closed" : "unfilled", ...(t.why ? { why: t.why } : {}) };
  for (const t of running(doc)) {
    if (t.state === "new") continue;
    const side = t.long ? "long" : "short";
    const open = t.state === "open";
    const entry = open ? t.fill ?? t.entry : t.entry;
    const each = Math.abs(t.entry - t.stop);
    const rest = open && t.pendingQty==null
      ? isEntered(t) ? 0 : Math.max(0, t.size-(t.held ?? t.size))*each
      : pendingRisk(t);
    // What the coach calls the market, and how far his prices are from it.
    const p = propr?.trades.find((x) => x.id === t.id);
    const instrument = p?.instrument ?? t.coin.replace(/^.*:/, "");
    rows.push({ id: t.id, source: t.source, instrument, ...(p?.gap ? { gap: p.gap } : {}), side, coin: t.coin, entry, stop: open && t.bare ? null : t.observedStop ?? t.stop, target: t.target, from: t.openedAt ?? t.at, riskUnit: t.risk / t.size, meant: { symbol: instrument, coin: t.coin, side, entry: t.entry, stop: t.stop, target: t.target, at: t.at, to: t.openedAt ?? now } });
    cells[t.id] = { ...followed(t, entry), ...(rest ? { rest } : {}), refs: [{ id: t.id, ...(isHand(t.id) || p?.forced ? { mine: true as const } : {}) }], unit: t.risk };
  }
  return { id: "ownit", on: doc.on, ...(doc.halted ? { halted: doc.halted } : {}), at: Math.max(doc.readAt ?? 0, doc.own?.at ?? 0) || null, ...(ownitBeside(doc, now) ? { extra: ownitBeside(doc, now) } : {}), rows, cells };
}
function followed(t: FollowTrade, entry: number): AccountCell {
  if (t.state !== "open") return { state: "order", ...(t.why ? { why: t.why } : t.state === "sent" ? { why: "Waiting for Ownit confirmation" } : {}) };
  const dir = t.long ? 1 : -1;
  const qty = t.left ?? t.size;
  const bare = (t.bare ?? 0) > 0;
  return { state: "open", open: bare ? null : dir * (entry - (t.observedStop ?? t.stop)) * qty, at: { entry, qty: dir * qty }, ...(bare ? { why: (t.naked ?? 0) >= FOLLOW.gone ? "no stop" : "Stop unconfirmed" } : t.why ? { why: t.why } : {}) };
}

/** Dollars, and the same as a count of whole trades: a trade sized at $500 and one at $100 are 1R each. */
export interface Risk {
  usd: number;
  r: number;
}
export interface AccountSum extends Omit<AccountView, "rows" | "cells"> {
  open: number;
  waiting: number;
  /** Trades that are on or have an order out. */
  live: number;
  /** Trades that are on, and that this account's open risk leaves out as it is not known. */
  unknown: number;
}
export interface BoardRow extends AccountRow {
  state: "open" | "order" | "waiting";
  open: Risk;
  waiting: Risk;
}
export interface Board {
  /** Positions on all accounts that are in no figure. */
  extra: number;
  open: Risk;
  waiting: Risk;
  accounts: AccountSum[];
  rows: BoardRow[];
  /** What the coaches of these rows are called. */
  names?: Record<string, string>;
  /** The owner's own trades that belong, or did, to a call or to another of his: the trade each is with, and the coach whose call that is. Those that are over too, which no row has any more. */
  with?: Record<string, { id: string; source?: string }>;
  /** The owner's own trades that belong to no row, for him to put with one. In no figure. */
  loose: Pick<HandTrade, "ref" | "account" | "symbol" | "side" | "entry">[];
}
const cents = (n: number) => Math.round(n * 100) / 100;
/** What is kept at the stop is no risk, and is not set against another trade's. */
const loses = (c: AccountCell) => Math.max(0, c.open ?? 0);
const LIVE: LinkState[] = ["open", "order"];

/* ------------------------------ what the owner placed himself ----------------------------- */

/** One of the owner's own running trades, from the journal or read off Ownit, on an account that is on the board. */
export interface HandTrade extends Meant {
  ref: string;
  account: AccountId;
  /** Which of his accounts there. */
  book: string;
  open: boolean;
  /** What is on, or its order is for; and all of what it was, before any was taken off. */
  qty: number;
  whole?: number;
  /** The stop now. */
  now: number | null;
  /** One way's cost, as a share. */
  fee: number;
}
/** The owner's own word on a trade he placed: the row it belongs to, or null for none. */
export type Said = Record<string, string | null>;
/** What each of his trades is with in the end, by what was found and what he said. `source`: of a call. */
export function withOf(found: Record<string, string>, said: Said, source: (id: string) => string | undefined): NonNullable<Board["with"]> {
  const all: Said = { ...found, ...said };
  return Object.fromEntries(Object.keys(all).flatMap((ref) => {
    let id = ref;
    for (const seen = new Set<string>(); all[id] != null && !seen.has(id); id = all[id]!) seen.add(id);
    const by = source(id);
    return id === ref ? [] : [[ref, { id, ...(by ? { source: by } : {}) }]];
  }));
}
/** A call as a trade may have been placed for it. */
export interface Call extends Meant {
  id: string;
  source: string;
}

const RANK: LinkState[] = ["open", "order"];
/** Two trades of one row on one account, as one. */
function both(a: AccountCell | undefined, b: AccountCell): AccountCell {
  if (!a || !RANK.includes(a.state)) return b;
  const sum = (x?: number, y?: number) => (x == null ? y : y == null ? x : x + y);
  const open = a.open === null || b.open === null ? null : sum(a.open, b.open);
  return {
    state: a.state === "open" || b.state === "open" ? "open" : "order",
    ...(open === undefined ? {} : { open }),
    ...(a.rest == null && b.rest == null ? {} : { rest: sum(a.rest, b.rest) }),
    unit: sum(a.unit, b.unit),
    // A profit is of all of it or not told.
    ...(a.pnl != null && b.pnl != null ? { pnl: a.pnl + b.pnl } : {}),
    refs: [...(a.refs ?? []), ...(b.refs ?? []).filter((x) => !a.refs?.some((y) => y.id === x.id))],
  };
}

/**
 * Puts what the owner placed himself with the call or the trade it is the same as: his trades on Propr that are named
 * for no call, and those the journal has of his own accounts. One of the journal's that belongs to none is not the
 * coaches': it is given back in `loose` and is in no figure. `before`: what was found by the prices earlier, which
 * holds though the coach has changed his call since, or one of two filled hours after the other; `found` is that with what is new.
 */
export function joinHand(views: AccountView[], hand: HandTrade[], calls: Call[], said: Said, before: Record<string, string> = {}): { views: AccountView[]; loose: HandTrade[]; found: Record<string, string> } {
  const rows = views.flatMap((v) => v.rows.filter((r) => r.meant).map((r) => ({ id: r.id, meant: r.meant!, ...(isHand(r.id) ? { own: v.id } : {}) })));
  const byHand = new Set([...rows.filter((r) => isHand(r.id)).map((r) => r.id), ...hand.map((h) => h.ref)]);
  // The journal's first: they go to a trade that is on the board, which keeps its name.
  const all: { id: string; meant: Meant; own?: string }[] = [...hand.map((h) => ({ id: h.ref, meant: h, own: `${h.account} ${h.book}` })), ...rows];
  const known = new Set([...all.map((x) => x.id), ...calls.map((c) => c.id)]);
  const to = new Map<string, Ref & { row: string }>();
  const home = (id: string): string => {
    const seen = new Set<string>();
    while (to.has(id) && !seen.has(id)) {
      seen.add(id);
      id = to.get(id)!.row;
    }
    return id;
  };
  const put = (id: string, row: string, how: Ref["hand"]) => {
    if (home(row) !== id) to.set(id, { id, row, hand: how });
  };
  for (const x of all) if (byHand.has(x.id) && said[x.id] != null && known.has(said[x.id]!)) put(x.id, said[x.id]!, "said");
  for (const x of all) if (byHand.has(x.id) && !to.has(x.id) && said[x.id] === undefined && known.has(before[x.id])) put(x.id, before[x.id], "guess");
  const free = (id: string) => byHand.has(id) && !to.has(id) && said[id] === undefined;
  const nearest = (list: { id: string; far: number | null }[]) => list.filter((x): x is { id: string; far: number } => x.far != null).sort((a, b) => a.far - b.far)[0]?.id;
  for (const x of all) {
    if (!free(x.id)) continue;
    // What a coach gave comes first, then a trade that is on or out somewhere. One that is to stand alone takes in no other.
    const row = nearest(calls.map((c) => ({ id: c.id, far: sameTrade(c, x.meant) }))) ?? nearest(all.filter((y) => y.id !== x.id && !(x.own && x.own === y.own) && said[y.id] !== null && home(y.id) !== x.id).map((y) => ({ id: y.id, far: sameTrade(y.meant, x.meant) })));
    if (row) put(x.id, home(row), "guess");
  }
  const out = views.map((v) => ({ ...v, rows: [] as AccountView["rows"], cells: { ...v.cells } }));
  const mark = (c: AccountCell, id: string): AccountCell => (to.get(id)?.hand ? { ...c, refs: [{ id, hand: to.get(id)!.hand, mine: true }] } : c);
  const named = (r: Omit<AccountRow, "cells">, id: string) => {
    const call = calls.find((c) => c.id === id);
    return { ...r, id, ...(call ? { source: call.source, instrument: call.symbol } : {}) };
  };
  views.forEach((v, i) => {
    // The coaches' own first: a trade of the owner's is added to one, never the other way round.
    for (const r of [...v.rows].sort((a, b) => Number(to.has(a.id)) - Number(to.has(b.id)))) {
      const id = home(r.id);
      if (id !== r.id) {
        out[i].cells[id] = both(out[i].cells[id], mark(v.cells[r.id], r.id));
        delete out[i].cells[r.id];
      }
      if (!out[i].rows.some((x) => x.id === id)) out[i].rows.push(named(r, id));
      else if (r.coin) out[i].rows = out[i].rows.map((x) => (x.id === id && !x.coin ? named(r, id) : x));
    }
  });
  const loose: HandTrade[] = [];
  const met = new Set(Array.from(to.keys()).map(home));
  for (const h of hand) {
    const id = home(h.ref);
    if (id === h.ref && !met.has(id)) {
      // One that has filled in part is given twice, by one name.
      if (!loose.some((x) => x.ref === h.ref)) loose.push(h);
      continue;
    }
    let view = out.find((v) => v.id === h.account);
    if (!view) out.push((view = { id: h.account, on: true, at: null, own: true, rows: [], cells: {} }));
    const dir = h.side === "short" ? -1 : 1;
    const cost = h.entry * 2 * h.fee;
    // One he put here himself may never have had a stop.
    const each = h.stop == null ? 0 : Math.abs(h.entry - h.stop) + cost;
    const unit = each * Math.max(h.whole ?? 0, h.qty);
    const cell: AccountCell = {
      state: h.open ? "open" : "order", unit, refs: [{ id: h.ref, ...(to.get(h.ref)?.hand ? { hand: to.get(h.ref)!.hand } : {}), mine: true }],
      ...(h.open ? { open: h.now == null ? null : (dir * (h.entry - h.now) + cost) * h.qty, at: { entry: h.entry, qty: dir * h.qty } } : { rest: each * h.qty }),
    };
    view.cells[id] = both(view.cells[id], cell);
    if (!view.rows.some((r) => r.id === id && r.coin)) view.rows = [...view.rows.filter((r) => r.id !== id), named({ id, source: "you", instrument: h.symbol, side: h.side, coin: h.symbol, entry: h.entry, stop: h.now, target: h.target, from: h.at, ...(each ? { riskUnit: each } : {}), meant: h }, id)];
  }
  const order = Object.keys(ACCOUNTS);
  return { views: out.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)), loose, found: Object.fromEntries(Array.from(to.values()).filter((r) => r.hand === "guess").map((r) => [r.id, home(r.row)])) };
}

export function boardOf(views: AccountView[], loose: HandTrade[] = []): Board {
  const byId = new Map<string, BoardRow>();
  for (const v of views)
    for (const r of v.rows) {
      const was = byId.get(r.id);
      const state = v.cells[r.id]?.state === "open" ? "open" : r.coin ? "order" : "waiting";
      const further = was && ["waiting", "order", "open"].indexOf(state) <= ["waiting", "order", "open"].indexOf(was.state);
      // Where accounts stand differently, the row is drawn from the one that is furthest along.
      const source = was && r.source === "you" ? was.source : r.source;
      if (further) was.source = was.source === "you" ? r.source : was.source;
      else byId.set(r.id, { ...r, source, cells: {}, state, open: { usd: 0, r: 0 }, waiting: { usd: 0, r: 0 } });
    }
  const rows = Array.from(byId.values());
  for (const row of rows) {
    for (const v of views) row.cells[v.id] = v.cells[row.id] ?? { state: "none" };
    const live = Object.values(row.cells).filter((c) => LIVE.includes(c.state));
    const unit = live.reduce((x, c) => x + (c.unit ?? 0), 0);
    const risk = (usd: number): Risk => ({ usd: cents(usd), r: unit > 0 ? usd / unit : 0 });
    row.open = risk(live.reduce((x, c) => x + loses(c), 0));
    row.waiting = risk(live.reduce((x, c) => x + (c.rest ?? 0), 0));
  }
  const rank = { open: 0, order: 1, waiting: 2 };
  rows.sort((a, b) => rank[a.state] - rank[b.state] || b.open.usd - a.open.usd || b.waiting.usd - a.waiting.usd || a.instrument.localeCompare(b.instrument));
  const sum = (of: "open" | "waiting"): Risk => ({ usd: cents(rows.reduce((x, r) => x + r[of].usd, 0)), r: rows.reduce((x, r) => x + r[of].r, 0) });
  return {
    extra: views.reduce((n, v) => n + (v.extra ?? 0), 0),
    open: sum("open"),
    waiting: sum("waiting"),
    accounts: views.map(({ rows: _, cells, ...v }) => {
      const here = rows.map((r) => cells[r.id]).filter((c): c is AccountCell => !!c && LIVE.includes(c.state));
      return { ...v, live: here.length, open: cents(here.reduce((x, c) => x + loses(c), 0)), waiting: cents(here.reduce((x, c) => x + (c.rest ?? 0), 0)), unknown: here.filter((c) => c.open === null).length };
    }),
    rows,
    loose: loose.map(({ ref, account, symbol, side, entry }) => ({ ref, account, symbol, side, entry })),
  };
}
