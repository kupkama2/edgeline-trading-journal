/**
 * The trades as the statistics count them: a settled pair trade is one trade (shared/pair-pnl.ts), so a long
 * against eight shorts is one win or one loss, not nine. Lists keep the legs; only the figures use this.
 */
import { useMemo } from "react";
import type { TradeWithTags } from "@shared/schema";
import { statTradesOf } from "@shared/pair-pnl";
import { useTrades } from "@/lib/data";

export const statTrades = <T extends TradeWithTags>(trades: T[]): T[] => statTradesOf(trades);

/** The chapter's trades, pairs counted once. */
export function useStatTrades() {
  const q = useTrades();
  const data = useMemo(() => (q.data ? statTrades(q.data) : q.data), [q.data]);
  return { ...q, data } as typeof q;
}
