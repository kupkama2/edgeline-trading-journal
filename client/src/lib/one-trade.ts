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
  entries?: Place[];
  average?: number;
  guarded?: boolean;
  exits?: (Place & { kind?: string })[];
}
export const riskOf = (r: Place): number | null => (r.liveRisk === undefined ? stopRisk(r as Parameters<typeof stopRisk>[0]) : r.liveRisk);
/** On, and known to have no stop: any one of its places is enough. */
export const unguarded = (r: Place & { places?: Place[] }): boolean => (r.places ?? [r]).some((p) => riskOf(p) == null && !p.stop && !p.entries && !p.guarded);
/** The account alone, without how the trade came to be on it. */
export const placeName = (source: string) => source.split(" · ")[0];
/** A waiting plan of several orders is the size of them all. */
const sizeOf = (p: Place) => (p.entries ? sum(p.entries.map((e) => e.size)) : p.size);
const priceOf = (p: Place) => p.average ?? p.price;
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
    const size = sum(places.map(sizeOf));
    const paid = sum(places.map((p) => (priceOf(p) != null && sizeOf(p) != null ? priceOf(p)! * sizeOf(p)! : null)));
    return { ...first, places, source: Array.from(new Set(places.map((p) => placeName(p.source)))).join(" + "), pnl, r: pnl != null && base ? pnl / base : null, size, price: size && paid != null ? paid / size : first.price, liveRisk: sum(places.map(riskOf)), exits: undefined, entries: undefined, average: undefined,
      // A stop moved on the chart would move on one of them alone.
      management: undefined };
  });
}
