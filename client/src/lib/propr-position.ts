import { isHand, type Desk, type DeskPosition, type DeskCheck } from "@shared/propr-desk";
import { cutWaits, ownEntry, ownQty, type LivePosition, type LiveTrade } from "@shared/propr-live";
import { fmtAmount } from "@shared/metrics";
import { stopRisk } from "./waiting-plans";

/** Signed loss at the exchange stops. A negative loss is protected profit, before costs. */
export function deskRisk(p: DeskPosition, desk: Desk) {
  if (!p.stop || p.stop <= 0 || !(p.qty > 0)) return null;
  const exits = desk.orders.filter((o) => o.position === p.id).map((o) => ({ kind: o.kind, size: o.qty, price: o.price }));
  if (!exits.some((o) => o.kind === "stop")) return null;
  return stopRisk({ side: p.side, price: p.entry, size: p.qty, stop: p.stop, exits });
}

/** The same for a trade's own part, from the record: one that shares its position, or with the account's own list out of reach. */
export function ownRisk(t: LiveTrade, part: LivePosition | undefined) {
  const qty = part?.qty ?? t.qty;
  // Over all it got in at: `fill` is only the first of them.
  const entry = ownQty(t) != null ? ownEntry(t) : t.fill ?? t.ticket.entry;
  return qty && qty > 0 && t.stop > 0 && entry > 0 ? (t.ticket.side === "short" ? -1 : 1) * (entry - t.stop) * qty : null;
}

/** What the owner's own change puts out of force on a followed trade, said before it is sent. */
export function replaces(t: LiveTrade, kind: Adjustment): string {
  const says = [
    kind === "stop" && !isHand(t.id) && t.mine?.stop == null && (t.soft ? "Replaces " + t.soft.tf + " close exit" : "Replaces coach stop"),
    // Only a zone's later parts go. What is left of one order filled in part stays, and may still fill.
    kind !== "target" && !!t.rungs?.length && (t.rest ?? 0) > 0 && "Waiting zone parts cancelled",
  ];
  return says.filter(Boolean).join(" · ");
}

export function riskText(value: number | null) {
  if (value == null) return "—";
  return value < 0 ? "Locked " + fmtAmount(-value) : value === 0 ? "Break-even" : fmtAmount(value);
}

export type ManagedPosition = {
  id: string;
  position: string;
  side: "long" | "short";
  qty: number;
  entry: number;
  stop: number;
  target: number | null;
  mark: number;
  initial: number;
  gap: number;
  replaces: Record<Adjustment, string>;
  until: number;
};

// A pooled position, split protection or a live update in flight needs the full desk.
export function managedPosition(
  p: DeskPosition,
  desk: Desk,
  trades: LiveTrade[],
  liveAt: number | null,
  deskAt: number,
  now = Date.now(),
): ManagedPosition | undefined {
  const matches = trades.filter((t) => t.state === "open" && (t.positionId === p.id || t.id === p.trade));
  const t = matches[0];
  const until = Math.min(liveAt ?? 0, deskAt) + 90_000;
  if (
    !Number.isFinite(until) ||
    !p.id ||
    until <= now ||
    matches.length !== 1 ||
    t.shared ||
    t.quit ||
    t.sends.length ||
    cutWaits(t) ||
    !Number.isFinite(t.gap ?? 0) ||
    t.positionId !== p.id ||
    (p.trade && p.trade !== t.id) ||
    p.coin !== t.ticket.coin ||
    p.side !== t.ticket.side ||
    !p.stop ||
    ![p.qty, p.entry, p.mark, p.stop, t.ticket.risk].every((v) => v > 0 && Number.isFinite(v))
  )
    return;
  const exits = desk.orders.filter((o) => o.position === p.id);
  if (
    exits.length !== (p.target == null ? 1 : 2) ||
    !exits.some((o) => o.kind === "stop" && o.price === p.stop) ||
    (p.target != null && !exits.some((o) => o.kind === "target" && o.price === p.target)) ||
    exits.some(
      (o) => !Number.isFinite(o.qty) || o.coin !== p.coin || o.side !== p.side || (o.trade && o.trade !== t.id) || Math.abs(o.qty - p.qty) > 1e-8 * p.qty,
    )
  )
    return;
  return {
    id: t.id,
    position: p.id,
    side: p.side,
    qty: p.qty,
    entry: p.entry,
    mark: p.mark,
    stop: p.stop,
    target: p.target,
    initial: t.ticket.risk,
    gap: t.gap ?? 0,
    replaces: { stop: replaces(t, "stop"), target: "", cut: replaces(t, "cut") },
    until,
  };
}

export type Adjustment = "stop" | "target" | "cut";
export function previewChange(p: ManagedPosition, kind: Adjustment, value: number) {
  const sign = p.side === "short" ? -1 : 1;
  const cut = kind === "cut";
  if (!Number.isFinite(value) || value <= 0 || (cut && (value < 5 || value > 95))) return null;
  if (!cut && (p[kind] === value || sign * (value - p.mark) * (kind === "stop" ? -1 : 1) <= 0)) return null;
  const qty = cut ? p.qty * (1 - value / 100) : p.qty;
  const risk = sign * (p.entry - (kind === "stop" ? value : p.stop)) * qty;
  const result = kind === "target" ? sign * (value - p.entry) * qty : -risk;
  return { risk, result, r: result / p.initial };
}

/** A single tightening move, using three completed bars, in venue prices. */
export function trailOnce(p: ManagedPosition, bars: readonly { h: number; l: number }[]) {
  if (bars.length < 4) return null;
  const closed = bars.slice(-4, -1);
  const long = p.side === "long";
  const price = Number(((long ? Math.min(...closed.map((b) => b.l)) : Math.max(...closed.map((b) => b.h))) - p.gap).toPrecision(10));
  return (long ? price > p.stop : price < p.stop) && previewChange(p, "stop", price) ? price : null;
}

// A response to an earlier preview must never authorize a different change.
export function matchesReview(check: DeskCheck | undefined, id: string, kind: Adjustment, price: number) {
  const live = check?.live;
  if (!live || live.id !== id) return false;
  if (kind === "cut") return live.do === "cut" && live.pct === price;
  return live.do === "edit" && live[kind] === price && live[kind === "stop" ? "target" : "stop"] === undefined;
}
