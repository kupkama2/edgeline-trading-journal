/**
 * Every trade that runs or waits, on every market, one line each: this market's positions first, then its
 * orders, then positions elsewhere, then orders waiting elsewhere. A line on another market opens its chart.
 * "This market" narrows the list to the chart's own. Shown in the full-screen drawer.
 */
import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import type { TradeWithTags } from "@shared/schema";
import { levelInstruments } from "@shared/terminal-levels";
import { useAllTrades } from "@/lib/data";
import { useHlSymbols } from "@/lib/terminal";
import { scopedKey } from "@/lib/scoped-storage";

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

export function AllOpen({ symbol, names }: { symbol: string; names: string[] }) {
  const [, navigate] = useLocation();
  const journal = useAllTrades().data;
  const { data: hlNames = [] } = useHlSymbols(true);
  const [scope, setScope] = useState<"here" | "all">(() => {
    try {
      return localStorage.getItem(scopedKey(SCOPE_KEY)) === "here" ? "here" : "all";
    } catch {
      return "all";
    }
  });
  const pick = (s: "here" | "all") => {
    setScope(s);
    try {
      localStorage.setItem(scopedKey(SCOPE_KEY), s);
    } catch {
      /* remembered only where storage works */
    }
  };
  const here = useMemo(() => new Set(names.map((n) => n.toUpperCase())), [names]);
  const isHere = (t: TradeWithTags) => here.has(t.symbol.toUpperCase());
  const rows = useMemo(() => {
    const live = (journal ?? []).filter((t) => (t.status === "open" || t.status === "pending") && !t.paper);
    return sortOpen(scope === "here" ? live.filter(isHere) : live, isHere);
  }, [journal, scope, here]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The chart a journal symbol opens on: its Hyperliquid market where there is one (a builder book's by its name), else the symbol. */
  const marketOf = (t: TradeWithTags) => {
    const sym = t.symbol.toUpperCase();
    return hlNames.find((n) => n.toUpperCase() === sym) ?? hlNames.find((n) => levelInstruments("hyperliquid", n).includes(sym)) ?? sym;
  };
  return (
    <div className="min-w-0 bg-card text-[12px]" data-testid="all-open">
      <div className="flex items-center gap-3 border-b border-border/40 px-3 py-1.5 font-medium">
        {(["here", "all"] as const).map((s) => (
          <button key={s} type="button" onClick={() => pick(s)} aria-pressed={scope === s} className={`transition-colors ${scope === s ? "text-foreground" : "text-muted-foreground hover:text-foreground"}`} data-testid={`all-open-${s}`}>
            {s === "here" ? symbol : "All"}
          </button>
        ))}
      </div>
      {rows.length === 0 ? (
        <p className="px-3 py-2 text-muted-foreground">Nothing on.</p>
      ) : (
        <div className="py-1">
          {rows.map((t) => {
            const at = isHere(t);
            const long = t.direction === "long";
            return (
              <button
                key={t.id}
                type="button"
                disabled={at}
                onClick={() => navigate(`/terminal/${encodeURIComponent(marketOf(t))}`)}
                title={at ? undefined : `Open ${marketOf(t)}`}
                className={`grid w-full grid-cols-[6px_64px_44px_minmax(0,1fr)_auto] items-center gap-2 px-3 py-1 text-left font-mono transition-colors ${at ? "cursor-default" : "hover:bg-secondary/60"}`}
                data-testid={`all-open-row-${t.id}`}
              >
                {/* Filled: a position on; hollow: an order waiting. */}
                <span className={`h-3.5 w-1.5 rounded-sm border ${long ? "border-gain" : "border-loss"} ${t.status === "open" ? (long ? "bg-gain" : "bg-loss") : ""}`} />
                <span className={`truncate ${at ? "font-semibold" : ""}`}>{t.symbol}</span>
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
