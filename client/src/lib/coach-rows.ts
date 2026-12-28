/** The coaches' trades on their Hyperliquid sub-account, as Home and the Terminal list them. */
import { feeOf, hlView } from "@shared/accounts";
import { emptyHlCoach, type HlTrade } from "@shared/coach-hl";
import type { HlOwn } from "@shared/hl-own";
import { opener } from "@shared/opened-by";
import { livePart, type LivePosition } from "@shared/propr-live";
import type { Row } from "./home-trade";
import { HL_FEE } from "./open-risk";

export const COACHES_HL = "Hyperliquid Coaches";
/** What /api/call-sheet/hl-coach says of it. `sub`: the wallet. */
export type HlCoachLive = { enabled: boolean; on: boolean; at: number | null; sub?: string | null; trades: HlTrade[]; positions: LivePosition[]; own?: HlOwn[] };

/** `own`: what the owner opened there too, where no journal lists it. */
export function coachRows(d: HlCoachLive, now = Date.now(), own = false): { open: (Row & { opened?: number })[]; waiting: Row[] } {
  const open: (Row & { opened?: number })[] = [];
  const waiting: Row[] = [];
  const view = hlView({ ...emptyHlCoach(), on: d.on, trades: d.trades, positions: d.positions, readAt: d.at ?? undefined }, d.enabled, now);
  for (const t of d.trades) {
    const v = view.rows.find((r) => r.id === t.id);
    if (t.state === "done" || !v) continue;
    const { side, coin, risk } = t.ticket;
    const its = { refs: [t.id], by: [opener(t.source, !!t.forced)], href: `/calls/hyperliquid/trade:${encodeURIComponent(t.id)}`, side, source: COACHES_HL, target: v.target };
    // Its orders are named by the market they wait on, as Propr's are: one trade on both is then in one market's prices.
    const order = (key: string, price: number, size: number): Row => ({ ...its, key, market: coin, coin, tradeId: JSON.stringify(["hl", t.id]), pending: true, kind: "entry", price, entry: price, size, stop: v.stop });
    // Until it was first looked at, all it was sent with.
    const left = t.hl.left ?? (t.state === "resting" ? [t.ticket, ...(t.ticket.rungs ?? [])].map((o, n) => ({ n, price: o.entry, size: o.size })) : []);
    // What is left of one that is being closed goes too.
    if (t.state === "resting" || !t.how) for (const o of left) waiting.push(order(`hl-${t.id}-${o.n}`, o.price, o.size));
    if (t.state === "resting") continue;
    const pos = livePart(t, d.positions.find((p) => p.coin === coin && p.side === side));
    const qty = pos?.qty ?? null;
    const stopped = !view.cells[t.id]?.why;
    open.push({
      ...its, key: `hl-${t.id}`, market: t.instrument, gap: t.gap, opened: t.filledAt, price: v.entry, entry: v.entry, size: qty, pnl: pos?.pnl, mark: pos?.mark, fee: coin.includes(":") ? feeOf(t.ticket) : HL_FEE,
      stop: stopped ? v.stop : null, r: pos && risk > 0 ? pos.pnl / risk : null, initialRisk: risk,
      liveRisk: stopped && qty != null && v.stop != null ? (side === "short" ? -1 : 1) * (v.entry - v.stop) * qty : null,
    });
  }
  // What the owner opened on that account himself.
  for (const t of own ? d.own ?? [] : []) {
    const p = d.positions.find((x) => x.coin === t.coin && x.side === t.side);
    const dir = t.side === "short" ? -1 : 1;
    const each = t.first == null ? 0 : (t.entry - t.first) * dir;
    const risk = each > 0 ? each * t.whole : undefined;
    open.push({
      key: `hl-own-${t.coin}-${t.side}`, refs: [t.ref], by: [{ me: true }], href: "/calls/hyperliquid", market: t.coin, side: t.side, source: COACHES_HL, opened: t.before ? undefined : t.since,
      price: t.entry, entry: t.entry, size: t.qty, pnl: p?.pnl, mark: p?.mark, stop: t.stop, target: t.target, initialRisk: risk, r: p && risk ? p.pnl / risk : null, fee: HL_FEE, guarded: t.part,
    });
  }
  // One that is not known for his yet, as while an order of theirs waits on the same market: its stop is not known either.
  for (const p of own ? d.positions : []) {
    if (!p.qty || d.own?.some((t) => t.coin === p.coin && t.side === p.side) || d.trades.some((t) => t.state !== "done" && t.state !== "resting" && t.ticket.coin === p.coin && t.ticket.side === p.side)) continue;
    const entry = p.mark - (p.pnl / p.qty) * (p.side === "short" ? -1 : 1);
    open.push({ key: `hl-own-${p.coin}-${p.side}`, href: "/calls/hyperliquid", market: p.coin, side: p.side, source: COACHES_HL, price: entry, entry, size: p.qty, pnl: p.pnl, mark: p.mark, stop: null, target: null, r: null, fee: HL_FEE, guarded: true });
  }
  return { open, waiting };
}

/** The account answers every few seconds while a trade runs, and every five minutes while none does. */
export const coachesStale = (d: HlCoachLive, now = Date.now()): boolean => {
  const runs = d.trades.some((t) => t.state !== "done");
  return (d.on || runs) && now - (d.at ?? 0) > (runs ? 5 : 10) * 60_000;
};

/** Whether a journal trade of the sub-account's wallet is one of theirs, listed already. */
export const coachTrade = (d: HlCoachLive, t: { symbol: string; direction: string }): boolean =>
  d.trades.some((x) => x.state !== "done" && x.ticket.side === t.direction && [x.ticket.coin, x.ticket.coin.split(":").pop()!].some((c) => c.toUpperCase() === t.symbol.toUpperCase()));
