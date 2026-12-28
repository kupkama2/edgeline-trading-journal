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
  gap?: number;
  target?: number | null;
  extraTargets?: number[];
  levelsDiffer?: boolean;
  pnl?: number | null;
  r?: number | null;
  liveRisk?: number | null;
  management?: unknown;
  entries?: Place[];
  mark?: number;
  initialRisk?: number;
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
 * more than one row stays as it is. Plans that wait keep every order, and are as near as the nearest of them.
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
  return Array.from(groups.values()).map((places) => combined(places));
}

/** Aggregate only the legs in the current selection. Never inherit a single venue's exits. */
export function combined<T extends Place>(places: T[]): T & { places?: T[] } {
    const [first] = places;
    if (places.length === 1) return first;
    const pnl = sum(places.map((p) => p.pnl));
    const base = sum(places.map(p => {
      if (p.initialRisk && p.initialRisk > 0) return p.initialRisk;
      const inferred = p.pnl && p.r ? p.pnl / p.r : null;
      return inferred && inferred > 0 ? inferred : null;
    }));
    const sameStop = places.every(p => p.stop === first.stop && p.gap === first.gap);
    const sameTarget = places.every(p => p.target === first.target && p.gap === first.gap &&
      JSON.stringify(p.extraTargets ?? []) === JSON.stringify(first.extraTargets ?? []));
    const size = sum(places.map(sizeOf));
    const paid = sum(places.map((p) => (priceOf(p) != null && sizeOf(p) != null ? priceOf(p)! * sizeOf(p)! : null)));
    const mark = places.find((p) => p.mark != null)?.mark;
    const waits = places.every((p) => p.entries) ? places.flatMap((p) => p.entries!) : undefined;
    const away = (p: Place) => (mark && p.price ? Math.abs(p.price - mark) : Infinity);
    const price = waits?.length ? waits.reduce((a, b) => (away(b) < away(a) ? b : a)).price : size && paid != null ? paid / size : first.price;
    // The chart uses the key to toggle a selection. The group must differ from its first leg.
    const key = "joined:" + JSON.stringify(places.map(p => p.key).sort());
    return { ...first, key, places, mark, price, initialRisk: base ?? undefined,
      levelsDiffer: !sameStop || !sameTarget, stop: sameStop ? first.stop : null,
      target: sameTarget ? first.target : null, extraTargets: sameTarget ? first.extraTargets : undefined,
      desk: undefined, source: Array.from(new Set(places.map((p) => placeName(p.source)))).join(" + "), pnl, r: pnl != null && base ? pnl / base : null, size, liveRisk: sum(places.map(riskOf)), exits: undefined, entries: waits, average: waits && size && paid != null ? paid / size : undefined,
      // A stop moved on the chart would move on one of them alone.
      management: undefined };
}
