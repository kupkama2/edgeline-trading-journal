import { fmtMoney, fmtR } from "@shared/metrics";
import type { StopBasis } from "@/components/chart-levels";

// Gross on the remaining size, excluding fees, slippage and already booked exits.
export function stopTitle(price: number, basis?: StopBasis) {
  if (!basis || !Number.isFinite(price) || !(basis.entry > 0) || !(basis.size > 0)) return "SL";
  const delta = (price - basis.entry) * (basis.long ? 1 : -1);
  const unit = basis.stop ? Math.abs(basis.entry - basis.stop) : 0;
  return "SL · est. " + fmtMoney(delta * basis.size) + (unit ? " · " + fmtR(delta / unit,1) : "");
}
