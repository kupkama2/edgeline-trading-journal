/** The other markets' pair trades, for the Terminal's trades card. */
import { SymbolIcon } from "@/components/symbol-icon";
import type { TradeWithTags } from "@shared/schema";
import { levelInstruments } from "@shared/terminal-levels";
import { useHlSymbols } from "@/lib/terminal";
import { pairSplit } from "@shared/pair-split";
import { fmtMoneyShort } from "@shared/metrics";

/** The open pairs with no leg on this market: each is one line, where its legs would be a trade a line. */
export function pairsElsewhere(journal: TradeWithTags[], names: string[]): TradeWithTags[][] {
  const here = new Set(names.map((n) => n.toUpperCase()));
  const pairs = new Map<string, TradeWithTags[]>();
  for (const t of journal) {
    const key = (t as any).pairId as string | null | undefined;
    if (key && t.status === "open" && !t.paper) pairs.set(key, [...(pairs.get(key) ?? []), t]);
  }
  return Array.from(pairs.values()).filter((legs) => legs.length > 1 && !legs.some((t) => here.has(t.symbol.toUpperCase())));
}

/** Pairs, one line each. A line opens its market's chart. */
export function PairLines({ pairs, onOpen }: { pairs: TradeWithTags[][]; onOpen: (market: string) => void }) {
  const { data: hlNames = [] } = useHlSymbols(true);
  /** The chart a journal symbol opens on: its Hyperliquid market where there is one (a builder book's by its name), else the symbol. */
  const marketOf = (t: TradeWithTags) => {
    const sym = t.symbol.toUpperCase();
    return hlNames.find((n) => n.toUpperCase() === sym) ?? hlNames.find((n) => levelInstruments("hyperliquid", n).includes(sym)) ?? sym;
  };
  return (
    <>
      {pairs.map((legs) => {
        const first = legs[0];
        const longs = legs.filter((l) => l.direction === "long");
        const shorts = legs.filter((l) => l.direction !== "long");
        const names = (l: TradeWithTags[]) => (l.length > 2 ? `${l[0].symbol} +${l.length - 1}` : l.map((x) => x.symbol).join(" "));
        const lead = longs[0] ?? first;
        const split = pairSplit(legs);
        // A value, not a gain: no sign.
        const usd = (v: number) => fmtMoneyShort(v).replace(/^\+/, "");
        const own = split.own ? legs.find((l) => l.id === split.own!.id) : null;
        const ownLong = own?.direction === "long";
        return [
          <button
            key={`pair-${first.id}`}
            type="button"
            onClick={() => onOpen(marketOf(lead))}
            title={legs.map((l) => `${l.symbol} ${l.direction}`).join(" · ")}
            className="grid w-full grid-cols-[6px_64px_44px_minmax(0,1fr)_auto] items-center gap-2 px-3 py-1 text-left font-mono transition-colors hover:bg-secondary/60"
            data-testid={`other-market-pair-${first.id}`}
          >
            <span className="h-3.5 w-1.5 rounded-sm bg-purple-500" />
            <span className="truncate">{names(longs)}</span>
            <span className="text-purple-400">pair</span>
            <span className="truncate">{names(shorts)}</span>
            <span className="text-muted-foreground">{usd(split.hedged)}</span>
          </button>,
          // What the bigger leg holds beyond the pair: a trade of its own.
          own && split.own && (
            <button
              key={`pair-own-${own.id}`}
              type="button"
              onClick={() => onOpen(marketOf(own))}
              title={`${own.symbol}: beyond the pair`}
              className="grid w-full grid-cols-[6px_64px_44px_minmax(0,1fr)_auto] items-center gap-2 px-3 py-1 text-left font-mono transition-colors hover:bg-secondary/60"
              data-testid={`other-market-pair-own-${own.id}`}
            >
              <span className={`h-3.5 w-1.5 rounded-sm ${ownLong ? "bg-gain" : "bg-loss"}`} />
              <span className="truncate"><SymbolIcon symbol={own.symbol} size={14} />{own.symbol}</span>
              <span className={ownLong ? "text-gain" : "text-loss"}>{own.direction}</span>
              <span className="truncate">{own.entryPrice}</span>
              <span className="text-muted-foreground">{usd(split.own.usd)}</span>
            </button>
          ),
        ];
      })}
    </>
  );
}
