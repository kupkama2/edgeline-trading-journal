/**
 * Every account that trades the coaches' calls, side by side: which calls are on or waiting where, and what each
 * loses at its stop. Read from the accounts' own records; nothing here decides or sends anything.
 */
import { callLinks, type LinkState, type LiveRecord } from "./call-audit";
import { PROPR_FEE } from "./propr";
import type { HlCoachDoc, HlTrade } from "./coach-hl";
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
function feeOf(k: LiveTrade["ticket"]): number {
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
  /** What it waits for, with no order out yet. */
  cond?: string;
  cells: Partial<Record<AccountId, AccountCell>>;
}
export interface AccountView {
  id: AccountId;
  on: boolean;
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
    rows.push({ id: t.id, source: t.source, instrument: t.instrument, side: k.side, coin: k.coin, entry: open ? inAt(t, pos) : k.entry, stop: t.stop, target: t.mine?.target ?? (t.noTarget ? null : k.target), ...(t.gap ? { gap: t.gap } : {}), from: t.filledAt ?? t.at, riskUnit: k.risk / ((open && held(t, pos)) || wholeSize(k)) });
    cells[t.id] = {
      ...cells[t.id],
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
  if (t.stopSent != null || (t.mine?.stop != null && t.hl.seen?.length)) return true;
  // One of ours was taken before, and what was asked since was to move it.
  if (t.stopQty != null && !((t.hl.no?.stop ?? 0) > 0)) return true;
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
  const read = (enabled && doc.on) || trades.some((t) => t.state !== "done");
  return liveView("hl", { ...doc, trades, positions: read ? doc.positions : [] }, enabled, doc.readAt ?? null, now);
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
}
const cents = (n: number) => Math.round(n * 100) / 100;
/** What is kept at the stop is no risk, and is not set against another trade's. */
const loses = (c: AccountCell) => Math.max(0, c.open ?? 0);
const LIVE: LinkState[] = ["open", "order"];

export function boardOf(views: AccountView[]): Board {
  const byId = new Map<string, BoardRow>();
  for (const v of views)
    for (const r of v.rows) {
      const was = byId.get(r.id);
      const state = v.cells[r.id]?.state === "open" ? "open" : r.coin ? "order" : "waiting";
      const further = was && ["waiting", "order", "open"].indexOf(state) <= ["waiting", "order", "open"].indexOf(was.state);
      // Where accounts stand differently, the row is drawn from the one that is furthest along.
      if (!further) byId.set(r.id, { ...r, cells: {}, state, open: { usd: 0, r: 0 }, waiting: { usd: 0, r: 0 } });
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
  };
}
