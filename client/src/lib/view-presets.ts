import * as z from "zod";
import { ASSET_CLASSES } from "@shared/sectors";
import { TIMEFRAMES, CHART_SPANS } from "@shared/screener";
import { baseOf } from "./timeframes";

const symbol = z.string().min(1).max(64).regex(/^[\w.:-]+$/);
export const marketTab = z.object({
  pair: z.object({ key: z.string().regex(/^(binance|hyperliquid|sheet)\/[\w.:-]{1,64}$/), name: z.string().trim().max(28) }).optional(),
  symbol, feed: z.enum(["binance", "hyperliquid", "sheet"]),
  interval: z.string().max(12).refine(tf => !!baseOf(tf)),
});

// Explicit allowlists keep order tickets and account state out of snapshots.
export const workspace = z.object({
  active: marketTab,
  tabs: z.array(marketTab).max(12),
  indicators: z.record(z.string(), z.boolean()),
});
export const comparison = z.object({
  tf: z.enum(TIMEFRAMES), span: z.enum(["auto", ...CHART_SPANS.map(s => s.id)]),
  filter: z.enum(["all", "candidates", "fast", "weakest", "diverging"]),
  search: z.string().max(120), sector: z.string().max(120).nullable(),
  universe: z.enum(["all", ...ASSET_CLASSES]),
  portfolio: z.enum(["sigil", "astekz"]).nullable(),
  coins: z.array(symbol).max(100),
});

export function readViews<T>(key: string, schema: z.ZodType<T>) {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(rows)) return [];
    const item = z.object({ name: z.string().trim().min(1).max(40), value: schema });
    return rows.flatMap(row => {
      const result = item.safeParse(row);
      return result.success ? [result.data] : [];
    });
  } catch {
    return [];
  }
}
