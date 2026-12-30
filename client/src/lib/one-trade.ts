import type { Board } from "@shared/accounts";
import { isProp, type Venue } from "./open-risk";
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
  mark?: number;
  initialRisk?: number;
  average?: number;
  guarded?: boolean;
  exits?: (Place & { kind?: string })[];
  target?: number | null;
  opened?: number;
  venue?: Venue;
  market?: string;
  gap?: number;
}
/** How far a place's prices are below those of the chart its row is on. One quoted by another market is priced as the row's own venue is. */
export const gapOn = (p: Pick<Place, "market" | "gap">, row: Pick<Place, "market" | "gap">) => (p.market === row.market ? p.gap : row.gap) ?? 0;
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
 * more than one row stays as it is. Plans that wait keep every order, and are as near as the nearest of them. What an open one makes is what it makes with
 * his own money, or else on the account where it makes the most; its prices are that account's (`lead`).
 */
export function oneTrade<T extends Place>(rows: T[], board: Pick<Board, "rows"> | undefined): (T & { places?: T[]; lead?: string })[] {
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
  return Array.from(groups.values()).map(asOne);
}

/** Places of one trade as its row. */
export function asOne<T extends Place>(places: T[]): T & { places?: T[]; lead?: string } {
  const [first] = places;
  if (places.length === 1) return first;
  const his = places.filter((p) => !isProp(p.venue) && p.venue !== "test");
  const best = places.reduce((a, b) => ((b.pnl ?? -Infinity) > (a.pnl ?? -Infinity) ? b : a));
  const shown = his.length ? his : [best];
  const [lead] = shown;
  const pnl = sum(shown.map((p) => p.pnl));
  // What each made in R says what it risked: together they are measured against all of that.
  const base = sum(shown.map((p) => (p.pnl && p.r ? p.pnl / p.r : null)));
  const size = sum(places.map(sizeOf));
  const paid = sum(places.map((p) => (priceOf(p) != null && sizeOf(p) != null ? priceOf(p)! * sizeOf(p)! : null)));
  const mark = lead.mark ?? places.find((p) => p.mark != null)?.mark;
  const waits = places.every((p) => p.entries) ? places.flatMap((p) => p.entries!) : undefined;
  const away = (p: Place) => (mark && p.price ? Math.abs(p.price - mark) : Infinity);
  const by = gapOn(lead, first) - (first.gap ?? 0);
  const at = <V,>(v: V) => (typeof v === "number" ? v + by : v);
  const its = waits ? { price: waits.length ? waits.reduce((a, b) => (away(b) < away(a) ? b : a)).price : first.price }
    : { lead: lead.key, price: at(lead.price), stop: at(lead.stop), target: at(lead.target), opened: lead.opened };
  return { ...first, ...its, places, mark, initialRisk: sum((waits ? places : shown).map((p) => p.initialRisk)) ?? undefined, source: Array.from(new Set(places.map((p) => placeName(p.source)))).join(" + "), pnl, r: pnl != null && base ? pnl / base : null, size, liveRisk: sum(places.map(riskOf)), exits: undefined, entries: waits, average: waits && size && paid != null ? paid / size : undefined,
    // A stop moved on the chart would move on one of them alone.
    management: undefined };
}
