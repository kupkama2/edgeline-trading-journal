import type { Board } from "@shared/accounts";
import { stopRisk } from "./waiting-plans";

export interface Place {
  key: string;
  /** What its account calls the trades in it. */
  refs?: string[];
  source: string;
  side: string;
  price: number | null;
  size: number | null;
  stop?: number | null;
  pnl?: number | null;
  r?: number | null;
  liveRisk?: number | null;
  management?: unknown;
  exits?: (Place & { kind?: string })[];
}
export const riskOf = (r: Place): number | null => (r.liveRisk === undefined ? stopRisk(r) : r.liveRisk);
/** The account alone, without how the trade came to be on it. */
export const placeName = (source: string) => source.split(" · ")[0];
const sum = (list: (number | null | undefined)[]) => (list.every((x) => x != null) ? list.reduce<number>((n, x) => n + x!, 0) : null);

/**
 * Positions that are one trade on several accounts, as one row: the board says which. One that holds trades of
 * more than one row stays as it is.
 */
export function oneTrade<T extends Place>(rows: T[], board: Pick<Board, "rows"> | undefined): (T & { places?: T[] })[] {
  const row = new Map((board?.rows ?? []).flatMap((r) => Object.values(r.cells).flatMap((c) => (c.refs ?? []).map((x) => [x.id, r.id] as const))));
  const of = (p: T) => {
    const ids = new Set((p.refs ?? []).map((x) => row.get(x)));
    return ids.size === 1 ? Array.from(ids)[0] : undefined;
  };
  const groups = new Map<string, T[]>();
  for (const p of rows) {
    const id = of(p) ?? `alone ${p.key}`;
    groups.set(id, [...(groups.get(id) ?? []), p]);
  }
  return Array.from(groups.values()).map((places) => {
    const [first] = places;
    if (places.length === 1) return first;
    const pnl = sum(places.map((p) => p.pnl));
    // What each made in R says what it risked: together they are measured against all of that.
    const base = sum(places.map((p) => (p.pnl && p.r ? p.pnl / p.r : null)));
    const size = sum(places.map((p) => p.size));
    const paid = sum(places.map((p) => (p.price != null && p.size != null ? p.price * p.size : null)));
    return { ...first, key: `one-${places.map((p) => p.key).join("+")}`, places, source: Array.from(new Set(places.map((p) => placeName(p.source)))).join(" + "), pnl, r: pnl != null && base ? pnl / base : null, size, price: size && paid != null ? paid / size : first.price, liveRisk: sum(places.map(riskOf)), exits: undefined,
      // A stop moved on the chart would move on one of them alone.
      management: undefined };
  });
}
