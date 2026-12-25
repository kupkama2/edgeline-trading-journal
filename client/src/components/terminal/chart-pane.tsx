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
import { useCoachLevels } from "@/lib/coach-levels";
import { chatMarket, DRAWINGS_EVENT } from "@/lib/chat-drawings";
import { scopedKey } from "@/lib/scoped-storage";
import type { PaneSetup } from "@/lib/chart-layout";
import type { TradeWithTags } from "@shared/schema";

const Candles = lazy(() => import("@/components/trade-chart").then((m) => ({ default: m.Candles })));
const NO_LEVELS: never[] = [];

/** Where a pane's bars come from: the main chart's market when linked, else the picked one as the Call Sheet reads it. */
export function usePaneMarket(pane: PaneSetup, main: { charted: string | null; feed: Feed }): { charted: string | null; feed: Feed } {
  const hl = useHlSymbols(!pane.link);
  return useMemo(() => {
    if (pane.link) return main;
    const r = sheetFeed(pane.symbol, hl.data, hl.isLoading);
    return r ? { charted: r.symbol, feed: r.feed } : { charted: null, feed: "binance" };
  }, [pane.link, pane.symbol, main, hl.data, hl.isLoading]);
}

/**
 * Every chart of a market keeps the same drawings, but each chart reads them when it opens: with the same market
 * on two charts at once, a line drawn on one would not be on the other, and an edit there would save over it. So
 * while a pane is up, a change to its market's drawings (from whichever chart) is told to all charts of it, as the
 * chat's drawings are. The chart that wrote it already has it and does nothing.
 */
function useDrawingsEcho(symbol: string | null) {
  useEffect(() => {
    if (!symbol) return;
    const market = chatMarket(symbol);
    const key = scopedKey(`edgeline.drawings.v1.${market}`);
    const read = () => {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    };
    let was = read();
    const id = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const now = read();
      if (now === was) return;
      was = now;
      window.dispatchEvent(new CustomEvent(DRAWINGS_EVENT, { detail: { market } }));
    }, 1000);
    return () => clearInterval(id);
  }, [symbol]);
}

export function ChartPane({
  pane,
  onChange,
  main,
  tfs,
  trades,
  height,
  link,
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
  index: number;
}) {
  const { charted, feed } = usePaneMarket(pane, main);
  const baseTf = baseOf(pane.tf) ?? "15m";
  const fold = baseTf === pane.tf ? null : tfMs(pane.tf);
  const q = useTerminalCandles(charted, baseTf, feed);
  const { candles } = useLiveKlines(charted, baseTf, q.data?.candles ?? [], feed, q.isPlaceholderData, fold);
  const last = candles.length ? candles[candles.length - 1].c : null;
  const coach = useCoachLevels(charted, last, feed);
  useDrawingsEcho(charted);

  // The field is typed into freely; the pane changes market on a pick, on Enter, or when the field is left.
  const [draft, setDraft] = useState(pane.symbol);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => setDraft(pane.symbol), [pane.symbol]);
  const commit = (v = draftRef.current) => {
    const s = v.trim().toUpperCase();
    if (s && s !== pane.symbol) onChange({ ...pane, symbol: s });
  };

  return (
    <div className="flex min-w-0 flex-col" data-testid={`terminal-pane-${index}`}>
      <div className="flex items-center gap-1 px-1 pb-1">
        {pane.link ? (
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
              onBlur={() => setTimeout(() => commit(), 200)}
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
        <button
          type="button"
          onClick={() => onChange({ ...pane, link: !pane.link, symbol: pane.link ? pane.symbol : (main.charted ?? pane.symbol).replace(/(USDT|USDC)$/, "").replace(/^.*:/, "") || pane.symbol })}
          aria-pressed={pane.link}
          className={`rounded p-1 transition-colors ${pane.link ? "text-primary" : "text-muted-foreground hover:text-foreground"}`}
          title={pane.link ? "Following the main chart's market" : "Follow the main chart's market"}
          data-testid={`terminal-pane-link-${index}`}
        >
          <Link2 className="h-3.5 w-3.5" />
        </button>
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
            context={coach.levels}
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
