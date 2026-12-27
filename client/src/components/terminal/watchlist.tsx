/**
 * The watchlists beside the chart, as on TradingView: the list's name opens its menu (another list, a new one, a
 * file brought in or written out), then one line a market with its last price and 24-hour change, under headings that
 * fold. A click opens one; Space steps to the next and Shift+Space to the one before, round and round; Alt W puts the
 * charted market on the list or takes it off. Dragged into order; right-click takes one off. Folded, it leaves a thin
 * strip that slides it back over the chart while the mouse is there. The terminal and the shared chart both show it.
 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { SymbolIcon } from "@/components/symbol-icon";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ToastAction } from "@/components/ui/toast";
import { useToast } from "@/hooks/use-toast";
import { findMarkets, type Listed } from "@/lib/market-search";
import { useQuotes, type Quote } from "@/lib/quotes";
import { useTerminalCandles } from "@/lib/terminal";
import { addMarket, changeList, changeRows, createList, currentList, deleteList, isSection, listed, moveRow, onScreen, openList, parseList, pinOf, restoreLists, stepFrom, toggleMarket, toTradingView, useWatchlists, writeList, type ListMarket, type MarketRow, type Row } from "@/lib/watchlists";

const price = (n: number) => (n >= 1000 ? n.toLocaleString("en-US", { maximumFractionDigits: 1 }) : n >= 1 ? n.toFixed(2) : n.toPrecision(4));

type Resolve = (name: string) => ListMarket | null;
type Drag = { start: (i: number) => void; over: (i: number) => void; drop: (i: number) => void };

/** A button used with the mouse lets go of the keyboard: Space then steps on instead of pressing it again. */
export function letGo(): void {
  if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
}

/** Space and Alt W, whether the list is open or folded. */
export function useWatchlistKeys(charted: string | null, resolve: Resolve, onOpen: (m: ListMarket) => void): void {
  const w = useWatchlists();
  const now = useRef<(e: KeyboardEvent) => boolean>(() => false);
  now.current = (e) => {
    if (e.altKey) {
      if (charted) changeRows((rows) => toggleMarket(rows, charted));
      return !!charted;
    }
    // One listed under two names is one stop, or the loop would never get past it.
    const found = onScreen(currentList(w).rows, left.order).flatMap((s) => resolve(s) ?? []).filter((m, i, all) => all.findIndex((x) => x.charted === m.charted) === i);
    if (!found.length) return false;
    onOpen(found[stepFrom(found.findIndex((m) => m.charted === charted), found.length, e.shiftKey ? -1 : 1)]);
    return true;
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.defaultPrevented || !(e.altKey ? e.code === "KeyW" : e.key === " ")) return;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(t.tagName)) && t !== document.body) return;
      // Held down, a key repeats itself: one press is one step.
      if (e.repeat || now.current(e)) e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
}

const Figures = ({ q }: { q: Quote | null }) => (
  <>
    <span className="font-mono tabular-nums">{q ? price(q.last) : ""}</span>
    <span className={`w-12 text-right font-mono tabular-nums ${q?.change == null ? "" : q.change >= 0 ? "text-gain" : "text-loss"}`}>{q?.change == null ? "" : `${q.change >= 0 ? "+" : "−"}${Math.abs(q.change).toFixed(1)}%`}</span>
  </>
);
/** The delayed futures have no quote of their own: the last two daily closes. */
function SheetFigures({ symbol }: { symbol: string }) {
  const bars = useTerminalCandles(symbol, "1d", "sheet").data?.candles ?? [];
  const [before, last] = [bars[bars.length - 2]?.c, bars[bars.length - 1]?.c];
  return <Figures q={last ? { last, change: before ? ((last - before) / before) * 100 : null } : null} />;
}

