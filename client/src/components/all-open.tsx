/**
 * The other markets' trades, for the Terminal's trades card: what runs or waits elsewhere, a click from its chart.
 */
import { SymbolIcon } from "@/components/symbol-icon";
import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useLocation } from "wouter";
import type { TradeWithTags } from "@shared/schema";
import { levelInstruments } from "@shared/terminal-levels";
import { useAllTrades } from "@/lib/data";
import { useHlSymbols } from "@/lib/terminal";
import { scopedKey } from "@/lib/scoped-storage";
import { pairSplit } from "@shared/pair-split";
import { fmtMoneyShort } from "@shared/metrics";

const SCOPE_KEY = "edgeline.terminal.all-open-scope.v1";

/** Which group a trade falls in: 0 this market running, 1 this market waiting, 2 elsewhere running, 3 elsewhere waiting. */
export function openRank(t: Pick<TradeWithTags, "status">, here: boolean): number {
  return (here ? 0 : 2) + (t.status === "open" ? 0 : 1);
}

/** The order the list is in: by group, then the newest first. */
export function sortOpen<T extends Pick<TradeWithTags, "status" | "entryTime">>(rows: T[], isHere: (t: T) => boolean): T[] {
  return rows
    .map((t) => ({ t, r: openRank(t, isHere(t)) }))
    .sort((a, b) => a.r - b.r || b.t.entryTime.localeCompare(a.t.entryTime))
    .map((x) => x.t);
}

/**
 * Every other market's trades that run or wait, one line each: positions first, then orders waiting. A line opens
 * its market's chart. The header folds the list, remembered.
 */
export function OtherMarkets({ names }: { names: string[] }) {
  const [, navigate] = useLocation();
  const journal = useAllTrades().data;
  const { data: hlNames = [] } = useHlSymbols(true);
  const [shown, setShown] = useState(() => {
    try {
      return localStorage.getItem(scopedKey(SCOPE_KEY)) !== "here";
    } catch {
      return true;
    }
  });
  const toggle = () => {
    setShown(!shown);
    try {
      localStorage.setItem(scopedKey(SCOPE_KEY), shown ? "here" : "all");
    } catch {
      /* remembered only where storage works */
    }
  };
  const here = useMemo(() => new Set(names.map((n) => n.toUpperCase())), [names]);
  const rows = useMemo(
    () => sortOpen((journal ?? []).filter((t) => (t.status === "open" || t.status === "pending") && !t.paper && !here.has(t.symbol.toUpperCase())), () => false),
    [journal, here],
  );
  /** The chart a journal symbol opens on: its Hyperliquid market where there is one (a builder book's by its name), else the symbol. */
  const marketOf = (t: TradeWithTags) => {
    const sym = t.symbol.toUpperCase();
    return hlNames.find((n) => n.toUpperCase() === sym) ?? hlNames.find((n) => levelInstruments("hyperliquid", n).includes(sym)) ?? sym;
  };
  /** A pair's legs are one line: the first leg stands for it and carries the rest. */
  const lines = useMemo(() => {
    const out: { t: TradeWithTags; legs: TradeWithTags[] }[] = [];
    const at = new Map<string, number>();
    for (const t of rows) {
      const key = (t as any).pairId as string | null | undefined;
      if (key && t.status === "open") {
        const i = at.get(key);
        if (i != null) {
          out[i].legs.push(t);
          continue;
        }
        at.set(key, out.length);
      }
      out.push({ t, legs: [t] });
    }
    return out;
  }, [rows]);
  if (!rows.length) return null;
  return (
    <div className="border-t border-border/60 text-[12px]" data-testid="other-markets">
      <button type="button" onClick={toggle} aria-expanded={shown} className="flex w-full items-center gap-2 px-3 py-1.5 text-left font-medium text-muted-foreground hover:text-foreground" data-testid="other-markets-toggle">
        Other markets <span>{rows.length}</span>
        <ChevronDown className={`ml-auto h-3.5 w-3.5 transition-transform ${shown ? "" : "-rotate-90"}`} />
      </button>
      {shown && (
        <div className="pb-1">
          {lines.map(({ t: first, legs }) => {
            if (legs.length > 1) {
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
                  onClick={() => navigate(`/terminal/${encodeURIComponent(marketOf(lead))}`)}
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
                    onClick={() => navigate(`/terminal/${encodeURIComponent(marketOf(own))}`)}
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
            }
            const t = first;
            const long = t.direction === "long";
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => navigate(`/terminal/${encodeURIComponent(marketOf(t))}`)}
                title={`Open ${marketOf(t)}`}
                className="grid w-full grid-cols-[6px_64px_44px_minmax(0,1fr)_auto] items-center gap-2 px-3 py-1 text-left font-mono transition-colors hover:bg-secondary/60"
                data-testid={`other-market-${t.id}`}
              >
                {/* Filled: a position on; hollow: an order waiting. */}
                <span className={`h-3.5 w-1.5 rounded-sm border ${long ? "border-gain" : "border-loss"} ${t.status === "open" ? (long ? "bg-gain" : "bg-loss") : ""}`} />
                <span className="truncate"><SymbolIcon symbol={t.symbol} size={14} />{t.symbol}</span>
                <span className={long ? "text-gain" : "text-loss"}>{t.direction}</span>
                <span className="truncate">{t.entryPrice}</span>
                <span className="text-muted-foreground">{t.status === "open" ? "on" : "waiting"}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
