import { marketTab } from "./view-presets";
import type { Feed } from "./terminal";

/** Sent by the search with a market's name, for a Terminal already open. */
export const PICK_MARKET = "edgeline.pick-market";
export type MarketTab = { symbol: string; interval: string; feed: Feed };

// Only chart state survives navigation. Draft orders stay in the active ticket.
export function visitMarket(tabs: MarketTab[], next: MarketTab): MarketTab[] {
  const match = tabs.find((m) => m.symbol === next.symbol && m.feed === next.feed);
  if (!match) return [...tabs, next].slice(-12);
  return match.interval === next.interval ? tabs : tabs.map((m) => m === match ? next : m);
}

export function readMarketTabs(key: string): MarketTab[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? sessionStorage.getItem(key) ?? "[]");
    if (!Array.isArray(saved)) return [];
    return saved.slice(-12).flatMap(t => {
      const result = marketTab.safeParse(t);
      return result.success ? [result.data] : [];
    });
  } catch {
    return [];
  }
}

export function lastTab(key: string, tabs: MarketTab[]) {
  try {
    const last = localStorage.getItem(key + ".active");
    return tabs.find(t => t.feed + "/" + t.symbol === last);
  } catch { return undefined; }
}