const lineOf = (target: boolean) => (target ? "shadow-[inset_0_2px_0_0_hsl(var(--primary))]" : "");
const Market = memo(function Market({ i, row, market, missing, last, change, on, target, drag, open }: { i: number; row: MarketRow; market: ListMarket | null; missing: boolean; last: number | null; change: number | null; on: boolean; target: boolean; drag: Drag | null; open: (m: ListMarket) => void }) {
  const name = row.s.replace(/^[a-z0-9]+:/i, "");
  return (
    <button
      type="button"
      draggable={!!drag}
      onDragStart={() => drag?.start(i)}
      onDragOver={(e) => {
        e.preventDefault();
        drag?.over(i);
      }}
      onDrop={() => drag?.drop(i)}
      onClick={() => market && open(market)}
      onContextMenu={(e) => {
        e.preventDefault();
        changeRows((rows) => rows.filter((r) => isSection(r) || r.s !== row.s));
      }}
      aria-pressed={on}
      title={`${row.tv ?? row.s}${!missing ? "" : " · not charted here"} · right-click to remove`}
      className={`relative flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[12px] leading-5 transition-colors ${on ? "bg-secondary text-foreground" : !missing ? "text-muted-foreground hover:bg-secondary/50 hover:text-foreground" : "cursor-default text-muted-foreground/40"} ${lineOf(target)}`}
      data-testid={`terminal-list-row-${row.s}`}
    >
      {on && <span className="absolute inset-y-1 left-0 w-0.5 rounded bg-foreground" aria-hidden />}
      <SymbolIcon symbol={name} size={16} />
      <span className="min-w-0 flex-1 truncate font-semibold">{name}</span>
      {market?.feed === "sheet" ? <SheetFigures symbol={market.charted} /> : <Figures q={last == null ? null : { last, change }} />}
    </button>
  );
});

/** A name typed in place: taken on Enter or when left, dropped on Escape. */
function NameField({ value, onDone, className }: { value: string; onDone: (name: string | null) => void; className: string }) {
  const [draft, setDraft] = useState(value);
  const done = useRef(false);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v?.trim() || null);
  };
  return (
    <input
      autoFocus
      value={draft}
      maxLength={60}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(draft)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(draft);
        else if (e.key === "Escape") finish(null);
        e.stopPropagation();
      }}
      className={`min-w-0 rounded border border-border bg-background px-1 outline-none focus:border-primary ${className}`}
      aria-label="Name"
      data-testid="terminal-list-name-input"
    />
  );
}

type SortBy = { by: "name" | "last" | "change"; down: boolean } | null;
/** How the list was left, for when it slides back; `order` is its sorted markets, for Space. */
const left: { sort: SortBy; order: string[] | null; top: number } = { sort: null, order: null, top: 0 };

type Props = {
  /** The market on the chart, by the name it is charted under. */
  charted: string | null;
  /** Where a listed name is charted from; keep it stable between renders. */
  resolve: Resolve;
  /** Whether the venues have said what they list; until then no market is called missing. */
  ready: boolean;
  /** Whether Binance lists a symbol: its name is the one written to a file then. */
  onBinance: (symbol: string) => boolean;
  /** Everything that can be added. */
  markets: readonly Listed[];
  onOpen: (m: ListMarket) => void;
  className?: string;
};

