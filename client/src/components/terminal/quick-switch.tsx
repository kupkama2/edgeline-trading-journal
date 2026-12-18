import { SymbolIcon } from "@/components/symbol-icon";
/**
 * The quick switch: one key (Tab) lists the charts looked at last, the markets with a trade on and the ones opened
 * most. The first row is the chart before this one, so Tab then Enter flips between two. Typing reaches any market.
 * The row under the pointer or the arrows shows its last bars, from what is already read.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { queryClient } from "@/lib/queryClient";
import { readHabits, topHabits } from "@/lib/chart-habits";
import { readRecent, switchRows, type SwitchRow } from "@/lib/chart-recent";
import { candlesKey, type Feed } from "@/lib/terminal";

const WHY: Record<SwitchRow["why"], string> = { recent: "recent", open: "open", often: "often", all: "" };

function Spark({ row }: { row: SwitchRow }) {
  const closes = useMemo(() => {
    if (!row.feed || !row.interval) return [];
    const d = queryClient.getQueryData<{ candles?: { c: number }[] }>(candlesKey(row.symbol, row.interval, row.feed as Feed));
    return (d?.candles ?? []).slice(-90).map((k) => k.c);
  }, [row.symbol, row.feed, row.interval]);
  if (closes.length < 2) return <div className="h-16" />;
  const lo = Math.min(...closes);
  const hi = Math.max(...closes);
  const pts = closes.map((c, i) => `${((i / (closes.length - 1)) * 100).toFixed(2)},${(hi > lo ? 38 - ((c - lo) / (hi - lo)) * 36 : 20).toFixed(2)}`).join(" ");
  const up = closes[closes.length - 1] >= closes[0];
  return (
    <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-16 w-full" aria-hidden>
      <polyline points={pts} fill="none" strokeWidth="1" vectorEffect="non-scaling-stroke" className={up ? "stroke-gain" : "stroke-loss"} />
    </svg>
  );
}

export function QuickSwitch({ current, open, all, onPick, onClose }: { current: string | null; open: { symbol: string; direction: string }[]; all: string[]; onPick: (row: SwitchRow) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const lists = useMemo(() => ({ recent: readRecent(), often: topHabits(readHabits(), Date.now()) }), []);
  const rows = useMemo(() => switchRows({ ...lists, open, all, current, query }), [lists, open, all, current, query]);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => setAt(0), [query]);
  const row = rows[Math.min(at, rows.length - 1)];
  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-black/40 pt-[14vh]" onMouseDown={onClose} data-testid="quick-switch">
      <div className="w-[340px] max-w-[92vw] overflow-hidden rounded-md border border-border bg-card text-[12px] shadow-xl" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={input}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            } else if (e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) {
              e.preventDefault();
              setAt((i) => (rows.length ? (i + 1) % rows.length : 0));
            } else if (e.key === "ArrowUp" || e.key === "Tab") {
              e.preventDefault();
              setAt((i) => (rows.length ? (i - 1 + rows.length) % rows.length : 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (row) onPick(row);
              else if (query.trim()) onPick({ symbol: query.trim().toUpperCase(), why: "all" });
            }
          }}
          placeholder="Switch chart"
          spellCheck={false}
          className="w-full border-b border-border/60 bg-transparent px-3 py-2 font-mono text-sm uppercase outline-none placeholder:normal-case placeholder:text-muted-foreground"
          data-testid="quick-switch-input"
        />
        <div className="max-h-[46vh] overflow-y-auto py-1">
          {rows.map((r, i) => (
            <button
              key={`${r.symbol}-${r.why}`}
              type="button"
              onMouseEnter={() => setAt(i)}
              onClick={() => onPick(r)}
              className={`grid w-full grid-cols-[6px_minmax(0,1fr)_36px_48px] items-center gap-2 px-3 py-1 text-left font-mono ${i === at ? "bg-secondary" : ""}`}
              data-testid={`quick-switch-row-${r.symbol}`}
            >
              <span className={`h-3.5 w-1.5 rounded-sm ${r.held === "long" ? "bg-gain" : r.held === "short" ? "bg-loss" : r.held === "both" ? "bg-purple-500" : ""}`} />
              <span className="truncate"><SymbolIcon symbol={r.symbol} size={14} />{r.symbol}</span>
              <span className="text-muted-foreground">{r.interval ?? ""}</span>
              <span className="text-right text-muted-foreground">{WHY[r.why]}</span>
            </button>
          ))}
          {!rows.length && <p className="px-3 py-2 text-muted-foreground">{query.trim() ? "Enter opens it" : "Nothing yet"}</p>}
        </div>
        {row && (
          <div className="border-t border-border/60 px-2 pt-1">
            <Spark row={row} />
          </div>
        )}
      </div>
    </div>
  );
}
