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
import { LATE_MS, exitRole, placedPrice, targetLateBy, type HlLeg, type HlOrder } from "./hyperliquid";
import type { StopMove } from "./stops";

export interface StoryStep {
  /** Epoch ms. */
  at: number;
  /** entry: a rung of the entry ladder; stop, target: the orders that would take the position off. */
  kind: "entry" | "stop" | "target";
  /** placed: the first stop, or a target; moved: a later stop at a new price; filled: it took size off; cancelled: pulled by hand. */
  what: "placed" | "moved" | "filled" | "cancelled";
  px: number;
  /** Base units: what the order was for, or what of it filled. Null when the venue did not say. */
  size: number | null;
  /** The first stop, or a target, placed this long after the entry (ms): set when it came with the trade already on (LATE_MS). */
  late?: number;
  /** A move made by modifying the order: the venue says by when, not when. */
  by?: true;
}

/** A first stop placed later than this after the entry is marked: its 1R was set with the trade already on. */
export const LATE_STOP_MS = LATE_MS;

export type ClosedHow = "stop" | "target" | "limit" | "market" | "liquidation" | "unknown";

export interface OrderStory {
  /** Oldest first. */
  steps: StoryStep[];
  /** The order behind the last fill out; null while the trade is open. */
  closedBy: { how: ClosedHow; px: number; at: number } | null;
  /** Fills out before the last one, counted by order: the partial take-profits. */
  partials: number;
  /** The entry ladder, when the trade was entered with two or more orders: rungs placed, rungs that filled, size planned and got. */
  ladder?: { rungs: number; filled: number; planned: number; got: number };
}

interface StoryTrade {
  coin: string;
  direction: "long" | "short";
  entryPrice: number;
  entryTime: number;
  exitTime: number | null;
  closes: HlLeg[];
  /** The fills in: what says which entry orders filled. Without them there is no ladder to read. */
  opens?: HlLeg[];
}

/** An unfilled rung placed this long before the first filled one still belongs to the same ladder. */
const LADDER_LEAD_MS = 5 * 60_000;

/**
 * The orders the position was entered with: every opening-side order that
 * filled into it, and the rungs placed with them that did not. A rung that
 * never filled belongs to this trade if it was placed no earlier than a few
 * minutes before the first rung that did, before the trade ended, and was
 * still resting when the ladder began. Only a ladder (two orders or more) is
 * told: a single entry is the entry, already on the chart.
 */
function entryLadder(t: StoryTrade, orders: HlOrder[]): { steps: StoryStep[]; ladder: OrderStory["ladder"] } | null {
  const opens = t.opens ?? [];
  if (!opens.length) return null;
  const long = t.direction === "long";
  const openSide = long ? "B" : "A";
  const end = t.exitTime ?? Number.POSITIVE_INFINITY;
  const got = new Map<number, { size: number; at: number }>();
  for (const f of opens) {
    if (f.oid == null) continue;
    const had = got.get(f.oid);
    got.set(f.oid, { size: (had?.size ?? 0) + f.sz, at: had?.at ?? f.time });
  }
  const filled = orders.filter((o) => o.coin === t.coin && got.has(o.oid));
  const anchor = Math.min(t.entryTime, ...filled.map((o) => o.timestamp));
  const unfilled = orders.filter(
    (o) =>
      o.coin === t.coin &&
      !got.has(o.oid) &&
      o.side === openSide &&
      !o.reduceOnly &&
      !o.isPositionTpsl &&
      // Filled, but not into this trade: it opened another one.
      o.status !== "filled" &&
      o.status !== "triggered" &&
      o.timestamp >= anchor - LADDER_LEAD_MS &&
      o.timestamp <= end &&
      (o.status === "open" || (o.statusTimestamp ?? Number.POSITIVE_INFINITY) >= anchor),
  );
  const rungs = [...filled, ...unfilled];
  if (rungs.length < 2) return null;

  const steps: StoryStep[] = [];
  let planned = 0;
  for (const o of rungs) {
    const px = placedPrice(o);
    const fill = got.get(o.oid);
    const size = o.origSz ?? fill?.size ?? null;
    planned += size ?? 0;
    // A market order, or one that filled within a second, did not rest: no "placed" line, only what it got.
    const market = o.orderType.toLowerCase().includes("market") && !o.isTrigger;
    const rested = !market && (!fill || fill.at - o.timestamp >= 1000);
    if (px != null && rested) steps.push({ at: o.timestamp, kind: "entry", what: "placed", px, size });
    if (fill) {
      // What it actually got, at the price it got it: a market order's listed price is only its slippage bound.
      const avg = opens.filter((f) => f.oid === o.oid).reduce((a, f) => a + f.px * f.sz, 0) / fill.size;
      steps.push({ at: fill.at, kind: "entry", what: "filled", px: +avg.toPrecision(10), size: fill.size });
    } else if (px != null && /cancel|reject/i.test(o.status)) {
      steps.push({ at: Math.min(o.statusTimestamp ?? end, end), kind: "entry", what: "cancelled", px, size });
    }
  }
  const gotSize = opens.reduce((a, f) => a + f.sz, 0);
  // Summed fills drift in the last float digits (399.99999…): kept to twelve significant figures.
  const tidy = (x: number) => +x.toPrecision(12);
  return { steps, ladder: { rungs: rungs.length, filled: filled.length, planned: tidy(Math.max(planned, gotSize)), got: tidy(gotSize) } };
}

