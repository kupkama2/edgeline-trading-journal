/**
 * The chart by itself, for anyone with the link (/chart). It is the terminal's chart component, so a tool added
 * there is here too; around it only what a chart needs: the market, the timeframe, the candles, the indicators.
 * The market and timeframe are in the address, so a link opens on them. Everything else stays in this browser.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Camera, ChartCandlestick, ChevronDown, Download, List, Maximize2, Minimize2, Moon, Redo2, Search, Settings2, Sun, Undo2, Upload } from "lucide-react";
import { ErrorBoundary } from "@/components/error-boundary";
import { FloatingBar } from "@/components/floating-bar";
import { LineStyles } from "@/components/line-styles";
import { Logo } from "@/components/logo";
import { FoldedWatchlist, Watchlist, letGo, useWatchlistKeys } from "@/components/terminal/watchlist";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CANDLE_STYLES, candleStyleOf, renko, type CandleStyle } from "@/lib/candle-style";
import { exportChart, importChart } from "@/lib/chart-backup";
import { STUDIES, STUDY_INFO, type Study } from "@/lib/chart-setup";
import { findMarkets, type Listed } from "@/lib/market-search";
import { useFavourites, useToolHost } from "@/lib/favorites";
import { WatchlistDock } from "@/components/terminal/watchlist-dock";
import { scopedKey, store } from "@/lib/scoped-storage";
import { fetchTerminalPage, sheetFeed, useHlSymbols, useLiveKlines, useTerminalCandles, type Feed } from "@/lib/terminal";
import { useTheme } from "@/lib/theme";
import { useRetracementAssist } from "@/components/terminal/retracement-assist";
import { resolveMarket } from "@/lib/watchlists";
import { useMediaQuery } from "@/hooks/use-media-query";
import { baseOf, foldBars, normTf, tfMs } from "@/lib/timeframes";
import { h4Structure } from "@shared/indicators";
import { useToast } from "@/hooks/use-toast";

// Fetched when the page is up, after the storage shelf is set.
const Candles = lazy(() => import("@/components/trade-chart").then((m) => ({ default: m.Candles })));

const SHOWN = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];
const ALL_TFS = ["1m", "3m", "5m", "10m", "15m", "30m", "45m", "1h", "2h", "3h", "4h", "6h", "8h", "12h", "1d", "2d", "3d", "1w"];
const NO_LEVELS: never[] = [];

type Own = "vol" | "vwap" | "ma" | "vp" | "band" | "squeeze";
type Key = Own | Study;
const INDICATORS: readonly (readonly [Key, string, string])[] = [
  ["vol", "Volume", "Under the candles"],
  ["vwap", "VWAP", "From each UTC day's open"],
  ...STUDIES.map((k) => [k, ...STUDY_INFO[k]] as const),
  ["ma", "Structure MAs", "100, 200, 300 and the 4h 200"],
  ["vp", "Volume profile", "Of what is on screen"],
  ["band", "Trend band", "EMA 13, 25, 32"],
  ["squeeze", "Compression", "The 100, 200 and 300 averages together and flat"],
];
type Setup = { symbol: string; tf: string; style: CandleStyle; on: Partial<Record<Key, boolean>>; /** Whether the watchlist is open; left alone, open where there is room. */ list?: boolean };
const KEPT = "edgeline.chart-page.v1";

function readSetup(): Setup {
  let v: any = {};
  try {
    v = JSON.parse(store.get(KEPT) ?? "{}") ?? {};
  } catch {
    /* the default */
  }
  const q = new URLSearchParams(window.location.search);
  const symbol = cleanSymbol(q.get("s")) ?? cleanSymbol(v.symbol) ?? "BTC";
  const tf = [q.get("tf"), v.tf].map((x) => (typeof x === "string" ? normTf(x) : "")).find((x) => ALL_TFS.includes(x)) ?? "1h";
  const on = v.on && typeof v.on === "object" ? Object.fromEntries(INDICATORS.map(([k]) => [k, v.on[k] === true])) : { vol: true, vwap: true };
  return { symbol, tf, style: candleStyleOf(v.style), on, ...(typeof v.list === "boolean" ? { list: v.list } : {}) };
}
/** A market's name as the exchanges write it: "BTC", "BTCUSDT", "xyz:GOLD". */
function cleanSymbol(s: unknown): string | null {
  if (typeof s !== "string") return null;
  const t = s.trim();
  if (/^[a-z0-9]{1,12}:[a-z0-9_-]{1,20}$/i.test(t)) return t;
  return /^[a-z0-9]{1,20}$/i.test(t) ? t.toUpperCase() : null;
}

