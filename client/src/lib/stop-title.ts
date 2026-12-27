import { positionLedger } from "@shared/fills";
import { fmtMoney, fmtR } from "@shared/metrics";
import type { TradeWithTags } from "@shared/schema";
import type { StopBasis } from "@/components/chart-levels";

/**
 * What a trade's stop is worked out from: its average entry and what is still on. None while it waits on Hyperliquid:
 * a stop moved there re-sizes the order to the same risk, so the size now says nothing of the loss at the new stop.
 */
export function openBasis(t: TradeWithTags): StopBasis | undefined {
  if (t.status !== "open") return undefined;
  const { avgEntry, openQty } = positionLedger(t);
  return { entry: avgEntry, stop: t.initialStop, size: openQty * (t.pointValue ?? 1), long: t.direction === "long" };
}

/** The label of a stop being dragged. Before costs, on what is still on, without what was booked. */
export function stopTitle(price: number, basis?: StopBasis, rOnly = false) {
  if (!basis || !Number.isFinite(price) || !(basis.entry > 0) || !(basis.size > 0)) return "SL";
  const delta = (price - basis.entry) * (basis.long ? 1 : -1);
  const unit = basis.stop ? Math.abs(basis.entry - basis.stop) : 0;
  return ["SL", !rOnly && "est. " + fmtMoney(delta * basis.size), unit > 0 && fmtR(delta / unit, 1)].filter(Boolean).join(" · ");
}
