/**
 * The markets pinned to the terminal's ticker strip, so a click flips between them. Kept in this browser; the
 * first visit starts with Anthropic (on Hyperliquid's xyz book) and BTC pinned.
 */
import { scopedKey } from "@/lib/scoped-storage";
import { marketKey } from "@/lib/chart-recent";

const KEY = "edgeline.terminal.pins.v1";
export const DEFAULT_PINS = ["xyz:ANT", "BTC"];
const MAX = 12;

/** How a market is pinned: a builder book's name as it is ("xyz:ANT"), any other by its bare name ("BTCUSDT" → "BTC"). */
export const pinOf = (symbol: string): string => (symbol.includes(":") ? symbol.replace(/^([A-Za-z0-9]+):/, (_, d: string) => `${d.toLowerCase()}:`).replace(/:(.*)$/, (_, n: string) => `:${n.toUpperCase()}`) : marketKey(symbol));

/** The list with this market pinned at the end, or taken off when it is there already. */
export function togglePinIn(list: string[], symbol: string): string[] {
  const k = marketKey(symbol);
  return list.some((p) => marketKey(p) === k) ? list.filter((p) => marketKey(p) !== k) : [...list, pinOf(symbol)].slice(-MAX);
}

export const isPinned = (list: string[], symbol: string | null): boolean => !!symbol && list.some((p) => marketKey(p) === marketKey(symbol));

export function readPins(): string[] {
  try {
    const raw = localStorage.getItem(scopedKey(KEY));
    if (raw == null) return DEFAULT_PINS;
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((s) => typeof s === "string") : DEFAULT_PINS;
  } catch {
    return DEFAULT_PINS;
  }
}

export function savePins(list: string[]): void {
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(list));
  } catch {
    /* Storage blocked: the pins hold for this visit. */
  }
}
