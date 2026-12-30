import * as z from "zod";
import { callDocId, HL_TRADFI } from "./call-sheet";
import type { CallItem, CoachTrade } from "./call-sheet-view";
import { aliasOf, resolveHlName } from "./symbol-aliases";
import { parseTerminalRef } from "./terminal";

export const originSchema = z.object({
  kind: z.enum(["trade", "call"]), id: callDocId, coach: callDocId,
  instrument: z.string().regex(/^[A-Za-z0-9._:-]{1,40}$/),
  side: z.enum(["long", "short"]), postId: callDocId.optional(),
}).strict();
export type Origin = z.infer<typeof originSchema>;
export type JournalRow = { id: number; symbol: string; direction: string; status: string; paper: boolean;
  account: string | null; externalId: string | null; terminal: string | null; pausedAt?: string | null };

export type VenueReceipt =
  | { kind: "hl"; account: string; coin: string; orders: { oid: number; tradeId: number | null }[]; total: number }
  | { kind: "ownit"; submitted: number; total: number }
  | { kind: "manual"; tradeId: number };

export type VenueRecord = {
  id: number; at: string; origin: Origin; venue: string; manual: boolean;
  /** `added`: into a position that was open already, by whatever opened it. */
  entries: { id: number; state: string; added?: true }[]; submitted: number; total: number; unresolved: number;
};

/** The call each journal trade was opened for. Null where its receipts name none, or two. */
export function receiptOwners(rows: VenueRecord[]): Record<string, string | null> {
  const owners: Record<string, string | null> = {};
  for (const {origin, entries} of rows) {
    for (const entry of entries) {
      if (entry.added) continue;
      const key = "journal:" + entry.id;
      const id = origin.kind === "trade" ? origin.id : null;
      owners[key] = key in owners && owners[key] !== id ? null : id;
    }
  }
  return owners;
}

export function tradeOrigin(t: CoachTrade): Origin | undefined {
  const side = t.side ?? t.direction;
  if (side !== "long" && side !== "short") return;
  return { kind: "trade", id: t.id, coach: t.source, instrument: t.instrument, side,
    ...(typeof t.postId === "string" && t.postId ? { postId: t.postId } : {}) };
}

/** A daily document can replace one instrument's post. Never attach by coach and symbol alone. */
export function forCall(o: Origin, callId: string, coach: string, item: CallItem) {
  if (o.coach !== coach || o.instrument !== item.instrument) return false;
  const post = typeof item.postId === "string" && item.postId || undefined;
  if (o.kind === "call") return o.id === callId && o.postId === post;
  if (post && o.postId) return o.postId === post;
  return referencesTrade(String(item.plan ?? ""), o.id);
}

export function referencesTrade(line: string, id: string) {
  return Array.from(line.matchAll(/(?:\btrades\/|\bsaved:\s*)([a-zA-Z0-9_~:@+.-]+)/g)).some(m => m[1] === id);
}

export function sameMarket(symbol: string, coin: string) {
  const hl = HL_TRADFI[symbol] ?? HL_TRADFI[aliasOf(symbol)];
  return symbol.toUpperCase() === coin.toUpperCase() || resolveHlName(symbol, [coin]) != null ||
    (typeof hl === "string" && (hl === coin || hl.split(":").pop() === coin.toUpperCase()));
}

/** A candidate still needs a journal selection or an exact order identity. */
export function candidate(o: Origin, t: JournalRow) {
  return !t.paper && t.direction === o.side && (sameMarket(o.instrument, t.symbol) || (journalVenue(t) === "Binance" && sameMarket(o.instrument, t.symbol.replace(/(?:USDT|USDC)$/, "")))) &&
    parseTerminalRef(t.terminal)?.env !== "testnet";
}
export function journalVenue(t: JournalRow) {
  const venue = parseTerminalRef(t.terminal)?.venue;
  if (venue === "hyperliquid" || /^hl(?:-order)?:/.test(t.externalId ?? "")) return "Hyperliquid";
  if (venue === "binance" || /^binance:/.test(t.externalId ?? "")) return "Binance";
  return /^ownit\b/i.test(t.account ?? "") ? "Ownit" : "Journal";
}

