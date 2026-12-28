/** The order of Home's lists: by what the reader picked, or as they come. */
import type { Row } from "./home-trade";
import { COACHES_HL } from "./coach-rows";
import { riskOf, unguarded } from "./one-trade";
import { OWNIT } from "./ownit-rows";

export type SortBy = "market" | "size" | "risk" | "pnl" | "entry" | "account" | "opened";
export type Sort = { by: SortBy; desc: boolean };
type Sorted = Row & { opened?: number; places?: Sorted[] };

/** Words from A, what is near its entry first, figures from the biggest. */
export const startsDesc = (by: SortBy) => by !== "market" && by !== "account" && by !== "entry";
/** Picked once it starts its own way round, picked again it turns. */
export const nextSort = (was: Sort | null, by: SortBy): Sort => ({ by, desc: was?.by === by ? !was.desc : startsDesc(by) });
export function readSort(kept: string | null, allowed: readonly SortBy[]): Sort | null {
  try {
    const s = JSON.parse(kept ?? "null");
    return s && allowed.includes(s.by) && typeof s.desc === "boolean" ? { by: s.by, desc: s.desc } : null;
  } catch {
    return null;
  }
}

/** The account as the row names it: the owner's own ones are all "Personal". */
export const accountOf = (r: Row): string =>
  r.places || r.source.startsWith("Propr") || r.source === COACHES_HL || r.source === OWNIT ? r.source : r.source.endsWith("Testnet") ? "Testnet" : "Personal";

/** What the trade is worth in dollars at its entry, on all its accounts and with all its orders. */
export function valueOf(r: Row): number | null {
  const parts = r.places ?? r.entries;
  if (parts?.length) {
    const all = parts.map(valueOf);
    return all.every((v) => v != null) ? all.reduce<number>((n, v) => n + v!, 0) : null;
  }
  return r.price && r.size ? Math.abs(r.price * r.size) * (r.multiplier ?? 1) : null;
}

function figure(r: Sorted, by: SortBy, partial: boolean): number | string | null {
  if (by === "market") return r.market;
  if (by === "account") return accountOf(r);
  if (by === "size") return valueOf(r);
  if (by === "pnl") return r.pnl ?? null;
  if (by === "entry") return r.mark && r.price ? Math.abs(r.price - r.mark) / r.mark : null;
  if (by === "opened") {
    const at = (r.places ?? [r]).flatMap((p) => (p.opened ? [p.opened] : []));
    return at.length ? Math.min(...at) : null;
  }
  // Without a stop there is no end to it.
  return riskOf(r) ?? (!partial && unguarded(r) ? Infinity : null);
}

/** A copy in the order picked. What has no figure to compare comes last either way, and equals stay as they came. */
export function sortRows<T extends Row>(rows: T[], sort: Sort | null, partial = false): T[] {
  if (!sort) return rows;
  const at = new Map(rows.map((r) => [r, figure(r, sort.by, partial)]));
  return [...rows].sort((a, b) => {
    const x = at.get(a)!, y = at.get(b)!;
    if (x == null || y == null) return (x == null ? 1 : 0) - (y == null ? 1 : 0);
    if (x === y) return 0;
    const n = typeof x === "string" ? x.localeCompare(String(y)) : x < (y as number) ? -1 : 1;
    return sort.desc ? -n : n;
  });
}

/** The rows in an order kept from before; one that is new comes after them. */
export function inOrder<T extends { key: string }>(rows: T[], keys: string[]): T[] {
  const at = new Map(keys.map((k, i) => [k, i]));
  return [...rows].sort((a, b) => (at.get(a.key) ?? keys.length) - (at.get(b.key) ?? keys.length));
}
