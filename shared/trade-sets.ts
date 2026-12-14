/**
 * Limits placed together as one trade (trades.setId): a ladder across a zone, sent in one click. Waiting, a set is
 * one item: its limits' size added up, its entry the size-weighted average, its risk the sum. A waiting trade
 * without a set is a set of one.
 */
import type { Trade } from "./schema";
import { positionQty } from "./metrics";

type Waiting = Pick<Trade, "id" | "status" | "entryPrice" | "initialStop" | "size" | "pointValue"> & { setId?: string | null };

export interface WaitingSet<T> {
  /** The set's key: its setId, or the trade's own id when it has none. */
  key: string;
  /** Its limits, nearest the price first when a price is given, else as listed. */
  trades: T[];
  /** Size-weighted average entry. */
  entry: number;
  /** Dollars lost at the stop if every limit fills; null when one has no stop. */
  risk: number | null;
}

export const setKey = (t: { id: number; setId?: string | null }): string => t.setId ?? `t${t.id}`;

/** The waiting trades gathered into their sets, in the order each set's first limit is listed. */
export function waitingSets<T extends Waiting>(trades: T[]): WaitingSet<T>[] {
  const by = new Map<string, T[]>();
  for (const t of trades) {
    if (t.status !== "pending") continue;
    const k = setKey(t);
    by.set(k, [...(by.get(k) ?? []), t]);
  }
  return Array.from(by, ([key, list]) => {
    const qty = list.map((t) => positionQty(t as unknown as Trade));
    const units = qty.reduce((a, q) => a + q, 0);
    const entry = units > 0 ? list.reduce((a, t, i) => a + t.entryPrice * qty[i], 0) / units : list[0].entryPrice;
    const risks = list.map((t, i) => (t.initialStop != null ? Math.abs(t.entryPrice - t.initialStop) * qty[i] * (t.pointValue ?? 1) : null));
    const risk = risks.some((r) => r == null) ? null : risks.reduce((a: number, r) => a + (r as number), 0);
    return { key, trades: list, entry, risk };
  });
}
