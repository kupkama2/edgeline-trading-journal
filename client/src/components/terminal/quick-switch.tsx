import { Search } from "lucide-react";
import { SymbolIcon } from "@/components/symbol-icon";
/**
 * The quick switch: one key (Tab) lists the charts looked at last, the markets with a trade on and the ones opened
 * most. The first row is the chart before this one, so Tab then Enter flips between two. Typing reaches any market.
 * The row under the pointer or the arrows shows its last bars, from what is already read.
 */
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { baseOf, foldBars, tfMs } from "@/lib/timeframes";
import { queryClient } from "@/lib/queryClient";
import { readHabits, topHabits } from "@/lib/chart-habits";
import { readRecent, switchRows, type SwitchRow } from "@/lib/chart-recent";
import { candlesKey, type Candle, type Feed } from "@/lib/terminal";

const WHY: Record<SwitchRow["why"], string> = { recent: "recent", open: "open", often: "often", all: "" };

function Spark({ row }: { row: SwitchRow }) {
  const closes = useMemo(() => {
    if (!row.feed || !row.interval) return [];
    const base = baseOf(row.interval);
    if (!base) return [];
    const bars = queryClient.getQueryData<{ candles?: Candle[] }>(candlesKey(row.symbol, base, row.feed as Feed))?.candles ?? [];
    const ms = tfMs(row.interval);
    return (base !== row.interval && ms ? foldBars(bars, ms) : bars).slice(-90).map((k) => k.c);
  }, [row.symbol, row.feed, row.interval]);
  if (closes.length < 2) return null;
  const lo = Math.min(...closes);
  const hi = Math.max(...closes);
  const pts = closes.map((c, i) => `${((i / (closes.length - 1)) * 100).toFixed(2)},${(hi > lo ? 38 - ((c - lo) / (hi - lo)) * 36 : 20).toFixed(2)}`).join(" ");
  const up = closes[closes.length - 1] >= closes[0];
  return (
    <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-16 w-full border-t border-border/60 px-3 py-1" aria-hidden>
      <polyline points={pts} fill="none" strokeWidth="1" vectorEffect="non-scaling-stroke" className={up ? "stroke-gain" : "stroke-loss"} />
    </svg>
  );
}

export function QuickSwitch({ current, open, all, onPick, onClose }: { current: string | null; open: { symbol: string; direction: string }[]; all: string[]; onPick: (row: SwitchRow) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const listId = useId();
  const selected = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => document.activeElement);
  const lists = useMemo(() => ({ recent: readRecent(), often: topHabits(readHabits(), Date.now()) }), []);
  const rows = useMemo(() => switchRows({ ...lists, open, all, current, query }), [lists, open, all, current, query]);
  const index = Math.min(at, rows.length - 1);
  const row = rows[index];
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [index, row?.symbol, query]);

  return (
    <Dialog open onOpenChange={(visible) => { if (!visible) onClose(); }}>
      <DialogContent
        onCloseAutoFocus={(event) => {
          if (opener instanceof HTMLElement && opener.isConnected) {
            event.preventDefault();
            opener.focus({ preventScroll: true });
          }
        }}
        className="top-[min(14dvh,5rem)] z-[70] flex max-h-[78dvh] w-[min(92vw,26rem)] translate-y-0 flex-col gap-0 overflow-hidden rounded bg-card p-0 text-xs"
        data-testid="quick-switch"
      >
        <DialogTitle className="sr-only">Switch chart</DialogTitle>
        <DialogDescription className="sr-only">Arrow keys or Tab to browse, Enter to open, Escape to close.</DialogDescription>
        <Search aria-hidden className="pointer-events-none absolute left-3 top-4 size-4 text-muted-foreground" />
        <input
          role="combobox"
          aria-label="Market search"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={row ? `${listId}-${index}` : undefined}
          autoComplete="off"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
            if (e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) {
              e.preventDefault();
              setAt(rows.length ? (index + 1) % rows.length : 0);
            } else if (e.key === "ArrowUp" || e.key === "Tab") {
              e.preventDefault();
              setAt(rows.length ? (index - 1 + rows.length) % rows.length : 0);
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (row) onPick(row);
              else if (query.trim()) onPick({ symbol: query.trim().toUpperCase(), why: "all" });
            }
          }}
          placeholder="Switch chart"
          spellCheck={false}
          className="h-12 w-full shrink-0 border-b border-border bg-background pl-10 pr-12 font-display text-base font-semibold uppercase outline-none placeholder:font-sans placeholder:text-sm placeholder:font-normal placeholder:normal-case placeholder:text-muted-foreground focus:border-ring"
          data-testid="quick-switch-input"
        />
        <div id={listId} role="listbox" aria-label="Markets" className="max-h-[48dvh] overflow-y-auto overscroll-contain">
          {rows.map((r, i) => (
            <div
              key={`${r.symbol}-${r.why}`}
              role="option"
              aria-selected={i === index}
              id={`${listId}-${i}`}
              ref={i === index ? selected : undefined}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => setAt(i)}
              onClick={() => onPick(r)}
              className={`grid min-h-9 w-full cursor-pointer grid-cols-[3px_minmax(0,1fr)_36px_48px] items-center gap-2 border-l-2 px-2.5 text-left max-sm:min-h-11 ${i === index ? "border-primary bg-secondary" : "border-transparent"}`}
              data-testid={`quick-switch-row-${r.symbol}`}
            >
              <span className={`h-4 ${r.held === "long" ? "bg-gain" : r.held === "short" ? "bg-loss" : r.held === "both" ? "bg-purple-500" : ""}`} />
              <span className="flex min-w-0 items-center gap-2 font-display text-sm font-semibold"><SymbolIcon symbol={r.symbol} size={14} /><span className="truncate">{r.symbol}</span>{r.held && <span className="sr-only">{r.held}</span>}</span>
              <span className="text-right font-mono text-muted-foreground">{r.interval ?? ""}</span>
              <span className="text-right text-muted-foreground">{WHY[r.why]}</span>
            </div>
          ))}
        </div>
        {!rows.length && <p role="status" className="px-3 py-3 text-muted-foreground">{query.trim() ? "Press Enter to open this symbol" : "Type a symbol to switch charts"}</p>}
        {row && <Spark row={row} />}
      </DialogContent>
    </Dialog>
  );
}
