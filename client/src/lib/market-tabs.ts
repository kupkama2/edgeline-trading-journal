import type { Feed } from "./terminal";

export type MarketTab = { symbol: string; interval: string; feed: Feed };

// Only chart state survives navigation. Draft orders stay in the active ticket.
export function visitMarket(tabs: MarketTab[], next: MarketTab): MarketTab[] {
  const match = tabs.find((m) => m.symbol === next.symbol && m.feed === next.feed);
  if (!match) return [...tabs, next].slice(-12);
  return match.interval === next.interval ? tabs : tabs.map((m) => m === match ? next : m);
}

export function readMarketTabs(key: string): MarketTab[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    if (!Array.isArray(saved)) return [];
    return saved.slice(-12).flatMap((t) =>
      typeof t?.symbol === "string" && typeof t.interval === "string" && ["binance", "hyperliquid", "sheet"].includes(t.feed)
        ? [{symbol: t.symbol, interval: t.interval, feed: t.feed}] : []);
  } catch {
    return [];
  }
}
