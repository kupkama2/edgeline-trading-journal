/**
 * The reader's own trades on the Terminal chart: the journal's trades of the market on screen.
 *
 * A running trade and a waiting order are lines (entry, stop where it is now, target); a finished one is two
 * marks, where it went in and where it came out with its R. Nothing here reads a venue: what Hyperliquid or
 * Ownit hold is on the chart as far as the journal has it.
 */
import { currentStop } from "./stops";
import type { ContextLevel } from "./terminal-levels";

/** The fields of a journal trade this reads. */
export interface OwnTrade {
  id: number;
  symbol: string;
  direction: string;
  status: string;
  entryPrice: number;
  entryTime: string;
  initialStop?: number | null;
  stopMoves?: string | null;
  initialTarget?: number | null;
  exitPrice?: number | null;
  exitTime?: string | null;
}

export interface OwnMark {
  at: number;
  price: number;
  long: boolean;
  text: string;
  color: string;
}

/** `src` of a line that is one of the reader's own trades, and the trade it belongs to. */
export const OWN_SRC = "mine:";
export const ownTradeId = (src: string): number | null => (src.startsWith(OWN_SRC) && Number.isFinite(Number(src.slice(OWN_SRC.length))) ? Number(src.slice(OWN_SRC.length)) : null);

const ENTRY = "#C5C8D0";
const UP = "#22c55e";
const DOWN = "#ef4444";
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const signed = (r: number) => `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(1)}R`;

/** R at `price`: the move in the trade's favour over the first stop's distance. Null without a first stop. */
export function ownR(t: OwnTrade, price: number): number | null {
  if (!num(t.initialStop) || t.initialStop === t.entryPrice) return null;
  const long = t.direction === "long";
  return ((price - t.entryPrice) * (long ? 1 : -1)) / Math.abs(t.entryPrice - t.initialStop);
}

/**
 * `instruments`: the journal symbols that are the market on screen (see levelInstruments). `last`: its last price,
 * for a running trade's R. Finished trades are marked only from `since` (ms) on: older ones are off the chart's bars.
 */
export function ownOnChart(trades: OwnTrade[], instruments: string[], last: number | null, since = 0): { levels: ContextLevel[]; marks: OwnMark[] } {
  const levels: ContextLevel[] = [];
  const marks: OwnMark[] = [];
  const names = new Set(instruments.map((s) => s.toUpperCase()));
  for (const t of trades) {
    if (!names.has(String(t.symbol ?? "").toUpperCase()) || !num(t.entryPrice)) continue;
    const long = t.direction === "long";
    const src = `${OWN_SRC}${t.id}`;
    const line = (price: unknown, title: string, color: string, dashed: boolean) => {
      if (num(price)) levels.push({ price, priceHigh: null, title, color, fade: 1, dashed, dotted: false, zone: false, box: false, src });
    };
    if (t.status === "open" || t.status === "pending") {
      const waiting = t.status === "pending";
      const r = !waiting && last != null ? ownR(t, last) : null;
      line(t.entryPrice, waiting ? `${t.direction} limit` : r != null ? `${t.direction} ${signed(r)}` : t.direction, ENTRY, waiting);
      line(currentStop(t), "stop", DOWN, true);
      line(t.initialTarget, "target", UP, true);
      const at = Date.parse(t.entryTime);
      if (!waiting && Number.isFinite(at)) marks.push({ at, price: t.entryPrice, long, text: "", color: ENTRY });
    } else if (t.status === "closed" && num(t.exitPrice)) {
      const at = Date.parse(t.entryTime);
      const out = Date.parse(t.exitTime ?? "");
      if (!Number.isFinite(at) || !Number.isFinite(out) || out < since) continue;
      const r = ownR(t, t.exitPrice);
      const won = (t.exitPrice - t.entryPrice) * (long ? 1 : -1) > 0;
      marks.push({ at, price: t.entryPrice, long, text: "", color: ENTRY });
      // The way out points against the way in, in the colour of the result.
      marks.push({ at: out, price: t.exitPrice, long: !long, text: r != null ? signed(r) : "", color: won ? UP : DOWN });
    }
  }
  return { levels, marks };
}
