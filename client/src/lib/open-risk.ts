/** What the open trades lose at the stops they have now, and what they would leave if all were closed now: his own money and the prop firms' apart. */
import { riskOf, unguarded, type Place } from "./one-trade";

/** Where a row's money is, where that is not simply an account of his own: Hyperliquid (his too), a prop firm, or a testnet, which is nobody's. */
export type Venue = "hl" | "propr" | "ownit" | "test";
export type Money = "real" | "prop";
export const HOME_FILTERS = ["All", "Personal", "Prop", "Hyperliquid", "Ownit"] as const;
export type HomeFilter = (typeof HOME_FILTERS)[number];

const isProp = (v?: Venue) => v === "propr" || v === "ownit";
export function listed(filter: HomeFilter, venue?: Venue): boolean {
  if (filter === "Personal") return !isProp(venue);
  if (filter === "Prop") return isProp(venue);
  if (filter === "Hyperliquid") return venue === "hl";
  return filter === "All" || venue === "ownit";
}

export interface OpenRisk {
  usd: number;
  /** Each trade counts as 1R, whatever its size and on however many accounts. */
  r: number;
  /** Markets whose risk is in neither figure as it is not known; `bare`: there is no stop at all. */
  out: { market: string; bare: boolean }[];
}
export interface OpenPnl {
  usd: number;
  r: number;
  /** Markets with no price now: in neither figure. */
  out: string[];
  /** Markets that are in the dollars alone, as what they were sent to risk is not known. */
  noR: string[];
}
type Held = Place & { market: string; venue?: Venue; unit?: number; places?: Held[] };

/** What a place was sent to risk: its 1R. Where only its result in R is told, that says it. */
const unitOf = (p: Held) => p.unit ?? p.initialRisk ?? (p.pnl && p.r ? p.pnl / p.r : undefined);

/** The row with its result as closing it at the price now would leave it: the fee of closing is taken off. */
export function closedNow<T extends Held & { fee?: number; multiplier?: number }>(p: T): T {
  if (p.pnl == null || !p.fee || !p.mark || !p.size) return p;
  const pnl = p.pnl - p.mark * p.size * (p.multiplier ?? 1) * p.fee;
  const unit = unitOf(p);
  return { ...p, pnl, r: p.r == null || !unit ? p.r : pnl / unit };
}

const placesOf = (row: Held, money: Money) => (row.places ?? [row]).filter((p) => p.venue !== "test" && isProp(p.venue) === (money === "prop"));
/** Several trades can share one position: they were sent to risk 1R each. */
const tradesIn = (places: Held[]) => Math.max(1, ...places.map((p) => p.refs?.length ?? 1));

/** `rows`: the open trades, one that is on several accounts once. */
export function openRisk(rows: Held[], money: Money): OpenRisk {
  const sum: OpenRisk = { usd: 0, r: 0, out: [] };
  for (const row of rows) {
    const places = placesOf(row, money);
    let usd = 0;
    let unit = 0;
    for (const p of places) {
      const risk = riskOf(p);
      if (risk == null) {
        const bare = unguarded(p);
        const was = sum.out.find((x) => x.market === row.market);
        if (!was) sum.out.push({ market: row.market, bare });
        else was.bare ||= bare;
        continue;
      }
      // What a stop keeps is no risk, and is not set against another trade's.
      const loses = Math.max(0, risk);
      usd += loses;
      // The stop it was got into with is not known: the one it has is taken for it.
      unit += unitOf(p) || loses;
    }
    sum.usd += usd;
    sum.r += unit > 0 ? (usd / unit) * tradesIn(places) : 0;
  }
  return sum;
}

export function openPnl(rows: Held[], money: Money): OpenPnl {
  const sum: OpenPnl = { usd: 0, r: 0, out: [], noR: [] };
  const add = (list: string[], market: string) => list.includes(market) || list.push(market);
  for (const row of rows) {
    const places = placesOf(row, money);
    let made = 0;
    let unit = 0;
    for (const p of places) {
      if (p.pnl == null) {
        add(sum.out, row.market);
        continue;
      }
      sum.usd += p.pnl;
      const one = unitOf(p);
      if (!one) {
        add(sum.noR, row.market);
        continue;
      }
      made += p.pnl;
      unit += one;
    }
    sum.r += unit > 0 ? (made / unit) * tradesIn(places) : 0;
  }
  return sum;
}
