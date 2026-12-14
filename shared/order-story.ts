/**
 * How a venue trade was managed, read off the venue's order history.
 *
 * The fills say what happened to the position; the orders say what the
 * trader did around it: the stop they placed and every time they moved it,
 * the take-profits they rested and which of them filled, and the order that
 * finally took them out. All of it is public for a Hyperliquid wallet, so a
 * trade written by the sync can carry its own management record instead of
 * leaving "how did you manage it" as a blank to fill in.
 *
 * Pure. `orders` should already be one record per order (mergeOrderHistory):
 * the venue lists an order once per status it reached.
 *
 * What counts as this trade's order: one on the same coin, on the closing
 * side (reduce-only, a position TP/SL, or one whose fills closed the
 * position), alive at some point while the position was. A stop cancelled
 * before the entry belonged to an earlier trade; one the venue cancelled
 * because the position was gone is housekeeping, not a decision, and is not
 * listed.
 */
import type { HlLeg, HlOrder } from "./hyperliquid";
import type { StopMove } from "./stops";

export interface StoryStep {
  /** Epoch ms. */
  at: number;
  kind: "stop" | "target";
  /** placed: the first stop, or a target; moved: a later stop at a new price; filled: it took size off; cancelled: pulled by hand. */
  what: "placed" | "moved" | "filled" | "cancelled";
  px: number;
  /** Base units: what the order was for, or what of it filled. Null when the venue did not say. */
  size: number | null;
}

export type ClosedHow = "stop" | "target" | "limit" | "market" | "liquidation" | "unknown";

export interface OrderStory {
  /** Oldest first. */
  steps: StoryStep[];
  /** The order behind the last fill out; null while the trade is open. */
  closedBy: { how: ClosedHow; px: number; at: number } | null;
  /** Fills out before the last one, counted by order: the partial take-profits. */
  partials: number;
}

interface StoryTrade {
  coin: string;
  direction: "long" | "short";
  entryPrice: number;
  entryTime: number;
  exitTime: number | null;
  closes: HlLeg[];
}

const type = (o: HlOrder) => o.orderType.toLowerCase();
/** The price an order works at: its trigger, else its limit. */
const priceOf = (o: HlOrder): number | null => (o.isTrigger && o.triggerPx ? o.triggerPx : o.limitPx ?? null);
const AUTO_CANCEL = new Set(["reduceOnlyCanceled", "reduceOnlyRejected", "marginCanceled", "siblingFilledCanceled", "openInterestCapCanceled", "selfTradeCanceled", "liquidatedCanceled"]);

function role(o: HlOrder, t: StoryTrade): "stop" | "target" | null {
  const px = priceOf(o);
  if (px == null) return null;
  const long = t.direction === "long";
  const losing = long ? px < t.entryPrice : px > t.entryPrice;
  if (o.isTrigger) {
    if (type(o).includes("take profit")) return "target";
    if (type(o).includes("stop")) return "stop";
    return losing ? "stop" : "target";
  }
  // A resting reduce-only limit on the profit side is a take-profit; anywhere else it is just how they got out.
  if (type(o).includes("limit") && (o.reduceOnly || o.isPositionTpsl) && !losing) return "target";
  return null;
}

export function orderStory(t: StoryTrade, orders: HlOrder[]): OrderStory {
  const long = t.direction === "long";
  const end = t.exitTime ?? Number.POSITIVE_INFINITY;
  const closes = [...t.closes].sort((a, b) => a.time - b.time || a.tid - b.tid);
  const filledBy = new Map<number, { size: number; at: number }>();
  for (const c of closes) {
    if (c.oid == null) continue;
    const had = filledBy.get(c.oid);
    filledBy.set(c.oid, { size: (had?.size ?? 0) + c.sz, at: had?.at ?? c.time });
  }

  const mine = orders.filter((o) => {
    if (o.coin !== t.coin) return false;
    if (filledBy.has(o.oid)) return true;
    const closingSide = o.reduceOnly || o.isPositionTpsl || (o.isTrigger && (long ? o.side === "A" : o.side === "B"));
    if (!closingSide) return false;
    const until = o.statusTimestamp ?? Number.POSITIVE_INFINITY;
    return o.timestamp <= end && until >= t.entryTime;
  });

  const steps: StoryStep[] = [];
  let lastStop: number | null = null;
  for (const o of mine) {
    const kind = role(o, t);
    if (!kind) continue;
    const px = priceOf(o)!;
    const placedAt = Math.max(o.timestamp, Math.min(t.entryTime, o.statusTimestamp ?? t.entryTime));
    if (kind === "stop") {
      if (lastStop == null) steps.push({ at: placedAt, kind, what: "placed", px, size: o.origSz ?? null });
      else if (Math.abs(px - lastStop) > 1e-12) steps.push({ at: o.timestamp, kind, what: "moved", px, size: o.origSz ?? null });
      lastStop = px;
    } else {
      steps.push({ at: placedAt, kind, what: "placed", px, size: o.origSz ?? null });
    }
    const filled = filledBy.get(o.oid);
    if (filled) steps.push({ at: filled.at, kind, what: "filled", px, size: filled.size });
    else if (kind === "target" && /cancel/i.test(o.status) && !AUTO_CANCEL.has(o.status) && (o.statusTimestamp ?? end) < end) {
      steps.push({ at: o.statusTimestamp!, kind, what: "cancelled", px, size: o.origSz ?? null });
    }
  }
  steps.sort((a, b) => a.at - b.at);

  const outOids = Array.from(new Set(closes.map((c) => c.oid).filter((x): x is number => x != null)));
  const last = closes[closes.length - 1];
  let closedBy: OrderStory["closedBy"] = null;
  if (t.exitTime != null && last) {
    const o = last.oid != null ? orders.find((x) => x.oid === last.oid) : undefined;
    let how: ClosedHow = "unknown";
    if (o) {
      if (o.tif === "LiquidationMarket") how = "liquidation";
      else {
        const r = role(o, t);
        how = r === "stop" ? "stop" : r === "target" ? "target" : type(o).includes("market") ? "market" : "limit";
      }
    }
    closedBy = { how, px: last.px, at: last.time };
  }
  return { steps, closedBy, partials: Math.max(0, outOids.length - (t.exitTime != null ? 1 : 0)) };
}

