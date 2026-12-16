/**
 * The charts looked at last, newest first, each with the timeframe it was left on: what the quick switch offers
 * first, so two keys flip between two charts and a market comes back on its own timeframe. Kept in this browser.
 */
import { scopedKey } from "@/lib/scoped-storage";

const KEY = "edgeline.terminal.recent.v1";
const KEEP = 12;

export interface Look {
  symbol: string;
  feed: string;
  interval: string;
}
export interface SwitchRow {
  symbol: string;
  feed?: string;
  interval?: string;
  /** A position or a waiting order on it. */
  held?: "long" | "short" | "both";
  why: "recent" | "open" | "often" | "all";
}

/** One market under its different spellings: BTCUSDT, BTC and xyz:BTC are the same row. */
export const marketKey = (symbol: string): string => symbol.toUpperCase().replace(/^[A-Z0-9]+:/, "").replace(/USDT$/, "");

/** The list with this look first; an earlier look at the same market gives way to it. */
export function withLook(list: Look[], look: Look): Look[] {
  return [look, ...list.filter((l) => marketKey(l.symbol) !== marketKey(look.symbol))].slice(0, KEEP);
}

/**
 * What the switch lists: the charts looked at last, then the markets with a trade on, then the ones opened most;
 * the chart on screen is left out. Typing narrows it, and adds any other market whose name matches.
 */
export function switchRows(x: { recent: Look[]; open: { symbol: string; direction: string }[]; often: Look[]; all: string[]; current: string | null; query: string }): SwitchRow[] {
  const held = new Map<string, "long" | "short" | "both">();
  for (const t of x.open) {
    const k = marketKey(t.symbol);
    const side = t.direction === "long" ? "long" : "short";
    const was = held.get(k);
    held.set(k, was && was !== side ? "both" : side);
  }
  const q = x.query.trim().toUpperCase();
  const seen = new Set<string>(x.current ? [marketKey(x.current)] : []);
  const out: SwitchRow[] = [];
  const add = (r: SwitchRow) => {
    const k = marketKey(r.symbol);
    if (seen.has(k) || (q && !r.symbol.toUpperCase().includes(q))) return;
    seen.add(k);
    out.push({ ...r, ...(held.has(k) ? { held: held.get(k) } : {}) });
  };
  for (const l of x.recent) add({ ...l, why: "recent" });
  for (const t of x.open) add({ symbol: t.symbol.toUpperCase(), why: "open" });
  for (const l of x.often) add({ ...l, why: "often" });
  if (q) for (const s of x.all) add({ symbol: s, why: "all" });
  return out.slice(0, q ? 30 : 16);
}

export function readRecent(): Look[] {
  try {
    const v = JSON.parse(localStorage.getItem(scopedKey(KEY)) ?? "[]");
    return Array.isArray(v) ? v.filter((l) => l && typeof l.symbol === "string" && typeof l.feed === "string" && typeof l.interval === "string") : [];
  } catch {
    return [];
  }
}

export function noteLook(look: Look): void {
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(withLook(readRecent(), look)));
  } catch {
    /* not kept */
  }
}