/** The folded list: a strip that a click opens for good, and the mouse for as long as it stays. Its parent is `relative`. */
export function FoldedWatchlist({ onUnfold, ...list }: Props & { onUnfold: () => void }) {
  const [peek, setPeek] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number>();
  const stay = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  };
  const later = (ms: number, then: () => void) => {
    timer.current ??= window.setTimeout(() => {
      timer.current = undefined;
      then();
    }, ms);
  };
  useEffect(() => stay, []);
  // A menu, a name being typed or a file being picked keeps it out.
  const leave = () => later(300, () => (panel.current?.querySelector("[data-state=open], [data-picking], input:focus") ? leave() : setPeek(false)));
  useEffect(() => {
    if (!peek) return;
    const inside = (e: Event) => {
      const t = e.target as Element | null;
      return !!t && (!!panel.current?.contains(t) || !!t.closest("[data-radix-popper-content-wrapper]"));
    };
    // Where the mouse is, not only that it left: a row moved from under it takes its leaving along.
    const over = (e: MouseEvent) => (inside(e) ? stay() : leave());
    // A press on the chart need not take the caret out of a field here, so it closes the list itself, the name typed so far taken.
    const press = (e: PointerEvent) => {
      if (inside(e)) return;
      // With the menu open, a press only closes the menu.
      if (panel.current?.querySelector("[data-state=open]")) return stay();
      if (panel.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      setPeek(false);
    };
    document.addEventListener("mouseover", over, true);
    document.addEventListener("pointerdown", press, true);
    return () => {
      document.removeEventListener("mouseover", over, true);
      document.removeEventListener("pointerdown", press, true);
      stay();
    };
  }, [peek]);
  return (
    <div ref={panel} className="flex shrink-0" onMouseLeave={() => (peek ? leave() : stay())}>
      <button
        type="button"
        onClick={onUnfold}
        // Not while something is dragged across it, and not for a mouse only passing by.
        onMouseEnter={(e) => !e.buttons && !peek && later(120, () => setPeek(true))}
        className="flex w-3 items-center justify-center border-l border-border bg-card text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        title="Keep the watchlist open"
        aria-label="Open the watchlist"
        data-testid="terminal-list-strip"
      >
        <ChevronLeft className="h-3 w-3" />
      </button>
      {peek && <Watchlist {...list} peek onFold={onUnfold} className="!absolute inset-y-0 right-3 z-40 border-l border-border shadow-xl duration-150 animate-in fade-in slide-in-from-right-4 motion-reduce:animate-none" />}
    </div>
  );
}

