/**
 * A pair trade's figures, as one line: the legs' P&L summed, with what the bigger leg holds beyond the pair
 * (pair-split.ts) taken out and shown as a trade of its own. Its P&L and risk are split by value: the own share
 * of the leg's value carries the same share of its P&L and of its risk, so its R is the leg's.
 *
 * Pure: the Today page, the journal and the trade page read the same numbers.
 */
import { computeMetrics } from "./metrics";
import { pairSplit, type PairLeg } from "./pair-split";

/** A list with each pair's legs folded into one entry where its first leg stood. A leg alone in the list stays a trade. */
export type Folded<T> = { kind: "trade"; t: T } | { kind: "pair"; pairId: string; legs: T[] };

export function foldPairs<T extends { pairId?: string | null }>(rows: T[]): Folded<T>[] {
  const count = new Map<string, number>();
  for (const t of rows) if (t.pairId) count.set(t.pairId, (count.get(t.pairId) ?? 0) + 1);
  const out: Folded<T>[] = [];
  const at = new Map<string, number>();
  for (const t of rows) {
    const key = t.pairId;
    if (!key || (count.get(key) ?? 0) < 2) {
      out.push({ kind: "trade", t });
      continue;
    }
    const i = at.get(key);
    if (i != null) (out[i] as { legs: T[] }).legs.push(t);
    else {
      at.set(key, out.length);
      out.push({ kind: "pair", pairId: key, legs: [t] });
    }
  }
  return out;
}

export interface PairResult {
  /** The value hedged on each side. */
  hedged: number;
  /** The pair's P&L: every leg's, less the own part. Null when a leg could not be priced. */
  pnl: number | null;
  /** The pair's risk, summed the same way; null when a leg's risk is unknown. */
  risk: number | null;
  r: number | null;
  /** The bigger leg's part beyond the pair, with its share of the leg's P&L and risk. */
  own: { id: number; share: number; usd: number; pnl: number | null; risk: number | null; r: number | null } | null;
}

export function pairResult<T extends PairLeg>(legs: T[], pnlOf: (t: T) => number | null | undefined, riskOf?: (t: T) => number | null | undefined): PairResult {
  const split = pairSplit(legs);
  const ownId = split.own?.id;
  const share = split.own?.share ?? 0;
  const inPair = (t: T) => (t.id === ownId ? 1 - share : 1);
  const pnls = legs.map((t) => pnlOf(t));
  const risks = legs.map((t) => (riskOf ? riskOf(t) : null));
  const priced = pnls.every((p) => p != null && Number.isFinite(p));
  const risked = !!riskOf && risks.every((r) => r != null && r > 0);
  const pnl = priced ? legs.reduce((a, t, i) => a + (pnls[i] as number) * inPair(t), 0) : null;
  const risk = risked ? legs.reduce((a, t, i) => a + (risks[i] as number) * inPair(t), 0) : null;
  let own: PairResult["own"] = null;
  if (split.own) {
    const i = legs.findIndex((t) => t.id === ownId);
    const p = pnls[i];
    const k = risks[i];
    const oPnl = p != null && Number.isFinite(p) ? p * share : null;
    const oRisk = k != null && k > 0 ? k * share : null;
    own = { id: split.own.id, share, usd: split.own.usd, pnl: oPnl, risk: oRisk, r: oPnl != null && oRisk ? oPnl / oRisk : null };
  }
  return { hedged: split.hedged, pnl, risk, r: pnl != null && risk ? pnl / risk : null, own };
}

/** The pair's name: the long side, then the short side, a long basket shortened to its first and how many more. */
export function pairNames<T extends { symbol: string; direction: string }>(legs: T[]): { longs: string; shorts: string } {
  const names = (l: T[]) => (l.length > 2 ? `${l[0].symbol} +${l.length - 1}` : l.map((x) => x.symbol).join(" "));
  return { longs: names(legs.filter((l) => l.direction === "long")), shorts: names(legs.filter((l) => l.direction !== "long")) };
}

/** The leg a pair line opens: the first long that is not the own part, else the first leg that is not. */
export function pairLead<T extends { id: number; direction: string }>(legs: T[], ownId?: number | null): T {
  const rest = legs.filter((l) => l.id !== ownId);
  return rest.find((l) => l.direction === "long") ?? rest[0] ?? legs[0];
}

/**
 * The trades as the statistics count them: a pair whose legs have all settled is one trade, its result the legs'
 * net P&L summed over their risk summed (a result-only trade, so every statistic reads it the same way). A pair
 * with a leg still running, or a leg alone, is left as it is. The one trade takes the lead leg's id and its
 * tags, from the first leg's entry to the last leg's exit.
 */
export function onePerPair<T extends { id: number; pairId?: string | null; direction: string; symbol: string; size: number | null; entryPrice: number | null; entryTime: string; exitTime?: string | null; status: string }>(
  rows: T[],
  pnlOf: (t: T) => number | null | undefined,
  riskOf: (t: T) => number | null | undefined,
): T[] {
  const legs = new Map<string, T[]>();
  for (const t of rows) if (t.pairId) legs.set(t.pairId, [...(legs.get(t.pairId) ?? []), t]);
  const out: T[] = [];
  const done = new Set<string>();
  for (const t of rows) {
    const key = t.pairId;
    const group = key ? legs.get(key)! : null;
    const settled = !!group && group.length > 1 && group.every((l) => l.status === "closed" && l.exitTime && pnlOf(l) != null);
    if (!settled) {
      out.push(t);
      continue;
    }
    if (done.has(key!)) continue;
    done.add(key!);
    const lead = pairLead(group!);
    const pnl = group!.reduce((a, l) => a + (pnlOf(l) as number), 0);
    const risks = group!.map(riskOf);
    const risk = risks.every((r) => r != null && r > 0) ? risks.reduce<number>((a, r) => a + (r as number), 0) : null;
    const first = group!.reduce<string>((a, l) => (l.entryTime < a ? l.entryTime : a), lead.entryTime);
    const last = group!.reduce<string>((a, l) => ((l.exitTime ?? "") > a ? (l.exitTime as string) : a), lead.exitTime ?? "");
    const names = pairNames(group!);
    out.push({
      ...lead,
      symbol: `${names.longs} / ${names.shorts}`,
      entryTime: first,
      exitTime: last,
      // A result-only trade: its P&L and risk are the pair's, not one leg's prices.
      scalp: true,
      netPnl: pnl,
      riskAmount: risk,
      netMfe: null,
      netMae: null,
      fills: [],
    } as T);
  }
  return out;
}

/** Any trades, pairs counted once, by the same arithmetic as every other figure: for the client and the server. */
export function statTradesOf<T extends Parameters<typeof computeMetrics>[0] & { id: number; pairId?: string | null; symbol: string; entryTime: string; status: string }>(trades: T[]): T[] {
  if (!trades.some((t) => t.pairId)) return trades;
  return onePerPair(
    trades as never[],
    (t: T) => computeMetrics(t).actualPnL,
    (t: T) => {
      const r = computeMetrics(t).riskDollars;
      return r > 0 ? r : null;
    },
  ) as unknown as T[];
}