const plain = "flex h-7 items-center gap-1 rounded px-1.5 text-[12px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground";

export function PublicChart({ binanceSymbols }: { binanceSymbols: () => Promise<string[]> }) {
  const [setup, setSetup] = useState(readSetup);
  const { symbol, tf, style, on } = setup;
  const change = (c: Partial<Setup>) => setSetup((was) => ({ ...was, ...c }));
  useEffect(() => {
    store.set(KEPT, JSON.stringify(setup));
    const at = `?s=${encodeURIComponent(symbol)}&tf=${tf}`;
    if (window.location.search !== at) window.history.replaceState(null, "", at);
  }, [setup]); // eslint-disable-line react-hooks/exhaustive-deps

  const hl = useHlSymbols(true);
  const pairs = useQuery({ queryKey: ["binance-perps"], queryFn: binanceSymbols, staleTime: 3600_000, retry: false });
  // "BTCUSDT" is Binance's; any other name is Hyperliquid's where it lists it.
  const market = useMemo<{ feed: Feed; symbol: string } | null>(() => (/^[A-Z0-9]{2,}USDT$/.test(symbol) ? { feed: "binance", symbol } : sheetFeed(symbol, hl.data, hl.isPending)), [symbol, hl.data, hl.isPending]);
  const charted = market?.symbol ?? null;
  const feed = market?.feed ?? "hyperliquid";

  // The watchlist beside the chart, the terminal's own.
  const narrow = useMediaQuery("(max-width: 767px)");
  const [listHere, setListHere] = useState(false);
  const listOpen = narrow ? listHere : setup.list ?? true;
  const foldList = (open: boolean) => (narrow ? setListHere(open) : change({ list: open }));
  const pairSet = useMemo(() => new Set(pairs.data ?? []), [pairs.data]);
  const onBinance = useCallback((p: string) => pairSet.has(p), [pairSet]);
  const listMarket = useCallback((p: string) => resolveMarket(p, hl.data ?? [], onBinance, false), [hl.data, onBinance]);
  const all = useMemo<Listed[]>(() => [...(hl.data ?? []).map((name) => ({ name, venue: "Hyperliquid" })), ...(pairs.data ?? []).map((name) => ({ name, venue: "Binance" }))], [hl.data, pairs.data]);
  const openListed = (m: { charted: string }) => {
    change({ symbol: m.charted });
    if (narrow) setListHere(false);
  };
  useWatchlistKeys(charted, listMarket, openListed);

  const baseTf = baseOf(tf) ?? "1h";
  const fold = baseTf === tf ? null : tfMs(tf);
  const q = useTerminalCandles(charted, baseTf, feed);
  const { candles, tick } = useLiveKlines(charted, baseTf, q.data?.candles ?? [], feed, q.isPlaceholderData, fold);
  const assist = useRetracementAssist(JSON.stringify([feed,charted]),tf,candles,
    !charted || q.isPlaceholderData || q.isError ? "Waiting for current candles"
      : style==="renko" ? "Switch to time-based candles" : "",false,
    {symbol:charted ?? symbol,feed,tick,resolve:listMarket,show:openListed});
  const drawn = useMemo(() => (style === "renko" ? renko(candles) : candles), [candles, style]);
  const h4On = !!on.ma && tfMs(tf)! < 14_400_000;
  const h4 = useTerminalCandles(h4On ? charted : null, "4h", feed);
  const structure = useMemo(() => (on.ma ? { h4: h4On && h4.data?.candles?.length ? h4Structure(h4.data.candles) : null } : null), [on.ma, h4On, h4.data]);
  const last = candles.length ? candles[candles.length - 1].c : null;
  useEffect(() => {
    document.title = last == null ? "Edgeline chart" : `${symbol} ${last}`;
  }, [symbol, last]);

  const [viewH, setViewH] = useState(window.innerHeight);
  const [full, setFull] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const [topH, setTopH] = useState(40);
  useEffect(() => {
    const size = () => {
      setViewH(window.innerHeight);
      setTopH(top.current?.offsetHeight ?? 40);
    };
    const screen = () => setFull(!!document.fullscreenElement);
    size();
    window.addEventListener("resize", size);
    document.addEventListener("fullscreenchange", screen);
    return () => {
      window.removeEventListener("resize", size);
      document.removeEventListener("fullscreenchange", screen);
    };
  }, []);

  const [finding, setFinding] = useState<string | null>(null);
  const fav = useFavourites();
  const host = useToolHost();
  const { theme, setTheme } = useTheme();
  const dark = theme !== "paper";
  const { toast } = useToast();
  const snap = useRef<null | (() => { canvas: HTMLCanvasElement | null })>(null);
  const save = (blob: Blob | null, name: string) => {
    if (!blob) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
  const file = useRef<HTMLInputElement>(null);
  const flip = (k: Key) => change({ on: { ...on, [k]: !on[k] } });
  const watchlist = (handle?:React.ReactNode) => <Watchlist handle={handle} charted={charted} resolve={listMarket}
    ready={!hl.isPending && !pairs.isPending} onBinance={onBinance} markets={all} onOpen={openListed}
    onFold={()=>foldList(false)} className={narrow ? "!absolute inset-y-0 right-0 z-30 border-l border-border shadow-xl" : "border-l border-border"} />;
  const count = INDICATORS.filter(([k]) => on[k]).length;
  const row = "flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[12px] text-muted-foreground hover:bg-secondary hover:text-foreground";

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-card text-foreground">
      <div ref={top} className="flex shrink-0 flex-wrap items-center gap-x-1 border-b border-border px-2 py-1" data-testid="chart-page-bar">
        <Logo className="mr-1 h-5 w-5 text-primary" />
        <SymbolSearch symbol={symbol} all={all} find={finding} setFind={setFinding} onPick={(s) => change({ symbol: s })} />
        <span className="mx-1 h-4 w-px bg-border" />
        {Array.from(new Set([...SHOWN, tf]))
          .sort((a, b) => tfMs(a)! - tfMs(b)!)
          .map((f) => (
            <button key={f} type="button" onClick={() => change({ tf: f })} aria-pressed={f === tf} className={`h-7 rounded px-1.5 font-mono text-[12px] ${f === tf ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`} data-testid={`chart-tf-${f}`}>
              {f}
            </button>
          ))}
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" className="h-7 px-0.5 text-muted-foreground hover:text-foreground" title="More timeframes" aria-label="More timeframes" data-testid="chart-tf-more">
              <ChevronDown className="h-3 w-3" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="grid w-40 grid-cols-3 gap-0.5 p-1">
            {ALL_TFS.map((f) => (
              <button key={f} type="button" onClick={() => change({ tf: f })} className={`rounded py-1 font-mono text-[12px] ${f === tf ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground"}`}>
                {f}
              </button>
            ))}
          </PopoverContent>
        </Popover>
        {assist.control}
        <span className="mx-1 h-4 w-px bg-border" />
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" className={plain} title="Candles" aria-label="Candles" data-testid="chart-style">
              <ChartCandlestick className="h-4 w-4" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-36 p-1">
            {CANDLE_STYLES.map(([k, label]) => (
              <button key={k} type="button" onClick={() => change({ style: k })} className={`${row} ${style === k ? "bg-secondary text-foreground" : ""}`} data-testid={`chart-style-${k}`}>
                {label}
              </button>
            ))}
          </PopoverContent>
        </Popover>
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" className={plain} data-testid="chart-indicators">
              Indicators {count > 0 && <span className="tabular-nums text-muted-foreground/70">{count}</span>}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="max-h-[70vh] w-64 space-y-3 overflow-y-auto p-3 text-[12px]">
            <div>
              {INDICATORS.map(([k, label, what]) => (
                <label key={k} className="flex cursor-pointer items-center gap-2 py-0.5 text-muted-foreground hover:text-foreground" title={what}>
                  <input type="checkbox" checked={!!on[k]} onChange={() => flip(k)} data-testid={`chart-ind-${k}`} />
                  <span className={on[k] ? "text-foreground" : ""}>{label}</span>
                </label>
              ))}
            </div>
            <LineStyles />
          </PopoverContent>
        </Popover>
        <span className="ml-auto" />
        <button type="button" className={plain} onClick={() => host?.undo?.()} title="Undo (Ctrl Z)" aria-label="Undo" data-testid="chart-undo">
          <Undo2 className="h-4 w-4" />
        </button>
        <button type="button" className={plain} onClick={() => host?.redo?.()} title="Redo (Ctrl Y)" aria-label="Redo" data-testid="chart-redo">
          <Redo2 className="h-4 w-4" />
        </button>
        <button type="button" className={plain} onClick={() => snap.current?.().canvas?.toBlob((b) => save(b, `${symbol.replace(":", "-")}-${tf}.png`))} title="Save a picture" aria-label="Save a picture" data-testid="chart-picture">
          <Camera className="h-4 w-4" />
        </button>
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" className={plain} title="Settings" aria-label="Settings" data-testid="chart-settings">
              <Settings2 className="h-4 w-4" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-56 p-1">
            <button type="button" className={row} onClick={() => setTheme(dark ? "paper" : "chart")} data-testid="chart-theme">
              {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              {dark ? "Light" : "Dark"}
            </button>
            <button type="button" className={row} onClick={() => save(new Blob([exportChart()], { type: "application/json" }), "edgeline-chart.json")} title="Drawings and settings are kept in this browser; a file carries them to another" data-testid="chart-export">
              <Download className="h-3.5 w-3.5" />
              Save drawings to a file
            </button>
            <button type="button" className={row} onClick={() => file.current?.click()} data-testid="chart-import">
              <Upload className="h-3.5 w-3.5" />
              Open a file
            </button>
          </PopoverContent>
        </Popover>
        <input
          ref={file}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            let n: number | null = null;
            try {
              n = importChart(await f.text());
            } catch {
              /* the browser's storage is full or closed */
            }
            // Read once at the start by every part of the chart: started again on what is now kept.
            if (n) window.location.replace("/chart");
            else toast({ title: "Not a chart file." });
          }}
          data-testid="chart-import-file"
        />
        <button type="button" className={`${plain} ${listOpen ? "text-foreground" : ""}`} onClick={(e) => (foldList(!listOpen), e.detail && letGo())} title="Watchlist · Space steps through it" aria-label="Watchlist" aria-pressed={listOpen} data-testid="terminal-list-toggle">
          <List className="h-4 w-4" />
        </button>
        {document.fullscreenEnabled && (
          <button type="button" className={plain} onClick={() => void (full ? document.exitFullscreen() : document.documentElement.requestFullscreen())} title={full ? "Leave full screen" : "Full screen"} aria-label="Full screen" data-testid="chart-full">
            {full ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
        )}
      </div>
      <div className="relative flex min-h-0 flex-1">
      <div className="relative min-w-0 flex-1">
        {fav.list.length > 0 && <FloatingBar items={fav.list} indicators={INDICATORS.map(([k, label]) => ({ key: k, label, on: !!on[k] }))} onIndicator={(k) => flip(k as Key)} interval={tf} onInterval={(f) => change({ tf: f })} />}
        {!drawn.length ? (
          <p className="flex h-full items-center justify-center text-[12px] text-muted-foreground" data-testid="chart-empty">
            {q.isError || (q.isSuccess && !q.isPlaceholderData) ? `No candles for ${symbol}.` : ""}
          </p>
        ) : (
          <ErrorBoundary resetKey={`${charted}|${tf}|${style}`} what="The chart" note="Your drawings are kept.">
          <Suspense fallback={null}>
            <Candles
              keys={{ timeframes: ALL_TFS, onTimeframe: (f) => change({ tf: f }), onLetter: () => setFinding("") }}
              seriesKey={charted ?? symbol}
              interval={tf}
              held={q.isPlaceholderData}
              candles={drawn}
              levels={NO_LEVELS}
              loadPage={(before) => (style === "renko" || !charted ? Promise.resolve({ candles: [] }) : fetchTerminalPage(charted, baseTf, before, feed).then((r) => (fold ? { ...r, candles: foldBars(r.candles, fold) } : r)))}
              height={Math.max(260, viewH - topH)}
              drawingsKey={charted ?? symbol}
              assistPick={assist.picker}
              assistDrawings={assist.onDrawings}
              assistHistory={assist.onHistory}
              context={assist.view?.lines}
              overCurves={assist.view?.curve ? [assist.view.curve] : undefined}
              volume={on.vol}
              vwap={on.vwap}
              structure={structure}
              profile={on.vp}
              band={on.band}
              bandMarkSize={0}
              squeeze={on.squeeze}
              studies={on}
              candleStyle={style}
              onHideIndicator={(k) => on[k] && flip(k)}
              snapRef={snap as any}
            />
          </Suspense>
          </ErrorBoundary>
        )}
      </div>
      {listOpen && (narrow ? watchlist() :
        <WatchlistDock storageKey={scopedKey("edgeline.chart-page.watchlist")}>{watchlist}</WatchlistDock>)}
      {!listOpen && !narrow && <FoldedWatchlist charted={charted} resolve={listMarket} ready={!hl.isPending && !pairs.isPending} onBinance={onBinance} markets={all} onOpen={openListed} onUnfold={() => foldList(true)} />}
      </div>
    </div>
  );
}

