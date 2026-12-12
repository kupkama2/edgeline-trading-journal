/**
 * The coaches' levels as the terminal's chart draws them: context behind the
 * order lines, never something to drag.
 *
 * The same reading as the Call Sheet's symbol page (the newest day's board,
 * one row per coach), narrowed to the coaches switched on. The owner's rules
 * for levels hold here too: every level is its own line at its exact price,
 * nothing is merged, and a box is shading only, without a label.
 */
import { allLevels, board, callDates, coachShort, type BoardLevel, type CallCtx } from "./call-sheet-view";
import { levelFades, levelSort, shortLabel, type LevelSort } from "./call-sheet-desk";

/** One coach's levels by kind: the boxes they trade from, value-area levels, higher-timeframe levels, the rest quiet. */
export const LEVEL_KIND_COLOR: Record<LevelSort, string> = { box: "#ff9800", profile: "#38bdf8", big: "#eab308", other: "#94a3b8" };
/** A box the coach drew on his chart: magenta, as on the owner's TradingView. */
export const CHART_BOX_COLOR = "#e040fb";

/** A line or a zone behind the candles. */
export interface ContextLevel {
  price: number;
  /** A zone when set and different from `price`. */
  priceHigh: number | null;
  /** On the price scale; empty for a box. */
  title: string;
  color: string;
  /** 1 down to 0.2 by how near the price it is. */
  fade: number;
  dashed: boolean;
  dotted: boolean;
  /** Shaded between its two prices. */
  zone: boolean;
  /** A box the coach drew: shaded stronger. */
  box: boolean;
  src: string;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isZone = (l: BoardLevel): boolean => isNum(l.priceHigh) && l.priceHigh !== l.price;
const isBox = (l: BoardLevel): boolean => isZone(l) && (l.chartBox === true || /^box\b/i.test(String(l.label ?? "")));

export interface TerminalLevels {
  /** Coaches with a priced level on this instrument, in the sheet's order. */
  sources: string[];
  levels: ContextLevel[];
}

/**
 * The levels for one instrument. `off` holds the coaches switched off;
 * `colorOf` gives a coach their colour, used when more than one is on.
 */
export function terminalLevels(ctx: CallCtx, inst: string, off: ReadonlySet<string>, last: number | null, colorOf: (src: string) => string): TerminalLevels {
  const day = callDates(ctx.calls)[0];
  if (!day) return { sources: [], levels: [] };
  const rows = board(ctx, day).by[inst] ?? [];
  const priced = allLevels(rows).filter((l) => isNum(l.price));
  const sources = Array.from(new Set(priced.map((l) => l.src)));
  const shown = priced.filter((l) => !off.has(l.src));
  const single = new Set(shown.map((l) => l.src)).size === 1;
  const fades = levelFades(shown, last);
  const levels = shown.map((l, i): ContextLevel => {
    const box = isBox(l);
    const scalp = l.horizon === "scalp";
    return {
      price: l.price as number,
      priceHigh: isZone(l) ? (l.priceHigh as number) : null,
      title: box ? "" : `${single ? "" : `${coachShort(ctx, l.src)} · `}${shortLabel(l.label)}`,
      // One coach: the colour says what kind of level it is. Several: whose it is.
      color: box ? CHART_BOX_COLOR : single ? LEVEL_KIND_COLOR[levelSort(l)] : colorOf(l.src),
      // A drawn box stays visible however far it is: it is where he trades from.
      fade: box ? Math.max(fades[i], 0.7) : fades[i],
      dashed: l.lvStale || l.confidence === "check" || l.inferred === true,
      dotted: scalp,
      zone: isZone(l) && !scalp,
      box,
      src: l.src,
    };
  });
  return { sources, levels };
}
