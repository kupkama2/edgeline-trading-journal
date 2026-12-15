/**
 * The terminal's chart layout, as on TradingView: one chart, two side by side, two stacked, or four in a grid.
 * The main chart is always the first; the others are lighter panes, each with its own market and timeframe, or
 * linked to the main chart's market. Kept per account (and so on every device, through chart-sync).
 */
import { scopedKey } from "@/lib/scoped-storage";
import { baseOf, normTf } from "@/lib/timeframes";

export type Layout = "1" | "2h" | "2v" | "4";
export const LAYOUTS: readonly Layout[] = ["1", "2h", "2v", "4"];

/** One extra pane: its market (a coin or future, as the symbol picker gives it), its timeframe, and whether it follows the main chart's market. */
export type PaneSetup = { symbol: string; tf: string; link: boolean };
export type LayoutState = { layout: Layout; panes: PaneSetup[] };

/** At most three panes beside the main chart. */
export const MAX_PANES = 3;
export const DEFAULT_PANES: readonly PaneSetup[] = [
  { symbol: "BTC", tf: "1h", link: true },
  { symbol: "ES", tf: "15m", link: false },
  { symbol: "NQ", tf: "15m", link: false },
];
export const DEFAULT_LAYOUT: LayoutState = { layout: "1", panes: DEFAULT_PANES.map((p) => ({ ...p })) };

/** How many panes a layout shows beside the main chart. */
export const extraPanes = (l: Layout): number => (l === "1" ? 0 : l === "4" ? 3 : 1);

const paneOf = (v: unknown, fallback: PaneSetup): PaneSetup => {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const symbol = typeof o.symbol === "string" ? o.symbol.trim().toUpperCase().slice(0, 40) : "";
  const tf = typeof o.tf === "string" ? normTf(o.tf) : "";
  return {
    symbol: /^[A-Z0-9:._-]+$/.test(symbol) ? symbol : fallback.symbol,
    tf: tf && baseOf(tf) ? tf : fallback.tf,
    link: typeof o.link === "boolean" ? o.link : fallback.link,
  };
};

/** What was stored, made whole: an unknown layout is one chart, and every pane has a market and a timeframe the feed can build. */
export function parseLayout(raw: string | null): LayoutState {
  let v: unknown;
  try {
    v = raw ? JSON.parse(raw) : null;
  } catch {
    v = null;
  }
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const layout = LAYOUTS.includes(o.layout as Layout) ? (o.layout as Layout) : "1";
  const list = Array.isArray(o.panes) ? o.panes : [];
  return { layout, panes: DEFAULT_PANES.map((d, i) => paneOf(list[i], d)) };
}

export const LAYOUT_KEY = () => scopedKey("edgeline.terminal.layout.v1");

export function readLayout(): LayoutState {
  try {
    return parseLayout(localStorage.getItem(LAYOUT_KEY()));
  } catch {
    return parseLayout(null);
  }
}

export function saveLayout(s: LayoutState): void {
  try {
    localStorage.setItem(LAYOUT_KEY(), JSON.stringify(s));
  } catch {
    /* kept for this visit only */
  }
}