const AUTO_CANCEL = new Set(["reduceOnlyCanceled", "reduceOnlyRejected", "marginCanceled", "siblingFilledCanceled", "openInterestCapCanceled", "selfTradeCanceled", "liquidatedCanceled"]);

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
    const kind = exitRole(o, t);
    if (!kind) continue;
    const px = placedPrice(o)!;
    const placedAt = Math.max(o.timestamp, Math.min(t.entryTime, o.statusTimestamp ?? t.entryTime));
    if (kind === "stop") {
      if (lastStop == null) {
        const step: StoryStep = { at: placedAt, kind, what: "placed", px, size: o.origSz ?? null };
        if (o.timestamp - t.entryTime > LATE_STOP_MS) step.late = o.timestamp - t.entryTime;
        steps.push(step);
      } else if (Math.abs(px - lastStop) > 1e-12) steps.push({ at: o.timestamp, kind, what: "moved", px, size: o.origSz ?? null });
      lastStop = px;
    } else {
      const step: StoryStep = { at: placedAt, kind, what: "placed", px, size: o.origSz ?? null };
      const late = targetLateBy(o, t);
      if (late != null) step.late = late;
      steps.push(step);
    }
    // Modified in place: the same order at a new price.
    for (const m of o.moves ?? []) {
      steps.push({ at: m.by, kind, what: "moved", px: m.px, size: o.origSz ?? null, by: true });
      if (kind === "stop") lastStop = m.px;
    }
    const finalPx = o.moves?.length ? o.moves[o.moves.length - 1].px : px;
    const filled = filledBy.get(o.oid);
    if (filled) steps.push({ at: filled.at, kind, what: "filled", px: finalPx, size: filled.size });
    else if (kind === "target" && /cancel/i.test(o.status) && !AUTO_CANCEL.has(o.status) && (o.statusTimestamp ?? end) < end) {
      steps.push({ at: o.statusTimestamp!, kind, what: "cancelled", px: finalPx, size: o.origSz ?? null });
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
        const r = exitRole(o, t);
        how = r === "stop" ? "stop" : r === "target" ? "target" : o.orderType.toLowerCase().includes("market") ? "market" : "limit";
      }
    }
    closedBy = { how, px: last.px, at: last.time };
  }
  const ladder = entryLadder(t, orders);
  if (ladder) {
    steps.push(...ladder.steps);
    steps.sort((a, b) => a.at - b.at);
  }
  return { steps, closedBy, partials: Math.max(0, outOids.length - (t.exitTime != null ? 1 : 0)), ...(ladder ? { ladder: ladder.ladder } : {}) };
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
      (s: any) => Number.isFinite(s?.at) && Number.isFinite(s?.px) && ["entry", "stop", "target"].includes(s?.kind) && ["placed", "moved", "filled", "cancelled"].includes(s?.what),
    );
    for (const st of steps as any[]) {
      if (st.late != null && !Number.isFinite(st.late)) delete st.late;
      if (st.by != null && st.by !== true) delete st.by;
    }
    const c = v.closedBy;
    const closedBy = c && Number.isFinite(c.px) && Number.isFinite(c.at) && typeof c.how === "string" ? { how: c.how as ClosedHow, px: c.px, at: c.at } : null;
    const l = v.ladder;
    const ladder = l && [l.rungs, l.filled, l.planned, l.got].every(Number.isFinite) ? { rungs: l.rungs, filled: l.filled, planned: l.planned, got: l.got } : undefined;
    return { steps, closedBy, partials: Number.isFinite(v.partials) ? v.partials : 0, ...(ladder ? { ladder } : {}) };
  } catch {
    return null;
  }
}

/** A story worth keeping: one with something in it. */
export const formatOrderStory = (s: OrderStory): string | null => (s.steps.length || s.closedBy ? JSON.stringify(s) : null);

/** "40m", "3h", "2d": how long after the entry. */
export function laterBy(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 90) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

/** One line of the story, short: "SL 129.07", "SL 129.07 +40m" (placed 40 minutes in), "SL → 131", "TP 140 filled 0.5". */
export function stepText(s: StoryStep): string {
  const tag = s.kind === "stop" ? "SL" : s.kind === "target" ? "TP" : "In";
  if (s.what === "moved") return `${tag} → ${s.px}`;
  if (s.what === "placed" && s.late) return `${tag} ${s.px} +${laterBy(s.late)}`;
  if (s.what === "filled") return `${tag} ${s.px} filled${s.size != null ? ` ${+s.size.toFixed(6)}` : ""}`;
  if (s.what === "cancelled") return `${tag} ${s.px} pulled`;
  return `${tag} ${s.px}`;
}
