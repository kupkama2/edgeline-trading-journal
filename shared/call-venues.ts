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
  entries: { id: number; state: string }[]; submitted: number; total: number; unresolved: number;
};

/** Multiple calls can net into one position. Such a receipt blocks price guessing. */
export function receiptOwners(rows: VenueRecord[]): Record<string, string | null> {
  const owners: Record<string, string | null> = {};
  for (const {origin, entries} of rows) {
    for (const entry of entries) {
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
  const result = (venue: string, trades: JournalRow[], submitted: number, total: number, unresolved = 0): VenueRecord => ({
    id, at, origin, venue, manual: receipt.kind === "manual", submitted, total, unresolved,
    entries: [...new Map(trades.map(t => [t.id, { id: t.id, state: t.status === "pending" ? t.pausedAt ? "paused" : "waiting" : t.status }])).values()],
  });
  if (receipt.kind === "ownit") return result("Ownit", [], receipt.submitted, receipt.total);
  const own = rows.filter(t => candidate(origin, t));
  if (receipt.kind === "manual") {
    const t = own.find(t => t.id === receipt.tradeId);
    return t ? result(journalVenue(t), [t], 1, 1) : null;
  }
  const trades: JournalRow[] = [];
  const account = own.filter(t => t.account === receipt.account && journalVenue(t) === "Hyperliquid");
  for (const { oid, tradeId } of receipt.orders) {
    // A moved limit keeps its journal id. A netted fill may instead appear as an add on the surviving trade.
    const exact = account.find(t => t.id === tradeId);
    if (exact?.status === "pending") { trades.push(exact); continue; }
    const matches = account.filter(t => {
      if (t.status === "pending" && t.externalId === `hl-order:${receipt.account}:${oid}`) return true;
      const ref = parseTerminalRef(t.terminal);
      return ref?.venue === "hyperliquid" && ref.symbol === receipt.coin && ref.account === receipt.account &&
        (ref.entryOrderId === oid || (Array.isArray(ref.addOrderIds) && ref.addOrderIds.includes(oid)));
    });
    const live = matches.filter(t => t.status !== "cancelled");
    if (live.length === 1) trades.push(live[0]);
    else if (!live.length && exact?.status === "cancelled") trades.push(exact);
  }
  return result("Hyperliquid", trades, receipt.orders.length, receipt.total, receipt.orders.length - trades.length);
}

export function venueLabel(r: VenueRecord) {
  const states = [...new Set(r.entries.map(e => e.state))];
  if (!r.manual && r.venue === "Ownit") states.push("submitted");
  if (r.unresolved) states.push("sent · unverified");
  return [r.venue, states.join(" + "), r.submitted < r.total ? `${r.submitted}/${r.total}` : ""].filter(Boolean).join(" ");
}
