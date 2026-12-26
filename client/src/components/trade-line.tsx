import type { ReactNode } from "react";
import { SymbolIcon } from "@/components/symbol-icon";

export const tradeGrid = "grid w-full grid-cols-[minmax(0,1.65fr)_1fr_1fr] items-center gap-1 px-2 text-right sm:grid-cols-[minmax(0,1.4fr)_2fr_1fr_.85fr] sm:px-5";
export const tradeButton = tradeGrid + " trade-line py-2 text-xs tabular-nums hover:bg-secondary/50 sm:text-sm";

// Mobile keeps both figures aligned and gives the range a full line below them.
export function TradeLine({ symbol, side, source, range, amount, result }: {
  symbol: string;
  side?: string | null;
  source: ReactNode;
  range?: ReactNode;
  amount: ReactNode;
  result: ReactNode;
}) {
  return <>
    <span className="flex min-w-0 items-center gap-1 text-left">
      <SymbolIcon symbol={symbol} size={24} />
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-x-2">
          <b className="truncate">{symbol}</b>
          {side && <span className={`text-xs capitalize ${side === "long" ? "text-gain" : side === "short" ? "text-loss" : ""}`}>{side}</span>}
        </span>
        <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">{source}</span>
      </span>
    </span>
    <span className="min-w-0 max-sm:order-last max-sm:col-span-full">{range}</span>
    <span>{amount}</span>
    <span>{result}</span>
  </>;
}
