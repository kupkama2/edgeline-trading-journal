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
 * the chart on screen is left out unless requested by name. A typed ticker beats a recent partial match.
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
  const exact = (s: string) => s.toUpperCase() === q || marketKey(s) === q;
  const seen = new Set<string>(x.current && marketKey(x.current) !== marketKey(q) ? [marketKey(x.current)] : []);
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
  if (q) {
    for (const s of x.all) add({ symbol: s, why: "all" });
    // Promote before capping the list. Enter should never open WBTC when the search says BTC.
    const index = out.findIndex((r) => exact(r.symbol));
    if (index > 0) out.unshift(...out.splice(index, 1));
  }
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

export const SCAN_KEY = "edgeline.terminal.scan-added.v1";

/**
 * The markets the scan reads: the ones looked at last, then the ones added to it by hand, then the fallback (the
 * Call Sheet's) to fill it out while there is little history. One row per market, at most `max`.
 */
export function scanNames(recent: Look[], added: string[], fallback: string[], max = 14): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (s: string) => {
    const k = marketKey(s);
    if (!k || seen.has(k) || out.length >= max) return;
    seen.add(k);
    out.push(k);
  };
  for (const l of recent) add(l.symbol);
  for (const s of added) add(s);
  for (const s of fallback) add(s);
  return out;
}

export function readScanAdded(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(scopedKey(SCAN_KEY)) ?? "[]");
    return Array.isArray(v) ? v.filter((s) => typeof s === "string") : [];
  } catch {
    return [];
  }
}

/** Added first; adding one already there takes it out again. */
export function toggleScanAdded(name: string): string[] {
  const k = marketKey(name);
  const was = readScanAdded();
  const next = was.includes(k) ? was.filter((s) => s !== k) : [k, ...was].slice(0, 10);
  try {
    localStorage.setItem(scopedKey(SCAN_KEY), JSON.stringify(next));
  } catch {
    /* not kept */
  }
  return next;
}
