/**
 * A coach's trades on one market as position boxes, the way his position tool draws them:
 * - waiting (a limit not filled): a box past the last candle, side by side with the others waiting;
 * - in (filled, running): a box from the bar it filled in to the last candle;
 * - done: a box from the fill to where it ended, tagged with how (TP, SL, b/e, closed).
 * Their entry, stop and target are drawn by the box, not again as lines.
 */
import { entryRange, initialStop, stopPath } from "./call-sheet-trades";
import type { CoachTrade } from "./call-sheet-view";

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const DONE = ["win", "loss", "be", "closed"] as const;
/** How long a finished trade stays on the chart. */
export const DONE_KEEP_MS = 7 * 86_400_000;

export interface WaitingBox {
  src: string;
  side: "long" | "short";
  entry: number;
  /** The two prices he enters between, when he gave a range. */
  range?: { lo: number; hi: number };
  stop: number;
  target: number | null;
  /** When it was posted, ms. */
  from: number | null;
}
export interface PastBox {
  src: string;
  state: "in" | "done";
  /** Seconds. */
  from: number;
  /** Seconds; null while it runs. */
  to: number | null;
  entry: number;
  range?: { lo: number; hi: number };
  stop: number | null;
  target: number | null;
  stops?: { from: number; price: number }[];
  tags: { at: number; price: number; text: string; color: string }[];
}

const HOW: Record<(typeof DONE)[number], { text: string; color: string }> = {
  win: { text: "TP", color: "#22c55e" },
  loss: { text: "SL", color: "#ef4444" },
  be: { text: "b/e", color: "#b2b5be" },
  closed: { text: "closed", color: "#b2b5be" },
};

const sec = (iso: unknown): number | null => {
  const ms = typeof iso === "string" && iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
};

export function coachTradeBoxes(trades: CoachTrade[], now: number): { waiting: WaitingBox[]; past: PastBox[] } {
  const waiting: WaitingBox[] = [];
  const past: PastBox[] = [];
  for (const t of trades) {
    if ((t.side !== "long" && t.side !== "short") || !isNum(t.entry)) continue;
    const src = String(t.source ?? "");
    const range = entryRange(t);
    if (t.status === "planned") {
      if (!isNum(t.stop)) continue;
      const posted = sec(t.postedAt) ?? sec(t.openedAt);
      waiting.push({ src, side: t.side, entry: t.entry, ...(range ? { range } : {}), stop: t.stop, target: isNum(t.target) ? t.target : null, from: posted != null ? posted * 1000 : null });
      continue;
    }
    const done = (DONE as readonly string[]).includes(t.status);
    if (t.status !== "open" && !done) continue;
    const from = sec(t.openedAt) ?? sec(t.postedAt);
    if (from == null) continue;
    const to = done ? sec(t.closedAt) : null;
    if (done && (to == null || now - to * 1000 > DONE_KEEP_MS)) continue;
    const path = stopPath(t);
    const stops = path.length > 1 ? path.map((s) => ({ from: s.from, price: s.price })) : undefined;
    const tags: PastBox["tags"] = [];
    if (done && to != null) {
      const how = HOW[t.status as (typeof DONE)[number]];
      const exit = isNum(t.exit) ? t.exit : t.status === "win" && isNum(t.target) ? t.target : t.status === "loss" ? initialStop(t) : t.status === "be" ? t.entry : null;
      if (exit != null) tags.push({ at: to, price: exit, text: how.text, color: how.color });
    }
    past.push({ src, state: done ? "done" : "in", from, to, entry: t.entry, ...(range ? { range } : {}), stop: done ? initialStop(t) : isNum(t.stop) ? t.stop : initialStop(t), target: isNum(t.target) ? t.target : null, stops, tags });
  }
  return { waiting, past };
}

/** Whether a coach level is one of these trades' own entry, stop or target (the box draws it). */
export function drawnByBox(level: { price: number; src?: string; about?: { label?: string } | null }, boxes: { src: string; side?: "long" | "short"; entry: number; range?: { lo: number; hi: number } | null; stop: number | null; target: number | null }[]): boolean {
  const label = level.about?.label ?? "";
  if (!/\b(entry|stop|target|limit)\b/i.test(label)) return false;
  // A waiting range's edges are entries on its own side: another trade's price at the same place stays (only waiting boxes say their side).
  const edgeOf = (side?: string) => !!side && new RegExp(`\\b${side} (entry|limit)\\b`, "i").test(label);
  const same = (a: number | null) => a != null && Math.abs(a - level.price) <= Math.abs(a) * 1e-4;
  return boxes.some((b) => (!level.src || b.src === level.src) && (same(b.entry) || (edgeOf(b.side) && !!b.range && (same(b.range.lo) || same(b.range.hi))) || same(b.stop) || same(b.target)));
}