export function venueRecord(id: number, at: string, origin: Origin, receipt: VenueReceipt, rows: JournalRow[]): VenueRecord | null {
  const result = (venue: string, trades: JournalRow[], submitted: number, total: number, unresolved = 0, opened?: Set<number>): VenueRecord => ({
    id, at, origin, venue, manual: receipt.kind === "manual", submitted, total, unresolved,
    entries: [...new Map(trades.map(t => [t.id, { id: t.id, state: t.status === "pending" ? t.pausedAt ? "paused" : "waiting" : t.status, ...(opened && !opened.has(t.id) ? { added: true as const } : {}) }])).values()],
  });
  if (receipt.kind === "ownit") return result("Ownit", [], receipt.submitted, receipt.total);
  const own = rows.filter(t => candidate(origin, t));
  if (receipt.kind === "manual") {
    const t = own.find(t => t.id === receipt.tradeId);
    return t ? result(journalVenue(t), [t], 1, 1) : null;
  }
  const trades: JournalRow[] = [];
  const opened = new Set<number>();
  const account = own.filter(t => t.account === receipt.account && journalVenue(t) === "Hyperliquid");
  for (const { oid, tradeId } of receipt.orders) {
    // A moved limit keeps its journal id. A netted fill may instead appear as an add on the surviving trade.
    const exact = account.find(t => t.id === tradeId);
    if (exact?.status === "pending") { trades.push(exact); opened.add(exact.id); continue; }
    const matches = account.filter(t => {
      if (t.status === "pending" && t.externalId === `hl-order:${receipt.account}:${oid}`) return true;
      const ref = parseTerminalRef(t.terminal);
      return ref?.venue === "hyperliquid" && ref.symbol === receipt.coin && ref.account === receipt.account &&
        (ref.entryOrderId === oid || (Array.isArray(ref.addOrderIds) && ref.addOrderIds.includes(oid)));
    });
    const live = matches.filter(t => t.status !== "cancelled");
    if (live.length === 1) {
      const [t] = live;
      trades.push(t);
      if (t.id === tradeId || t.status === "pending" || parseTerminalRef(t.terminal)?.entryOrderId === oid) opened.add(t.id);
    } else if (!live.length && exact?.status === "cancelled") {
      trades.push(exact);
      opened.add(exact.id);
    }
  }
  return result("Hyperliquid", trades, receipt.orders.length, receipt.total, receipt.orders.length - trades.length, opened);
}

export function venueLabel(r: VenueRecord) {
  const states = [...new Set(r.entries.map(e => e.state))];
  if (!r.manual && r.venue === "Ownit") states.push("submitted");
  if (r.unresolved) states.push("sent · unverified");
  return [r.venue, states.join(" + "), r.submitted < r.total ? `${r.submitted}/${r.total}` : ""].filter(Boolean).join(" ");
}

const RANK = ["open", "waiting", "paused", "submitted", "sent · unverified", "closed", "cancelled"];
/** On a row, a word for each venue: how far it got there. What is over is not told beside what is on. */
export function venueWords(rows: VenueRecord[]): string[] {
  const best = new Map<string, number>();
  for (const r of rows) {
    const states = [...r.entries.map((e) => e.state), ...(!r.manual && r.venue === "Ownit" ? ["submitted"] : []), ...(r.unresolved ? ["sent · unverified"] : [])];
    for (const s of states) {
      const at = RANK.indexOf(s) < 0 ? RANK.length : RANK.indexOf(s);
      best.set(r.venue, Math.min(best.get(r.venue) ?? Infinity, at));
    }
  }
  const all = Array.from(best);
  const on = all.filter(([, at]) => at < RANK.indexOf("closed"));
  return (on.length ? on : all).map(([venue, at]) => [venue, RANK[at]].filter(Boolean).join(" "));
}

/** The journal's rows each receipt can be about, by its order and trade ids: looked up, not searched for each. */
export function rowsByReceipt(rows: JournalRow[]): (r: VenueReceipt) => JournalRow[] {
  const byId = new Map(rows.map((t) => [t.id, t]));
  const byOrder = new Map<number, JournalRow[]>();
  const put = (oid: unknown, t: JournalRow) => {
    if (typeof oid === "number") byOrder.set(oid, [...(byOrder.get(oid) ?? []), t]);
  };
  for (const t of rows) {
    const waits = /^hl-order:.*:(\d+)$/.exec(t.externalId ?? "");
    if (waits) put(Number(waits[1]), t);
    const ref = parseTerminalRef(t.terminal);
    if (ref?.venue !== "hyperliquid") continue;
    put(ref.entryOrderId, t);
    if (Array.isArray(ref.addOrderIds)) for (const oid of ref.addOrderIds) put(oid, t);
  }
  return (r) => {
    const ids = r.kind === "manual" ? [r.tradeId] : r.kind === "hl" ? r.orders.flatMap((o) => o.tradeId ?? []) : [];
    const found = r.kind === "hl" ? r.orders.flatMap((o) => byOrder.get(o.oid) ?? []) : [];
    return Array.from(new Set([...ids.flatMap((id) => byId.get(id) ?? []), ...found]));
  };
}
