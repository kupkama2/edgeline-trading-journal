/**
 * An open or waiting trade carried from its row to the Terminal: the same market, timeframe and framing, its box and
 * its lines. Read by the Terminal once, when it opens; from then on the row itself keeps it up to date.
 */
import type { ChartLevel, ChartPosition } from "@/components/call-sheet/call-chart";
import type { Level } from "@/components/chart-levels";
import type { PositionFrame } from "./position-frame";
import type { Feed } from "./terminal";

/** What a chart draws of a trade, in the chart's own prices. */
export type TradeView = {
  key: string;
  scope?: string;
  /** What its accounts call it, to know it again when its row changes. */
  refs?: string[];
  /** The market its prices are in, and what those are above its account's own. */
  market?: string;
  gap?: number;
  /** Its entry and stop on each account it is on. */
  parts?: { entry: number; stop: number | null }[];
  side: string; source: string; r?: number | null; /** Its account did not answer: as last read. */ stale?: boolean; position: ChartPosition | null; levels: ChartLevel[];
};
/** Where it was being looked at. */
export type ChartAt = { symbol: string; feed: Feed; tf: string; frame?: PositionFrame };
/** The Terminal's own trade it is, and on which trading account; empty for any other trade. Kept as picked. */
export type DeskPick = { account?: string; id?: number };
export type TerminalTrade = TradeView & ChartAt & { on?: DeskPick };

let handed: TerminalTrade | null = null;
export const handTrade = (t: TerminalTrade | null) => {
  handed = t;
};
export const handedTrade = () => handed;

/** The trade's own lines. A stop moved to the entry is one line, not two on top of each other. */
export function ownLines(levels: ChartLevel[], position: ChartPosition | null): Level[] {
  const isStop = (l: ChartLevel) => /^(stop|sl)$/i.test(l.title);
  const atBE = position != null && position.entry === position.stop && levels.some((l) => l.price === position.stop && isStop(l));
  return levels
    .filter((l) => l.keep && !(atBE && /^entry$/i.test(l.title)))
    .map((l) => ({ price: l.price, label: atBE && isStop(l) ? "Entry · BE" : l.title, color: l.color, dashed: !!l.dashed }));
}

const same = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-6;
/** What the Terminal adds for the trade: nothing it already draws itself, as it does for its own positions. */
export function beside(trade: TradeView, lines: readonly { price: number }[], boxes: readonly { side: string; entry: number; stop: number; was?: { entry: number; stop: number } | null }[]) {
  const { position } = trade;
  // A box with a change waiting is known by what its account still holds.
  const drawn = boxes.some((b) => b.side === trade.side && [b, b.was].some((x) => x && trade.parts?.some((p) => same(x.entry, p.entry) && p.stop != null && same(x.stop, p.stop))));
  if (drawn) return { lines: [], position: null };
  return {
    lines: ownLines(trade.levels, position).filter((l) => !lines.some((x) => same(x.price, l.price))).map((l) => ({ ...l, guest: true })),
    position: position && { ...position, guest: true },
  };
}
