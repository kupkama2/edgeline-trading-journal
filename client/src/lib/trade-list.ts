/** The trades of every account as the Terminal lists them, and what picking one does. */
import type { Board } from "@shared/accounts";
import { openedParts, openedText, opener, type Opener } from "@shared/opened-by";
import type { Feed } from "./terminal";
import type { DeskPick } from "./terminal-trade";
import { placeName } from "./one-trade";
import { isProp, listed, type HomeFilter } from "./open-risk";
import { positionFeed } from "./position-bars";
import type { Row } from "./home-trade";

const placesOf = (r: Row) => r.places ?? [r];
/** The account's name; play money says so. */
const accountOf = (source: string) => placeName(source) + (source.endsWith(" · Testnet") ? " Testnet" : "");
/** The accounts one trade is on. */
export const accountsOf = (r: Row): string[] => Array.from(new Set(placesOf(r).map((p) => accountOf(p.source))));
/** Who opened it and where, in the board's words: what the owner opened himself may be a coach's call there. */
export function openedOf(r: Row, board?: Pick<Board, "rows" | "names">): { who: string; where: string } {
  return openedText(...openedBy(r, board));
}
/** The same in parts, the accounts of each as a list. */
export const openedOn = (r: Row, board?: Pick<Board, "rows" | "names">) => openedParts(...openedBy(r, board));
const openedBy = (r: Row, board?: Pick<Board, "rows" | "names">): Parameters<typeof openedText> =>
  [placesOf(r).map((p) => ({ where: accountOf(p.source), who: openersOf(p, board) })), (id) => board?.names?.[id] ?? "a coach"];
/** Its own account says who opened it. The board adds the call one of the owner's own belongs to. */
function openersOf(p: Row, board?: Pick<Board, "rows">): Opener[] {
  const own = p.by ?? [{ me: true }];
  if (!p.refs || (p.by && p.by.length !== p.refs.length)) return own;
  return p.refs.map((id, i) => {
    const row = board?.rows.find((r) => Object.values(r.cells).some((c) => c.refs?.some((x) => x.id === id && x.hand)));
    return row ? opener(row.source, true) : own[i] ?? own[0];
  });
}
export const PERSONAL = "Personal";
export const COPIED = "Hyperliquid";
/** A coach's trade on Hyperliquid with the owner's own money, whoever sent it. A plan of several orders is, when any of them is. */
export const isCopied = (p: Row, board?: Pick<Board, "rows">): boolean => p.venue === "hl" && (p.entries ?? [p]).some((x) => openersOf(x, board).some((o) => o.coach));
/** What Home lists under a filter, before orders are put together as plans: those of one plan stay together. */
export function shownUnder<T extends Row>(filter: HomeFilter, rows: T[], board?: Pick<Board, "rows">): T[] {
  const plans = new Set(rows.flatMap((r) => (r.tradeId && isCopied(r, board) ? [r.tradeId] : [])));
  return rows.filter((r) => listed(filter, r.venue, isCopied(r, board) || (!!r.tradeId && plans.has(r.tradeId))));
}
/** Whose trade it is: a coach's on Hyperliquid, the owner's own, or one on an account that is not his money, by that account's name. A trade on several accounts can be in more than one. */
export const groupsOf = (r: Row, board?: Pick<Board, "rows">): string[] =>
  Array.from(new Set(placesOf(r).map((p) => (isProp(p.venue) || p.venue === "test" ? accountOf(p.source) : isCopied(p, board) ? COPIED : PERSONAL))));
/** The groups that have a trade on or waiting: his own money's first. */
export function groupsIn(rows: Row[], board?: Pick<Board, "rows">): string[] {
  const all = new Set(rows.flatMap((r) => groupsOf(r, board)));
  return [...[PERSONAL, COPIED].filter((g) => all.delete(g)), ...Array.from(all)];
}
/** Those of one group, or of all. */
export const inGroup = (rows: Row[], group: string | null, board?: Pick<Board, "rows">): Row[] => (group == null ? rows : rows.filter((r) => groupsOf(r, board).includes(group)));

/**
 * Without what the card already shows: this market's trades in the journal of the account it trades (`owner`), and
 * the legs of a pair, by their names.
 */
export function notShown(rows: Row[], here: string[], owner: string | null, legs: ReadonlySet<string>): Row[] {
  const names = new Set(here.map((n) => n.toUpperCase()));
  return rows.filter((r) => {
    const refs = placesOf(r).flatMap((p) => p.refs ?? []);
    if (refs.length && refs.every((x) => legs.has(x))) return false;
    return !(owner && names.has(r.market.toUpperCase()) && placesOf(r).every((p) => p.source === `${owner} · Journal`));
  });
}

/** Where a picked trade is: the market to open, the desk's trade it is, and the trading account to open it on. `at` is null where that market has no chart to draw the trade on. */
export type PickedAt = { symbol: string; at: { symbol: string; feed: Feed } | null; on: DeskPick; account?: string };
type PickedRow = { market: string; href: string; desk?: DeskPick };
/** Null while the markets are still being read. */
export function pickOf(row: PickedRow, names: string[] | undefined, loading: boolean, onBinance: (symbol: string) => boolean): PickedAt | null {
  const market = row.market.toUpperCase();
  const on = row.desk ?? {};
  // On its own account the market is there, whatever the account open now lists.
  const connected = row.href.startsWith("/terminal/");
  if (connected) return { symbol: market, at: { symbol: market, feed: "binance" }, on, account: on.account };
  const at = positionFeed(market, onBinance(market), names, loading);
  if (!at) return null;
  return at.feed !== "binance" || onBinance(at.symbol) ? { symbol: at.symbol, at, on } : { symbol: row.market, at: null, on };
}

/** The trade chosen by hand on a market: in the positions, by sending it, or left there when a pick was taken off. No id: none. */
export type Held = { symbol: string; id: number | null };
/**
 * The trade the desk's controls act on, of the account's own on this market. One chosen or picked is that one or
 * none: when it closes, or was never sent from here, the controls do not move to another. Neither: the address's side.
 */
export function deskTrade<X extends { t: { id: number }; ref: { account: string; symbol: string; positionSide: string } }>(mine: X[], symbol: string, { held, picked, side }: { held: Held | null; picked?: DeskPick | null; side?: string | null }): X | null {
  const here = mine.filter((x) => x.ref.symbol === symbol);
  if (held?.symbol === symbol) return here.find((x) => x.t.id === held.id) ?? null;
  // Another account's trade is on the chart: none of this one's is it.
  if (picked) return here.find((x) => x.ref.account === picked.account && x.t.id === picked.id) ?? null;
  return here.find((x) => !side || side === "BOTH" || x.ref.positionSide === side) ?? null;
}