export const Watchlist = memo(function Watchlist({
  charted,
  resolve,
  ready,
  onBinance,
  markets,
  onOpen,
  onFold,
  handle,
  peek = false,
  className = "",
}: Props & {
  /** The arrow in the corner: folds the list, or keeps it when it is only peeking. */
  onFold: () => void;
  handle?: React.ReactNode;
  peek?: boolean;
}) {
  const w = useWatchlists();
  const list = currentList(w);
  const { toast } = useToast();
  const [from, setFrom] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [sort, setSort] = useState<SortBy>(left.sort);
  const [naming, setNaming] = useState<"list" | "new" | number | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const file = useRef<HTMLInputElement>(null);
  const keepFocus = useRef(false);
  const rows = useRef<HTMLDivElement>(null);
  left.sort = sort;
  useLayoutEffect(() => {
    rows.current!.scrollTop = left.top;
  }, []);

  const found = useMemo(() => list.rows.map((r) => (isSection(r) ? null : resolve(r.s))), [list.rows, resolve]);
  const quoteOf = useQuotes(found);

  /** The rows as shown, each with its place in the list: folded sections closed, sorted within their section. */
  const shown = useMemo(() => {
    const out: { r: Row; i: number }[] = [];
    let part: { r: Row; i: number }[] = [];
    let shut = false;
    const key = (x: { r: Row; i: number }): number | string | null => {
      if (sort!.by === "name") return (x.r as MarketRow).s.replace(/^.*:/, "");
      const q = quoteOf(found[x.i]);
      return sort!.by === "last" ? q?.last ?? null : q?.change ?? null;
    };
    const close = () => {
      if (sort)
        part.sort((a, b) => {
          const [x, y] = [key(a), key(b)];
          if (x == null || y == null) return Number(x == null) - Number(y == null);
          return (x < y ? -1 : x > y ? 1 : 0) * (sort.down ? -1 : 1);
        });
      out.push(...part);
      part = [];
    };
    list.rows.forEach((r, i) => {
      if (isSection(r)) {
        close();
        out.push({ r, i });
        shut = !!r.shut;
      } else if (!shut) part.push({ r, i });
    });
    close();
    return out;
  }, [list.rows, found, sort, quoteOf]);
  left.order = sort && shown.flatMap(({ r }) => (isSection(r) ? [] : r.s));

  // Kept the same between renders, so a new price redraws its own row only.
  const now = useRef({ from, onOpen });
  now.current = { from, onOpen };
  const open = useMemo(() => (m: ListMarket) => now.current.onOpen(m), []);
  const drag = useMemo<Drag>(
    () => ({
      start: setFrom,
      over: setOver,
      drop: (to) => {
        const f = now.current.from;
        if (f != null) changeRows((rows) => moveRow(rows, f, to));
        setFrom(null);
        setOver(null);
      },
    }),
    [],
  );

  const undo = (title: string, change: () => void) => {
    const was = w;
    change();
    toast({
      title,
      action: (
        <ToastAction altText="Undo" onClick={() => restoreLists(was)} data-testid="terminal-list-undo">
          Undo
        </ToastAction>
      ),
    });
  };
  const said = (rows: Row[]) => {
    if (!ready) return;
    const names = rows.filter((r): r is MarketRow => !isSection(r));
    const none = names.filter((r) => !resolve(r.s)).length;
    toast({ title: `${names.length - none} of ${names.length} markets charted here`, ...(none ? { description: "The rest are greyed out." } : {}) });
  };
  const pickFile = () => {
    const f = file.current!;
    f.dataset.picking = "";
    f.addEventListener("cancel", () => delete f.dataset.picking, { once: true });
    f.click();
  };
  const bringIn = async (f: File) => {
    const rows = f.size > 1_000_000 ? [] : parseList(await f.text());
    if (!rows.some((r) => !isSection(r))) return void toast({ title: "No markets in that file." });
    createList(f.name.replace(/\.[^.]*$/, "") || "Imported", rows);
    said(rows);
  };
  const writeOut = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([writeList(list, (r) => toTradingView(r, resolve(r.s), onBinance))], { type: "text/plain" }));
    a.download = `${list.name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Watchlist"}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
  /** A heading above the charted market, or at the end, named at once. */
  const newSection = () => {
    const i = list.rows.findIndex((r, j) => !isSection(r) && !!charted && found[j]?.charted === charted);
    const put = i < 0 ? list.rows.length : i;
    changeRows((rows) => [...rows.slice(0, put), { h: "Section" }, ...rows.slice(put)]);
    setNaming(put);
  };

  const hits = useMemo(() => {
    if (adding == null) return [];
    const rest = findMarkets(adding, markets, 60);
    const own = !adding.trim() && charted ? markets.filter((m) => m.name === charted) : [];
    return [...own, ...rest.filter((m) => !own.includes(m))].filter((m) => !listed(list.rows, m.name)).slice(0, 30);
  }, [adding, markets, charted, list.rows]);
  const add = (name: string | undefined) => {
    const typed = adding ?? "";
    // Several at once, or TradingView's own names, pasted in.
    if (/[,;:\n]/.test(typed) || !name) {
      const rows = parseList(typed);
      changeRows((was) => rows.reduce<Row[]>((all, r) => (isSection(r) ? [...all, r] : addMarket(all, r)), was));
      if (rows.length > 1) said(rows);
    } else changeRows((rows) => addMarket(rows, { s: pinOf(name) }));
    setAdding("");
    setAt(0);
  };

  const head = (by: NonNullable<SortBy>["by"], label: string, place: string) => (
    <button
      type="button"
      onClick={() => setSort((s) => (s?.by !== by ? { by, down: by !== "name" } : s.down === (by !== "name") ? { by, down: !s.down } : null))}
      className={`hover:text-foreground ${sort?.by === by ? "text-foreground" : ""} ${place}`}
      title={`Sort by ${label.toLowerCase()}`}
      data-testid={`terminal-list-sort-${by}`}
    >
      {label}
      {sort?.by === by ? (sort.down ? " ↓" : " ↑") : ""}
    </button>
  );
  const item = "text-[12px]";

  return (
    <aside
      className={`relative w-[220px] shrink-0 bg-card ${className}`}
      onClick={(e) => e.detail && letGo()}
      aria-label="Watchlist"
      data-testid="terminal-list"
    >
      <div className="absolute inset-0 flex flex-col">
        <div className="flex shrink-0 items-center gap-1 px-2.5 py-1 text-[12px] text-muted-foreground">
          {handle}
          {naming === "list" || naming === "new" ? (
            <NameField
              value={naming === "new" ? "" : list.name}
              onDone={(name) => {
                if (name) naming === "new" ? createList(name) : changeList(() => ({ name }));
                setNaming(null);
              }}
              className="flex-1 text-[12px]"
            />
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="flex min-w-0 flex-1 items-center gap-1 text-left font-semibold text-foreground" title="Watchlists" data-testid="terminal-list-menu">
                  <span className="truncate">{list.name}</span>
                  <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-[70vh] w-52 overflow-y-auto"
                // Used with the mouse, the menu does not hand the keyboard back to its button: Space would open it again.
                onPointerUp={() => (keepFocus.current = true)}
                onPointerDownOutside={() => (keepFocus.current = true)}
                onCloseAutoFocus={(e) => {
                  // A name field that opened from the menu keeps the caret.
                  if (keepFocus.current) e.preventDefault();
                  keepFocus.current = false;
                }}
              >
                <DropdownMenuItem className={item} onSelect={() => createList(`${list.name} copy`, list.rows)} data-testid="terminal-list-copy">
                  Make a copy
                </DropdownMenuItem>
                <DropdownMenuItem className={item} onSelect={() => ((keepFocus.current = true), setNaming("list"))} data-testid="terminal-list-rename">
                  Rename
                </DropdownMenuItem>
                <DropdownMenuItem className={item} onSelect={() => ((keepFocus.current = true), newSection())} data-testid="terminal-list-section">
                  Add section
                </DropdownMenuItem>
                <DropdownMenuItem className={item} disabled={!list.rows.length} onSelect={() => undo("List cleared", () => changeRows(() => []))} data-testid="terminal-list-clear">
                  Clear list
                </DropdownMenuItem>
                <DropdownMenuItem className={item} onSelect={() => undo("List deleted", deleteList)} data-testid="terminal-list-delete">
                  Delete list
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className={item} onSelect={() => ((keepFocus.current = true), setNaming("new"))} data-testid="terminal-list-new">
                  Create new list…
                </DropdownMenuItem>
                <DropdownMenuItem className={item} onSelect={pickFile} title="TradingView's .txt file" data-testid="terminal-list-import">
                  Import list…
                </DropdownMenuItem>
                <DropdownMenuItem className={item} disabled={!list.rows.length} onSelect={writeOut} title="As TradingView's .txt file" data-testid="terminal-list-export">
                  Export list…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {w.lists.map((l) => (
                  <DropdownMenuItem key={l.id} className={item} onSelect={() => openList(l.id)} data-testid={`terminal-list-open-${l.name}`}>
                    <span className="min-w-0 flex-1 truncate">{l.name}</span>
                    {l === list && <Check className="h-3.5 w-3.5" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <button type="button" onClick={() => (setAdding(adding == null ? "" : null), setAt(0))} className="rounded p-0.5 hover:text-foreground" title="Add a market (Alt W: this chart's)" aria-label="Add a market" data-testid="terminal-list-add">
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={onFold} className="rounded p-0.5 hover:text-foreground" title={peek ? "Keep the watchlist open" : "Fold the list (the mouse at the edge brings it back)"} aria-label={peek ? "Keep the watchlist open" : "Fold the list"} data-testid="terminal-list-fold">
            {peek ? <ChevronLeft className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </button>
        </div>
        <input
          ref={file}
          type="file"
          accept=".txt,.csv,text/plain,text/csv"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            delete e.target.dataset.picking;
            if (f) void bringIn(f).catch(() => toast({ title: "That file could not be read." }));
          }}
          data-testid="terminal-list-file"
        />
        {adding != null && (
          <div className="shrink-0 border-y border-border">
            <input
              autoFocus
              value={adding}
              onChange={(e) => (setAdding(e.target.value), setAt(0))}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") adding.trim() || hits.length ? add(hits[at]?.name) : setAdding(null);
                else if (e.key === "Escape") setAdding(null);
                else if (e.key === "ArrowDown") setAt((i) => Math.min(i + 1, hits.length - 1));
                else if (e.key === "ArrowUp") setAt((i) => Math.max(i - 1, 0));
                else return;
                e.preventDefault();
              }}
              placeholder="Add"
              className="w-full bg-transparent px-2.5 py-1.5 text-[12px] uppercase outline-none placeholder:normal-case"
              spellCheck={false}
              aria-label="Add a market"
              data-testid="terminal-list-search"
            />
            <div className="max-h-48 overflow-y-auto pb-1">
              {hits.map((m, i) => (
                <button key={`${m.venue}${m.name}`} type="button" onClick={() => add(m.name)} onMouseEnter={() => setAt(i)} className={`flex w-full items-center px-2.5 py-1 text-left text-[12px] ${i === at ? "bg-secondary" : ""}`} data-testid={`terminal-list-hit-${m.name}`}>
                  <span className="min-w-0 flex-1 truncate font-medium">{m.name}</span>
                  <span className="text-[11px] text-muted-foreground">{m.venue}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="flex shrink-0 items-center gap-2 px-2.5 py-0.5 text-[11px] text-muted-foreground/70">
          {head("name", "Symbol", "flex-1 text-left")}
          {head("last", "Last", "text-right")}
          {head("change", "24h", "w-12 text-right")}
        </div>
        <div ref={rows} className="min-h-0 flex-1 overflow-y-auto" onScroll={(e) => (left.top = e.currentTarget.scrollTop)} onDragEnd={() => (setFrom(null), setOver(null), letGo())}>
          {shown.map(({ r, i }) => {
            const target = from != null && over === i && from !== i;
            if (!isSection(r)) {
              const q = quoteOf(found[i]);
              return <Market key={r.s} i={i} row={r} market={found[i]} missing={ready && !found[i]} last={q?.last ?? null} change={q?.change ?? null} on={!!charted && found[i]?.charted === charted} target={target} drag={sort ? null : drag} open={open} />;
            }
            if (naming === i)
              return (
                <div key={`h${i}`} className="px-2.5 py-1">
                  <NameField
                    value={r.h}
                    onDone={(h) => {
                      if (h) changeRows((rows) => rows.map((x, j) => (j === i && isSection(x) ? { ...x, h } : x)));
                      setNaming(null);
                    }}
                    className="w-full text-[11px] uppercase"
                  />
                </div>
              );
            return (
              <button
                key={`h${i}`}
                type="button"
                draggable={!sort}
                onDragStart={() => drag.start(i)}
                onDragOver={(e) => {
                  e.preventDefault();
                  drag.over(i);
                }}
                onDrop={() => drag.drop(i)}
                onClick={() => changeRows((rows) => rows.map((x, j) => (j === i && isSection(x) ? { h: x.h, ...(x.shut ? {} : { shut: true }) } : x)))}
                onDoubleClick={() => setNaming(i)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  changeRows((rows) => rows.filter((_, j) => j !== i));
                }}
                aria-expanded={!r.shut}
                title="Double-click to rename · right-click to remove"
                className={`flex w-full items-center gap-1 border-t border-border/60 px-2.5 pb-1 pt-2 text-left text-[11px] uppercase tracking-wide text-muted-foreground/70 hover:text-foreground ${lineOf(target)}`}
                data-testid={`terminal-list-section-${r.h}`}
              >
                {r.shut ? <ChevronRight className="h-3 w-3 shrink-0" /> : <ChevronDown className="h-3 w-3 shrink-0" />}
                <span className="truncate">{r.h}</span>
              </button>
            );
          })}
          {list.rows.length === 0 && <p className="px-2.5 py-2 text-[12px] text-muted-foreground">Empty</p>}
        </div>
      </div>
    </aside>
  );
});
