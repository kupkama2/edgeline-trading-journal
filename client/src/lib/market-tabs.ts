import { marketTab } from "./view-presets";
import type { Feed } from "./terminal";

/** Sent by the search with a market's name, for a Terminal already open. */
export const PICK_MARKET = "edgeline.pick-market";
export type MarketTab = { symbol: string; interval: string; feed: Feed; pair?: { key: string; name: string } };

// Only chart state survives navigation. Draft orders stay in the active ticket.
export function visitMarket(tabs: MarketTab[], next: MarketTab): MarketTab[] {
  const match = tabs.find((m) => m.symbol === next.symbol && m.feed === next.feed);
  if (!match) return validPairs([...tabs, next].slice(-12));
  return match.interval === next.interval ? tabs : tabs.map((m) => m === match ? { ...m, interval: next.interval } : m);
}

export function readMarketTabs(key: string): MarketTab[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? sessionStorage.getItem(key) ?? "[]");
    if (!Array.isArray(saved)) return [];
    return validPairs(saved.slice(-12).flatMap(t => {
      const result = marketTab.safeParse(t);
      return result.success ? [result.data] : [];
    }));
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

export const tabId = (tab: Pick<MarketTab, "symbol" | "feed">) => tab.feed + "/" + tab.symbol;

// A pair references another real tab. Both retain their interval, venue and place in the strip.
export function validPairs(tabs: MarketTab[]) {
  const keys = new Set(tabs.map(tabId));
  const used = new Set<string>();
  return tabs.map(tab => {
    const { pair, ...single } = tab;
    if (!pair) return tab;
    if (!keys.has(pair.key) || pair.key === tabId(tab) || used.has(pair.key) || used.has(tabId(tab))) return single;
    used.add(pair.key);
    used.add(tabId(tab));
    return tab;
  });
}

export function groups(tabs: MarketTab[]) {
  const members = new Set(tabs.map(t => t.pair?.key));
  return tabs.filter(t => !members.has(tabId(t))).map(left => ({
    left, right: tabs.find(t => tabId(t) === left.pair?.key),
  }));
}

export type DropZone = "before" | "after" | "pair";
export function arrange(tabs: MarketTab[], from: string, to: string, zone: DropZone): MarketTab[] {
  const list = groups(tabs);
  const a = list.find(g => tabId(g.left) === from);
  const b = list.find(g => tabId(g.left) === to);
  if (!a || !b || a === b) return tabs;
  if (zone === "pair") {
    if (a.right || b.right) return tabs;
    b.left = { ...b.left, pair: { key: from, name: "" } };
    b.right = a.left;
  }
  list.splice(list.indexOf(a), 1);
  if (zone !== "pair") list.splice(list.indexOf(b) + Number(zone === "after"), 0, a);
  return list.flatMap(g => g.right ? [g.left, g.right] : [g.left]);
}

export function namedPair(tabs: MarketTab[], first: MarketTab, second: MarketTab, name: string, active = "") {
  const ids = new Set([tabId(first), tabId(second)]);
  let rest = tabs.filter(t => !ids.has(tabId(t)));
  // Past the cap the oldest go, never the one on screen.
  while (rest.length > 10) {
    const oldest = rest.find(t => tabId(t) !== active);
    if (!oldest) break;
    rest = rest.filter(t => t !== oldest);
  }
  const existing = (m: MarketTab) => tabs.find(t => tabId(t) === tabId(m))?.interval ?? m.interval;
  return validPairs([...rest.map(t => t.pair && ids.has(t.pair.key) ? {...t, pair: undefined} : t),
    {...first, interval: existing(first), pair: { key: tabId(second), name }},
    {...second, interval: existing(second), pair: undefined}]);
}
