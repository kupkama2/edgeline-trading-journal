/**
 * The chart's keys, as on TradingView, without the DOM: typed digits become a timeframe ("15" then Enter is 15m,
 * "240" is 4h, "1D" is a day), Alt and a letter picks a drawing tool, a bare letter opens the symbol search, "?"
 * lists them. The magnet's snap to a bar's open, high, low or close is here too.
 */
import { normTf } from "@/lib/timeframes";

/** A typed buffer as a timeframe: "1" 1m, "60" 1h, "240" 4h, "4h", "D" and "1D" 1d, "W" 1w. Null when it is none. */
export function parseTf(buf: string): string | null {
  const m = /^(\d{0,4})([mhdw]?)$/i.exec(buf.trim());
  if (!m || (!m[1] && !m[2])) return null;
  let n = m[1] ? Number(m[1]) : 1;
  let unit = (m[2] || "m").toLowerCase();
  if (n <= 0) return null;
  if (unit === "m" && n % 60 === 0) [n, unit] = [n / 60, "h"];
  if (unit === "h" && n % 24 === 0) [n, unit] = [n / 24, "d"];
  return `${n}${unit}`;
}

/** The timeframe a buffer names, when the chart offers it; else what to flash ("no 7m"). */
export function pickTf(buf: string, offered: readonly string[]): { tf: string } | { missing: string } {
  const tf = parseTf(buf);
  if (!tf) return { missing: buf.toUpperCase() };
  const hit = offered.find((o) => normTf(o) === tf);
  return hit ? { tf: hit } : { missing: tf };
}

/** Alt and a key: the drawing tool. By `code`, so a Mac's Option letters (˙ † ƒ ®) still count. */
export const ALT_TOOLS: Record<string, string> = {
  KeyH: "horizontal-line",
  KeyT: "trend-line",
  KeyF: "fib-retracement",
  KeyR: "rectangle",
  KeyJ: "horizontal-ray",
  KeyV: "vertical-line",
  KeyC: "cross-line",
};

/** Letters that are already keys of their own: the chart's tools (F, L, S, R) and the app's (G, N). */
export const TAKEN_LETTERS = new Set(["f", "l", "s", "r", "g", "n"]);

export type KeyEv = { key: string; code?: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean };
export type KeyAction =
  | { type: "buffer"; buf: string }
  | { type: "commit"; buf: string }
  | { type: "cancel" }
  | { type: "tool"; tool: string }
  | { type: "help" }
  | { type: "symbol"; ch: string }
  | null;

/**
 * What a key press does, given the buffer typed so far. `symbolSearch`: the page has one, so a letter opens it
 * (and "D" or "W" alone is not a timeframe there; "1D" still is). `afterG`: the app's G armed the next key.
 */
export function chartKey(e: KeyEv, buf: string, o: { symbolSearch?: boolean; afterG?: boolean } = {}): KeyAction {
  if (e.ctrlKey || e.metaKey) return null;
  if (e.altKey) {
    const tool = e.code ? ALT_TOOLS[e.code] : undefined;
    return tool && !buf ? { type: "tool", tool } : null;
  }
  const k = e.key;
  if (buf) {
    if (k === "Enter") return { type: "commit", buf };
    if (k === "Escape") return { type: "cancel" };
    if (k === "Backspace") return buf.length > 1 ? { type: "buffer", buf: buf.slice(0, -1) } : { type: "cancel" };
    if (/^[0-9a-z]$/i.test(k) && buf.length < 6) return { type: "buffer", buf: buf + k.toUpperCase() };
    return null;
  }
  if (/^[1-9]$/.test(k)) return { type: "buffer", buf: k };
  if (k === "?") return { type: "help" };
  if (!/^[a-z]$/i.test(k) || o.afterG) return null;
  const low = k.toLowerCase();
  if (o.symbolSearch) return TAKEN_LETTERS.has(low) ? null : { type: "symbol", ch: k };
  if (low === "d" || low === "w") return { type: "buffer", buf: k.toUpperCase() };
  return null;
}

type Bar = { t: number; o: number; h: number; l: number; c: number };

/** The bar under a logical position (the chart's bar index), or null off the bars. */
export function barAt<B extends Bar>(candles: readonly B[], logical: number): B | null {
  const i = Math.round(logical);
  return i >= 0 && i < candles.length ? candles[i] : null;
}

/** The bar's open, high, low or close nearest a price. */
export function nearestOhlc(bar: Bar, price: number): number {
  let best = bar.o;
  for (const v of [bar.h, bar.l, bar.c]) if (Math.abs(v - price) < Math.abs(best - price)) best = v;
  return best;
}

/**
 * A point snapped as by TradingView's magnet: onto the bar under it and that bar's nearest open, high, low or close.
 * `within`: the weak magnet's reach in price; beyond it the point stays. Off the bars, it stays.
 */
export function snapPoint(candles: readonly Bar[], pt: { l: number; p: number }, within = Infinity): { l: number; p: number } {
  const bar = barAt(candles, pt.l);
  if (!bar) return pt;
  const p = nearestOhlc(bar, pt.p);
  return Math.abs(p - pt.p) <= within ? { l: Math.round(pt.l), p } : pt;
}

/** The list "?" shows: the keys, then what they do. */
export function shortcutList(symbolSearch: boolean, terminalTabs = false): [string, string][] {
  return [
    ["15 ⏎", "Timeframe (1, 5, 60, 240, 1D, W)"],
    ["Alt H", "Horizontal line"],
    ["Alt T", "Trend line"],
    ["Alt F", "Fib retracement"],
    ["Alt R", "Rectangle"],
    ["Alt J · V · C", "Horizontal ray · Vertical line · Cross line"],
    ["Alt W", "On or off the watchlist"],
    ["F · L · S", "Fib · Long · Short"],
    ["R", "Reset view"],
    ["Del", "Delete selected"],
    ["Esc", "Cancel"],
    ["Shift drag", "Measure"],
    ["Ctrl", "Magnet"],
    ["Ctrl Z · Y", "Undo · Redo"],
    ...(symbolSearch ? ([["A–Z", "Symbol"]] as [string, string][]) : []),
    ...(terminalTabs ? ([
      ["Tab", "Switch chart"], ["Space / ⇧ Space", "Next / previous market"],
      ["⇧ ← / →", "Move focused tab"], ["Grip + arrows", "Move watchlist"],
    ] as [string, string][]) : []),
    ["?", "This list"],
  ];
}