/** The market's name; opened, a search over what both exchanges list. */
function SymbolSearch({ symbol, all, find, setFind, onPick }: { symbol: string; all: Listed[]; find: string | null; setFind: (s: string | null) => void; onPick: (s: string) => void }) {
  const q = (find ?? "").trim().toUpperCase();
  const found = useMemo(() => findMarkets(q, all), [q, all]);
  const [at, setAt] = useState(0);
  useEffect(() => setAt(0), [q]);
  const pick = (s: string | undefined) => {
    const name = s ?? cleanSymbol(q);
    if (name) onPick(name);
    setFind(null);
  };
  return (
    <Popover open={find != null} onOpenChange={(o) => setFind(o ? "" : null)}>
      <PopoverTrigger asChild>
        <button type="button" className="flex h-7 items-center gap-1.5 rounded px-1.5 text-[14px] font-semibold hover:bg-secondary" title="Change market (type a letter)" data-testid="chart-symbol">
          <Search className="h-3.5 w-3.5 text-muted-foreground" />
          {symbol}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0">
        <input
          autoFocus
          value={find ?? ""}
          onChange={(e) => setFind(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") pick(found[at]?.name);
            else if (e.key === "ArrowDown") setAt((i) => Math.min(i + 1, found.length - 1));
            else if (e.key === "ArrowUp") setAt((i) => Math.max(i - 1, 0));
            else return;
            e.preventDefault();
          }}
          className="w-full border-b border-border bg-transparent px-3 py-2 text-[13px] uppercase outline-none"
          aria-label="Market"
          spellCheck={false}
          data-testid="chart-symbol-input"
        />
        <div className="max-h-80 overflow-y-auto p-1">
          {found.map((x, i) => (
            <button key={`${x.venue}${x.name}`} type="button" onClick={() => pick(x.name)} onMouseEnter={() => setAt(i)} className={`flex w-full items-center rounded px-2 py-1 text-left text-[12px] ${i === at ? "bg-secondary" : ""}`} data-testid={`chart-symbol-${x.name}`}>
              <span className="font-medium">{x.name}</span>
              <span className="ml-auto text-[11px] text-muted-foreground">{x.venue}</span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
