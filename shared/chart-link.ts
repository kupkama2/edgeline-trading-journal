/**
 * The address of a market's chart in the Terminal, for a link sent outside Edgeline. It names whose prices are
 * meant: a bare "BTC" opens Binance's perpetual where the account trades there, "BTC@hyperliquid" never does.
 */
import type { AlertFeed } from "./telegram-text";

const FEED = /@(hyperliquid|binance|sheet)$/i;

/** ":" and "@" stay as they are: both may stand in an address, and a phone app cannot encode them twice. */
export const chartPath = (coin: string, feed: AlertFeed = "hyperliquid"): string => `/terminal/${encodeURIComponent(`${coin}@${feed}`).replace(/%3A/g, ":").replace(/%40/g, "@")}`;

/** The market an address asks for, in capitals, and whose prices when it said. */
export function marketAsked(raw: string): { symbol: string; from: AlertFeed | null } {
  return { symbol: raw.replace(FEED, "").toUpperCase(), from: (FEED.exec(raw)?.[1].toLowerCase() as AlertFeed) ?? null };
}