/* ---------------------------- into the journal ---------------------------- */

/** Every stop after the first, as the journal keeps them (shared/stops.ts). */
export function stopMovesOf(story: OrderStory): StopMove[] {
  return story.steps.filter((s) => s.kind === "stop" && s.what === "moved").map((s) => ({ at: new Date(s.at).toISOString(), price: s.px }));
}

/** The take-profits beyond the first, nearest first: the journal's extra targets. */
export function extraTargetsOf(story: OrderStory, entry: number, initialTarget: number | null): number[] {
  const prices = Array.from(new Set(story.steps.filter((s) => s.kind === "target" && s.what === "placed").map((s) => s.px)));
  return prices.filter((p) => initialTarget == null || Math.abs(p - initialTarget) > 1e-12).sort((a, b) => Math.abs(a - entry) - Math.abs(b - entry));
}

/**
 * The exit reason the orders prove, or null where only the person knows.
 * A stop that took them out at the stop they started with is "stop"; at the
 * entry, "breakeven"; anywhere else, "trailed". A take-profit is "target".
 * A market or limit close by hand is a decision the venue cannot name.
 */
export function exitReasonOf(story: OrderStory, entry: number, initialStop: number | null): "stop" | "breakeven" | "trailed" | "target" | null {
  const c = story.closedBy;
  if (!c) return null;
  if (c.how === "target") return "target";
  if (c.how !== "stop") return null;
  const stopPx = [...story.steps].reverse().find((s) => s.kind === "stop")?.px ?? c.px;
  if (initialStop != null && Math.abs(stopPx - initialStop) <= Math.abs(entry) * 1e-6) return "stop";
  if (Math.abs(stopPx - entry) <= Math.abs(entry) * 0.0005) return "breakeven";
  return initialStop == null ? "stop" : "trailed";
}

/** Stored on the trade as JSON; anything malformed reads as no story. */
export function parseOrderStory(raw: string | null | undefined): OrderStory | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (!v || !Array.isArray(v.steps)) return null;
    const steps: StoryStep[] = v.steps.filter(
      (s: any) => Number.isFinite(s?.at) && Number.isFinite(s?.px) && ["stop", "target"].includes(s?.kind) && ["placed", "moved", "filled", "cancelled"].includes(s?.what),
    );
    const c = v.closedBy;
    const closedBy = c && Number.isFinite(c.px) && Number.isFinite(c.at) && typeof c.how === "string" ? { how: c.how as ClosedHow, px: c.px, at: c.at } : null;
    return { steps, closedBy, partials: Number.isFinite(v.partials) ? v.partials : 0 };
  } catch {
    return null;
  }
}

/** A story worth keeping: one with something in it. */
export const formatOrderStory = (s: OrderStory): string | null => (s.steps.length || s.closedBy ? JSON.stringify(s) : null);

/** One line of the story, short: "SL 129.07", "SL → 131", "TP 140 filled 0.5", "Out 131 · stop". */
export function stepText(s: StoryStep): string {
  const tag = s.kind === "stop" ? "SL" : "TP";
  if (s.what === "moved") return `${tag} → ${s.px}`;
  if (s.what === "filled") return `${tag} ${s.px} filled${s.size != null ? ` ${+s.size.toFixed(6)}` : ""}`;
  if (s.what === "cancelled") return `${tag} ${s.px} pulled`;
  return `${tag} ${s.px}`;
}
