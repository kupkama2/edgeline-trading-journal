/**
 * One of the lighter charts beside the terminal's main one: its own market and timeframe (or the main chart's
 * market, linked), with the coaches' levels and the drawings of that market. No order lines, no indicators.
 *
 * Its bars come from the same cache as any other chart of that market and timeframe, so a pane showing what the
 * main chart shows asks the server for nothing more; the forming bar comes straight from the venue's stream.
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link2 } from "lucide-react";
import { ErrorBoundary } from "@/components/error-boundary";
import { SymbolPicker } from "@/components/symbol-picker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { fetchTerminalPage, sheetFeed, useHlSymbols, useLiveKlines, useTerminalCandles, type Feed } from "@/lib/terminal";
import { baseOf, foldBars, tfMs } from "@/lib/timeframes";
import { usePriceAlertsOnChart } from "@/components/price-alerts";
import { useCoachLevels } from "@/lib/coach-levels";
import type { PaneSetup } from "@/lib/chart-layout";
import type { ContextLevel } from "@shared/terminal-levels";
import type { TradeWithTags } from "@shared/schema";

const Candles = lazy(() => import("@/components/trade-chart").then((m) => ({ default: m.Candles })));
const NO_LEVELS: never[] = [];

/** Where a pane's bars come from: the main chart's market when linked, else the picked one as the Call Sheet reads it. */
export function usePaneMarket(pane: PaneSetup, main: { charted: string | null; feed: Feed }): { charted: string | null; feed: Feed } {
  const hl = useHlSymbols(!pane.link);
  return useMemo(() => {
    if (pane.link) return main;
    const r = sheetFeed(pane.symbol, hl.data, !hl.isFetched);
    return r ? { charted: r.symbol, feed: r.feed } : { charted: null, feed: "binance" };
  }, [pane.link, pane.symbol, main, hl.data, !hl.isFetched]);
}

export function ChartPane({
  pane,
  onChange,
  main,
  tfs,
  trades,
  height,
  link,
  comparison,
  index,
}: {
  pane: PaneSetup;
  onChange: (p: PaneSetup) => void;
  main: { charted: string | null; feed: Feed };
  /** The timeframes to pick from: the ones shown on the main chart's bar. */
  tfs: string[];
  trades: TradeWithTags[];
  height: number;
  /** The crosshair group shared with the main chart. */
  link: string;
  comparison?: { symbol: string; feed: Feed };
  index: number;
}) {
  // Paired tabs already resolved their venue. Resolving BTCUSDT as a new ticker would append USDT twice.
  const resolved = usePaneMarket(pane, main);
  const { charted, feed } = comparison ? { charted: comparison.symbol, feed: comparison.feed } : resolved;
  const baseTf = baseOf(pane.tf) ?? "15m";
  const fold = baseTf === pane.tf ? null : tfMs(pane.tf);
  const q = useTerminalCandles(charted, baseTf, feed);
  const { candles } = useLiveKlines(charted, baseTf, q.data?.candles ?? [], feed, q.isPlaceholderData, fold);
  const last = candles.length ? candles[candles.length - 1].c : null;
  const coach = useCoachLevels(charted, last, feed);

  // Its market's price alerts, set and removed from its own right-click menu.
  const [alertLines, setAlertLines] = useState<ContextLevel[]>([]);
  const alerts = usePriceAlertsOnChart(charted, feed, last, setAlertLines);
  const context = useMemo(() => [...coach.levels, ...alertLines], [coach.levels, alertLines]);

  // The field is typed into freely; the pane changes market on a pick, on Enter, or when the field is left.
  const [draft, setDraft] = useState(pane.symbol);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => setDraft(pane.symbol), [pane.symbol]);
  const leaving = useRef<number>();
  useEffect(() => () => window.clearTimeout(leaving.current), []);
  const commit = (v = draftRef.current) => {
    const s = v.trim().toUpperCase();
    if (s && s !== pane.symbol) onChange({ ...pane, symbol: s });
  };

  return (
    <div className="flex min-w-0 flex-col" data-testid={`terminal-pane-${index}`}>
      <div className="flex items-center gap-1 px-1 pb-1">
        {comparison || pane.link ? (
          <span className="w-28 truncate px-1 text-[12px] font-semibold" data-testid={`terminal-pane-symbol-${index}`}>
            {charted ?? "—"}
          </span>
        ) : (
          <form
            className="w-28"
            onSubmit={(e) => {
              e.preventDefault();
              commit();
            }}
          >
            <SymbolPicker
              value={draft}
              trades={trades}
              venue={feed === "hyperliquid" ? "hyperliquid" : "binance"}
              onChange={(v) => {
                // A pick from the list replaces the field at once: taken straight away.
                const jump = Math.abs(v.length - draftRef.current.length) > 1;
                setDraft(v);
                if (jump) commit(v);
              }}
              onBlur={() => { leaving.current = window.setTimeout(() => commit(), 200); }}
              className="h-6 border-0 bg-transparent px-1 text-[12px] font-semibold uppercase shadow-none focus-visible:ring-0"
              testId={`terminal-pane-symbol-${index}`}
            />
          </form>
        )}
        <Select value={pane.tf} onValueChange={(tf) => onChange({ ...pane, tf })}>
          <SelectTrigger className="h-6 w-16 border-0 bg-transparent px-1 font-mono text-[12px] shadow-none" data-testid={`terminal-pane-tf-${index}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Array.from(new Set([...tfs, pane.tf])).map((f) => (
              <SelectItem key={f} value={f} className="font-mono text-[12px]">
                {f}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {comparison ? <span className="truncate text-[11px] text-muted-foreground">{feed === "sheet" ? "Delayed · 15m" : feed} · Compare</span> : <button
          type="button"
          onClick={() => onChange({ ...pane, link: !pane.link, symbol: pane.link ? pane.symbol : (main.charted ?? pane.symbol).replace(/(USDT|USDC)$/, "").replace(/^.*:/, "") || pane.symbol })}
          aria-pressed={pane.link}
          className={`rounded p-1 transition-colors ${pane.link ? "text-primary" : "text-muted-foreground hover:text-foreground"}`}
          title={pane.link ? "Following the main chart's market" : "Follow the main chart's market"}
          data-testid={`terminal-pane-link-${index}`}
        >
          <Link2 className="h-3.5 w-3.5" />
        </button>}
      </div>
      {candles.length === 0 ? (
        <p className="flex items-center justify-center text-[12px] text-muted-foreground" style={{ height }}>
          {q.isLoading ? "Loading…" : q.isError || !charted ? "No candles." : "…"}
        </p>
      ) : (
        <ErrorBoundary resetKey={`${charted}|${pane.tf}`} what="The chart" note="Your drawings are kept.">
        <Suspense fallback={<div className="animate-pulse rounded-md bg-secondary/30" style={{ height }} />}>
          <Candles
            seriesKey={`${charted}|${pane.tf}`}
            interval={pane.tf}
            held={q.isPlaceholderData}
            candles={candles}
            levels={NO_LEVELS}
            loadPage={(before) => fetchTerminalPage(charted!, baseTf, before, feed).then((r) => (fold ? { ...r, candles: foldBars(r.candles, fold) } : r))}
            height={height}
            drawingsKey={charted ?? undefined}
            drawingsBar={false}
            context={context}
            alerts={alerts}
            contextMarks={coach.marks}
            coachDrawings={coach.drawings}
            link={link}
          />
        </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
}
