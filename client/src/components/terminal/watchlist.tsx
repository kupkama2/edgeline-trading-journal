/**
 * The markets to walk through, beside the chart: one line each (mark, name, last price, the day's change). A click
 * opens one; Space steps to the next and Shift+Space to the one before, round and round. Dragged into the order they
 * are looked at; right-click takes one off.
 */
import { memo, useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import { SymbolIcon } from "@/components/symbol-icon";
import { useTerminalCandles, type Feed } from "@/lib/terminal";
import { marketKey } from "@/lib/chart-recent";

export type ListMarket = { charted: string; feed: Feed };

const price = (n: number) => (n >= 1000 ? n.toLocaleString("en-US", { maximumFractionDigits: 1 }) : n >= 1 ? n.toFixed(2) : n.toPrecision(4));

function Row({ pin, market, on, onOpen, onRemove, drag }: { pin: string; market: ListMarket | null; on: boolean; onOpen: () => void; onRemove: () => void; drag: { start: () => void; over: () => void; drop: () => void; target: boolean } }) {
  // The day's bars: the last close is the price, the one before it the base of the change.
  const bars = useTerminalCandles(market?.charted ?? null, "1d", market?.feed ?? "binance").data?.candles ?? [];
  const last = bars.length ? bars[bars.length - 1].c : null;
  const before = bars.length > 1 ? bars[bars.length - 2].c : null;
  const change = last != null && before ? ((last - before) / before) * 100 : null;
  const name = pin.replace(/^[a-z0-9]+:/i, "");
  return (
    <button
      type="button"
      draggable
      onDragStart={drag.start}
      onDragOver={(e) => {
        e.preventDefault();
        drag.over();
      }}
      onDrop={drag.drop}
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        onRemove();
      }}
      aria-pressed={on}
      title={`${pin} · drag to reorder · right-click to remove`}
      className={`relative flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[12px] leading-5 transition-colors ${on ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground"} ${drag.target ? "shadow-[inset_0_2px_0_0_hsl(var(--primary))]" : ""}`}
      data-testid={`terminal-list-row-${pin}`}
    >
      {on && <span className="absolute inset-y-1 left-0 w-0.5 rounded bg-foreground" aria-hidden />}
      <SymbolIcon symbol={name} size={16} />
      <span className="min-w-0 flex-1 truncate font-semibold">{name}</span>
      <span className="font-mono tabular-nums">{last != null ? price(last) : ""}</span>
      <span className={`w-12 text-right font-mono tabular-nums ${change == null ? "" : change >= 0 ? "text-gain" : "text-loss"}`}>{change == null ? "" : `${change >= 0 ? "+" : "−"}${Math.abs(change).toFixed(1)}%`}</span>
    </button>
  );
}

export const Watchlist = memo(function Watchlist({
  list,
  current,
  resolve,
  onOpen,
  onRemove,
  onMove,
  onAdd,
  onFold,
}: {
  list: string[];
  current: string | null;
  resolve: (pin: string) => ListMarket | null;
  onOpen: (pin: string) => void;
  onRemove: (pin: string) => void;
  onMove: (from: number, to: number) => void;
  /** Adds the charted market; absent when it is in the list already. */
  onAdd?: () => void;
  onFold: () => void;
}) {
  const [from, setFrom] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  return (
    <aside className="flex w-[200px] shrink-0 flex-col bg-card" aria-label="Watchlist" data-testid="terminal-list">
      <div className="flex items-center gap-1 px-2.5 py-1 text-[11px] uppercase tracking-wide text-muted-foreground">
        <span className="flex-1">List</span>
        {onAdd && (
          <button type="button" onClick={onAdd} className="rounded p-0.5 hover:text-foreground" title="Add this chart's market" data-testid="terminal-list-add">
            <Plus className="h-3.5 w-3.5" />
          </button>
        )}
        <button type="button" onClick={onFold} className="rounded p-0.5 hover:text-foreground" title="Fold the list (Space still steps through it)" data-testid="terminal-list-fold">
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" onDragEnd={() => (setFrom(null), setOver(null))}>
        {list.map((p, i) => (
          <Row
            key={p}
            pin={p}
            market={resolve(p)}
            on={!!current && marketKey(current) === marketKey(p)}
            onOpen={() => onOpen(p)}
            onRemove={() => onRemove(p)}
            drag={{
              start: () => setFrom(i),
              over: () => setOver(i),
              drop: () => {
                if (from != null) onMove(from, i);
                setFrom(null);
                setOver(null);
              },
              target: from != null && over === i && from !== i,
            }}
          />
        ))}
        {list.length === 0 && <p className="px-2.5 py-2 text-[12px] text-muted-foreground">Empty</p>}
      </div>
    </aside>
  );
});
