import { TerminalUtilities } from "@/components/terminal/chart-controls";
import { MarketStrip } from "@/components/terminal/market-strip";
import { WatchlistDock } from "@/components/terminal/watchlist-dock";
import { ChartSpline, ChartNoAxesCombined, ChartCandlestick } from "lucide-react";
import { InspectionTools, IndicatorSlots } from "@/components/inspection-tools";
import { inspectSwing, structureRead, type Lens } from "@shared/terminal-inspection";
import { SavedViews } from "@/components/saved-views";
import { useRetracementAssist } from "@/components/terminal/retracement-assist";
import { workspace } from "@/lib/view-presets";
import { SymbolIcon } from "@/components/symbol-icon";
/**
 * The terminal: draw a plan on the chart, send it, and watch the venue act
 * on it — with the journal written as a side effect of trading rather than
 * as a chore afterwards.
 *
 * Three lines on the chart are the plan: entry, stop, target. Drag them or
 * type them; the size follows from the dollars at risk. Send puts the stop
 * on the book first, then the entry, then the target, and the journal trade
 * exists from that moment with exactly those numbers. While a trade is live
 * on the symbol, the same lines are its resting brackets, and dragging one
 * moves the order — and writes the move to the stop log.
 *
 * The page exists only for the emails the server lists. Everyone else sees
 * one line saying so, and the API behind it answers 404.
 */
import { queryClient } from "@/lib/queryClient";
import { useChartHabits } from "@/lib/chart-habits";
import { useTakenIn } from "@/lib/kept";
import { SCAN_KEY, marketKey, noteLook, readRecent, readScanAdded, scanNames, toggleScanAdded, type SwitchRow } from "@/lib/chart-recent";
import { deskTrade, pickOf, type Held } from "@/lib/trade-list";
import { beside, handTrade, handedTrade, type TerminalTrade, type TradeView } from "@/lib/terminal-trade";
import { PICK_MARKET, groups, tabId, validPairs, lastTab, readMarketTabs, visitMarket } from "@/lib/market-tabs";
import { ReadStatus } from "@/components/terminal/read-status";
import { QuickSwitch } from "@/components/terminal/quick-switch";
import { type ListMarket, changeRows, currentList, listed, marketsOf, resolveMarket, toggleMarket, useWatchlists } from "@/lib/watchlists";
import { useAllTrades } from "@/lib/data";
import { said } from "@/lib/format";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { ErrorBoundary } from "@/components/error-boundary";
import { useQuery } from "@tanstack/react-query";
import { Activity, AlertTriangle, AlignLeft, AreaChart, ArrowLeftRight, ArrowUpDown, BarChart3, Bell, BellOff, ChartColumnBig, ChevronDown, ChevronsRightLeft, DollarSign, Droplets, ExternalLink, Flame, Gauge, Layers, List, Loader2, Maximize2, Minimize2, MoveVertical, Newspaper, Percent, Pin, PinOff, Rows3, Ruler, Scale, Sigma, Spline, Star, Users, Waves, X, type LucideIcon } from "lucide-react";
import { LoadBar } from "@/components/load-bar";
import { FoldedWatchlist, Watchlist, letGo, useWatchlistKeys } from "@/components/terminal/watchlist";
import { useLayout } from "@/lib/layout";
import { useLocation, useRoute } from "wouter";
import { marketAsked } from "@shared/chart-link";
import { CoachPanel, LevelCard, useMaValues } from "@/components/coach-chart";
import { linkNames, readLine as readSaid } from "@shared/plan-links";
import { positionOf, setupFacts, setupProblems, type CheckLevel, type CheckSetup } from "@shared/setup-facts";
import { aiMarket, clearAiSetup, showAiSetups, useAiSetups } from "@/lib/ai-setup";
import { canvasJpeg, setChartScreen, type ChartScreen } from "@/lib/chart-screen";
import { FloatingBar } from "@/components/floating-bar";
import { CoachPicker } from "@/components/coach-picker";
import { CHART_STATE_EVENT, remountsTerminal } from "@/lib/chart-sync";
import { useTicketFields } from "@/lib/ticket-fields";
import { LineStyles } from "@/components/line-styles";
import { CANDLE_STYLES, candleStyleOf, renko, type CandleStyle } from "@/lib/candle-style";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useFavourites } from "@/lib/favorites";
import { baseOf, DEFAULT_TFS, foldBars, normTf, readTimeframes, saveTimeframes, sortTfs, tfMs } from "@/lib/timeframes";
import { readTimeframe } from "@shared/market-read";
import { biasText } from "@shared/call-sheet-view";
import { usePrefs } from "@/lib/prefs";
import { GateQuestions, gatePassFor, rememberGatePass } from "@/components/gate";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { HlDesk, type HlDeskHandle, type PlanBox } from "@/components/hl-desk";
import { SETUP_EVENT, setUpTrade, takeSetup, type TradeSetup } from "@/lib/trade-setup";
import { usePriceAlertsOnChart } from "@/components/price-alerts";
import { TerminalRules } from "@/components/terminal-rules";
import { SetupWatches, setUpWatch } from "@/components/setup-watches";
import { useWatches, type WatchView } from "@/lib/setup-watch";
import { levelId, useChartHidden } from "@/lib/chart-hidden";
import type { Row as TradeRow } from "@/lib/home-trade";
import { BottomDock, useDockOpen } from "@/components/bottom-dock";
import { levelInstruments } from "@shared/terminal-levels";
import { Segmented, num } from "@/components/trade-shared";
import type { SessionResponse } from "@/components/login-gate";
import type { Level, LevelField } from "@/components/chart-levels";
import {
  fetchTerminalPage,
  useAddSize,
  useHlSymbols,
  type Feed,
  useAdoptPosition,
  useCancelOrder,
  useTakeAt,
  useTerminalTrades,
  useCancelTerminalTrade,
  useCloseTerminalTrade,
  useEnableHedgeMode,
  useLiveKlines,
  useMoveBracket,
  useMoveEntry,
  usePlanAlerts,
  notificationsAllowed,
  useReconcile,
  useReduce, useTradesSending,
  useSendPlan,
  useTerminalBook,
  candlesQuery, drawn,
  useTerminalCandles,
  useTerminalLog,
  useTerminalStatus,
  useTerminalSymbols,
  useTicker,
  type Book as BookData,
  type VenueOrder,
} from "@/lib/terminal";
import { fmtAmount, fmtMoney, fmtR } from "@shared/metrics";
import { parseLooseNumber } from "@shared/loose-number";
import { useCoachLevels } from "@/lib/coach-levels";
import { tradeEvents } from "@shared/chart-events";
import { useLiveLiquidations, usePositioning, useTerminalFlow } from "@/lib/terminal-flow";
import { dailyAtrLevels, dailyLevels, h4Structure, sessionVwap, structureMAs, VWAP_MAX_BAR, type VwapFrom } from "@shared/indicators";
import { buildEntryContext, levelsFromChart, type ChartNow } from "@shared/entry-context";
import { MarketRead, MarketScan, readLine, NO_OVERLAY, READ_ROWS, resetReadPlace, type ReadOverlay, type ReadRow } from "@/components/market-read";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { type ContextLevel } from "@shared/terminal-levels";
import { scopedKey } from "@/lib/scoped-storage";
import { extraPanes, readLayout, saveLayout, type LayoutState } from "@/lib/chart-layout";
import { LayoutSwitch } from "@/components/terminal/layout-switch";
import { ChartPane } from "@/components/terminal/chart-pane";
import { DEFAULT_INDICATORS, DEFAULT_MARK_SIZE, IND_KEY, LOOK_KEY, PANE_STUDIES, POS_PANES, SETUP_VERSION, STUDIES, STUDY_INFO, markSizeOf, readIndicators, vwapFromOf, type Indicators } from "@/lib/chart-setup";

/** The height of a pane's market and timeframe bar, taken from its chart so the row lines up with the main chart. */
const PANE_BAR = 28;

/** Index futures, charted a quarter of an hour late from the Call Sheet's source: for reading the coaches' levels, not for execution. */
const FUTURES = ["ES", "NQ", "YM"];

/** Each indicator's plain icon on the chart's bar: click to toggle, hover for its meaning. */
const INDICATOR_ICONS: Record<string, LucideIcon> = {
  band: Waves,
  vol: BarChart3,
  ma: Spline,
  vp: AlignLeft,
  lvl: Rows3,
  vwap: Activity,
  atr: MoveVertical,
  atr20: Ruler,
  read: ChartNoAxesCombined,
  squeeze: ChevronsRightLeft,
  oi: Layers,
  cvd: AreaChart,
  liqmap: Flame,
  liqest: Droplets,
  acvd: Sigma,
  tdelta: ArrowUpDown,
  lsr: Scale,
  netpos: Users,
  ema: ChartSpline,
  bb: ChartCandlestick,
  rsi: Gauge,
  macd: ChartColumnBig,
  stoch: Percent,
};

/** Every indicator in the list, with what it shows. */
const INDICATORS: readonly (readonly [keyof Indicators, string, string])[] = [
  ["band", "Band", "Trend band: EMA 13, 25, 32"],
  ["vol", "Volume", "Volume under the candles"],
  ["ma", "Structure MAs", "Moving averages over 100, 200 and 300 bars, plus the 4h 200"],
  ["vp", "Volume profile", "Volume profile of what is on screen"],
  ["lvl", "Daily levels", "Opens and yesterday's value area"],
  ["vwap", "VWAP", "Volume-weighted average price from the selected session open"],
  ["atr", "ATR", "Average true range over 14 days"],
  ["atr20", "ATR 20", "Average true range over 20 completed days, drawn dashed"],
  ["read", "Market Read", "Direction and strength per timeframe"],
  ["squeeze", "Compression", "The 100, 200 and 300 averages together and flat"],
  ["oi", "Open interest", "In a pane under the chart; its bars say who opened or closed (inferred from the aggressive side). Dotted: funding as a yearly %, coloured once 30%+ either way"],
  ["cvd", "CVD", "In a pane under the chart: cumulative volume delta (Binance only) with liquidations as they happen"],
  ["liqmap", "Liquidation map", "Where Hyperliquid's largest accounts would be liquidated, read with each screener update and kept (white heat)"],
  ["liqest", "Liquidation estimate", "Where new positions would be liquidated, from open interest rises spread over 10x, 25x, 50x and 100x leverage (purple heat)"],
  ["acvd", "Agg CVD", "In a pane under the chart: taker buys minus sells in dollars, summed across Binance, Bybit and OKX (Coinalyze)"],
  ["tdelta", "Taker delta", "In a pane under the chart: each bar's taker buys minus sells across Binance, Bybit and OKX (Coinalyze)"],
  ["lsr", "Long/short ratio", "In a pane under the chart: the exchanges' account long/short ratios, weighted by their open interest (Coinalyze)"],
  ["netpos", "Net longs/shorts", "In a pane under the chart: each bar's OI change counted to longs or shorts by the aggressive side, summed (Coinalyze)"],
  ...STUDIES.map((k) => [k, ...STUDY_INFO[k]] as const),
];

/** How the indicators are drawn, kept in this browser per account. */
type IndicatorLook = { markSize: number; readHidden: ReadRow[]; readAlerts: boolean; labelAll: boolean; vwapFrom: VwapFrom; candleStyle: CandleStyle; rOnly: boolean };
const readLook = (): IndicatorLook => {
  try {
    const v = JSON.parse(localStorage.getItem(LOOK_KEY()) ?? "{}");
    return { markSize: markSizeOf(v), readHidden: Array.isArray(v.readHidden) ? v.readHidden.filter((r: unknown) => READ_ROWS.some(([k]) => k === r)) : [], readAlerts: v.readAlerts === true, labelAll: v.labelAll === true, vwapFrom: vwapFromOf(v), candleStyle: candleStyleOf(v.candleStyle), rOnly: v.rOnly === true };
  } catch {
    return { markSize: DEFAULT_MARK_SIZE, readHidden: [], readAlerts: false, labelAll: false, vwapFrom: "day", candleStyle: "normal", rOnly: false };
  }
};
import { SYMBOL_ALIASES, resolveHlName } from "@shared/symbol-aliases";
import { parseTerminalRef, planVerdictOf, rAt, sizePlan, type SymbolRules, type TerminalPlan } from "@shared/terminal";
import type { TradeWithTags } from "@shared/schema";
import { rewardToRisk } from "@shared/missed";
import { useScreenerSettings } from "@/lib/screener";

const AllTrades = lazy(() => import("@/components/terminal/all-trades"));
const HomeTradeFeed = lazy(() => import("@/pages/trading-home").then((m) => ({ default: m.HomeTradeFeed })));
const Candles = lazy(() => import("@/components/trade-chart").then((m) => ({ default: m.Candles })));


/** A typed number, decimal comma or thousands separators and all ("0,5" is a half, not five). */
const numOrNull = (s: string): number | null => parseLooseNumber(s);

/** The account and the chart on screen: outlives a redraw of the terminal. */
type View = MutableRefObject<{ account: string; symbol: string; interval: string; held?: Held | null } | null>;

/**
 * The terminal, drawn again from what is saved when its charts were set up differently on another device (indicators,
 * pins, timeframes): those settings are read when it mounts.
 */
export default function TerminalPage() {
  const [gen, setGen] = useState(0);
  const view: View = useRef(null);
  // Opened from a trade's chart: that trade, until it is closed here or the page is left.
  const [trade, setTrade] = useState(handedTrade);
  useEffect(() => handTrade(null), []);
  const onView = useCallback((v: TradeView | null) => setTrade((t) => t && (v ? { ...t, ...v, gone: false } : { ...t, gone: true })), []);
  useEffect(() => {
    // What is taken in as it stands (charts looked at, drawings, lists, stars) is not worth a redraw that empties the ticket.
    const on = (e: Event) => {
      const keys: string[] = (e as CustomEvent).detail?.keys ?? [];
      if (keys.some(remountsTerminal)) setGen((g) => g + 1);
    };
    window.addEventListener(CHART_STATE_EVENT, on);
    return () => window.removeEventListener(CHART_STATE_EVENT, on);
  }, []);
  return (
    <>
      {trade && <Suspense fallback={null}><HomeTradeFeed trade={trade} onView={onView} /></Suspense>}
      <TerminalScreen key={gen} view={view} trade={trade} setTrade={setTrade} />
    </>
  );
}

/** One empty list each, not a new one per render: without a Binance key `rules` is never filled, and all that hangs on it was worked out again on every tick. */
const NO_RULES: SymbolRules[] = [];
const NO_NAMES: string[] = [];
const NO_TRADES: TradeWithTags[] = [];
const NO_TICKET_LINES: Level[] = [];

/** The list of markets beside the chart, open unless folded away. */
const LIST_KEY = "edgeline.terminal.list";
const readListOpen = (): boolean => {
  try {
    return localStorage.getItem(scopedKey(LIST_KEY)) !== "0";
  } catch {
    return true;
  }
};

/** A function that stays the same from render to render and runs the latest version of itself. */
function useSteady<A extends unknown[], R>(fn: (...a: A) => R): (...a: A) => R {
  const now = useRef(fn);
  now.current = fn;
  return useCallback((...a: A) => now.current(...a), []);
}

/** `gone`: its row is not there now, so it is not drawn. */
type Carried = { trade: (TerminalTrade & { gone?: boolean }) | null; setTrade: (t: TerminalTrade | null) => void };

function TerminalScreen({ view, trade, setTrade }: { view: View } & Carried) {
  const session = useQuery<SessionResponse>({ queryKey: ["/api/session"] });
  const focus = useLayout().version === "v5";
  const allowed = session.data?.terminal === true;
  const status = useTerminalStatus(allowed);
  const [, bookRoute] = useRoute("/terminal/:symbol/:account/:side");
  const [, navigate] = useLocation();
  const [account, setAccount] = useState<string | null>(() => view.current?.account || bookRoute?.account || null);
  const accounts = status.data?.accounts ?? [];
  // Answered or failed once. Asked again after a failure it reads as loading anew: the desk is not taken away for that.
  const asked = status.isFetched;
  useEffect(() => {
    if (!account && accounts.length) setAccount(accounts[0].name);
  }, [accounts, account]);
  const acct = accounts.find((a) => a.name === account) ?? null;

  if (!session.data) return <ReadStatus label="Terminal access" query={session} />;
  if (!allowed) {
    return (
      <div className="space-y-2">
        <h1 className="text-xl font-bold tracking-tight">Terminal</h1>
        <p className="text-xs text-muted-foreground" data-testid="text-terminal-off">
          The terminal is not enabled for this account. It is switched on per email, on the server.
        </p>
      </div>
    );
  }

  return (
    <div className={focus ? "space-y-2" : "space-y-4"} data-testid="page-terminal">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className={focus ? "sr-only" : "font-display text-2xl font-semibold leading-tight"}>Terminal</h1>
          {focus && acct && accounts.length === 1 && <span className="break-words font-display text-base font-semibold">{acct.name}</span>}
          {focus && !accounts.length && status.isSuccess && <span className="text-xs font-medium text-muted-foreground" title="No trading key connected. Manage keys in Settings.">Chart only</span>}
          {acct && <EnvBadge env={acct.env} />}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {accounts.length > 1 && (
            <Select value={account ?? ""} onValueChange={setAccount}>
              <SelectTrigger className="h-8 w-48 text-xs" data-testid="select-terminal-account">
                <SelectValue placeholder="Account" />
              </SelectTrigger>
              <SelectContent>
                {accounts.map((a) => (
                  <SelectItem key={a.name} value={a.name} className="text-xs">
                    {a.name} <span className="text-muted-foreground">· {a.env}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <AlertsBell />
          {acct?.balance && (
            <span className="font-mono text-xs text-muted-foreground" data-testid="text-terminal-balance">
              {acct.balance.asset} {num(acct.balance.available)} free
            </span>
          )}
        </div>
      </div>

      <ReadStatus label="Account status" query={status} />
      {!focus && accounts.length === 0 && status.isSuccess && (
        <p className="text-xs text-muted-foreground" data-testid="text-terminal-no-key">
          Chart only: no account holds a trading key. Save a Binance key in Settings to send orders from here.
        </p>
      )}
      {acct?.error && (
        <Card className="border-destructive/50 bg-card p-3 text-xs text-destructive" data-testid="text-terminal-error">
          {acct.name} did not answer: {acct.error}
        </Card>
      )}
      {acct && acct.env === "live" && acct.ipLocked === false && (
        <Card className="flex items-center gap-2 border-loss/50 bg-loss/5 p-3 text-xs text-loss" data-testid="bar-unlocked-key">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            This live trading key is <b>not locked to an IP</b>. Anyone who obtains it can trade this account from anywhere.
            Restrict it on Binance to the server's outbound IP as soon as the host has one.
          </span>
        </Card>
      )}
      {account && !acct && status.isSuccess && (
        <p role="alert" className="p-3 text-sm text-amber-500">This account is unavailable. <button type="button" className="underline" onClick={() => { setAccount(accounts[0]?.name ?? null); navigate("/terminal"); }}>Open Terminal</button></p>
      )}
      {acct && acct.hedgeMode === false && <HedgeModeBar account={acct.name} />}

      {acct && <Desk key={acct.name} view={view} trade={trade} setTrade={setTrade} setAccount={setAccount} account={acct.name} env={acct.env} hedge={acct.hedgeMode !== false} free={acct.balance?.available ?? null} quote={acct.balance?.asset ?? "USDT"} />}
      {/* Without a key the chart still stands, on Hyperliquid's markets: levels, drawings and indicators need no account. */}
      {!acct && accounts.length === 0 && asked && <Desk view={view} trade={trade} setTrade={setTrade} setAccount={setAccount} account="" env="live" hedge={false} free={null} quote="USDC" />}
    </div>
  );
}

function EnvBadge({ env }: { env: "live" | "testnet" }) {
  return (
    <span
      className={`shrink-0 border-l-2 px-2 py-0.5 font-display text-xs font-semibold uppercase tracking-wide ${
        env === "testnet" ? "border-amber-500 bg-amber-500/10 text-amber-500" : "border-loss bg-loss/10 text-loss"
      }`}
      data-testid="badge-terminal-env"
    >
      {env === "testnet" ? "testnet · play money" : "live · real money"}
    </span>
  );
}

function HedgeModeBar({ account }: { account: string }) {
  const enable = useEnableHedgeMode();
  const { toast } = useToast();
  return (
    <Card className="flex flex-wrap items-center gap-3 border-amber-500/40 bg-card p-3 text-xs" data-testid="bar-hedge-mode">
      <AlertTriangle className="h-4 w-4 text-amber-500" />
      <span>
        The account is in one-way mode. The terminal sends every order with a side, which needs <b>hedge mode</b>. The venue
        only switches it with no positions or orders open.
      </span>
      <Button
        size="sm"
        variant="outline"
        className="ml-auto h-7 text-[12px]"
        disabled={enable.isPending}
        onClick={() =>
          enable
            .mutateAsync(account)
            .then(() => toast({ title: "Hedge mode on" }))
            .catch((err: any) => toast({ title: "Not switched", description: said(err).slice(0, 200), variant: "destructive" }))
        }
        data-testid="button-enable-hedge"
      >
        Switch to hedge mode
      </Button>
    </Card>
  );
}

/* ------------------------------ the desk ------------------------------ */

function Desk({ view, trade, setTrade, setAccount, account, env, hedge, free, quote }: { view: View; account: string; env: "live" | "testnet"; hedge: boolean; free: number | null; quote: string; setAccount: (name: string) => void } & Carried) {
  const { toast } = useToast();
  const { data: rules = NO_RULES, isLoading: rulesPending } = useTerminalSymbols(account);
  /** No trading account: the chart alone, on Hyperliquid's markets. */
  const chartOnly = !account;
  // Drawn again: back on the chart that was up.
  // Another account keeps the market and timeframe too; only the ticket starts empty.
  const [was] = useState(() => (view.current && !view.current.account === !account ? view.current : null));
  const [, fromBook] = useRoute("/terminal/:symbol/:account/:side");
  const focusLayout = useLayout().version === "v5";
  const tabKey = scopedKey("edgeline.marketTabs." + account);
  const zooms = useRef(new Map<string,{ spacing: number; offset: number }>());
  const hoverTimer = useRef<number>();
  const cancelWarm = () => window.clearTimeout(hoverTimer.current);
  useEffect(() => cancelWarm, []);
  function prepareTab(m: ReturnType<typeof readMarketTabs>[number]) {
    cancelWarm();
    if (m.symbol === charted && feed === m.feed) return;
    hoverTimer.current = window.setTimeout(() => {
      if (document.hidden) return;
      const pair = narrow ? undefined : groups(markets).find(g => g.left === m || g.right === m);
      const other = pair?.left === m ? pair.right : pair?.left;
      for (const tab of other ? [m, other] : [m]) {
        void queryClient.prefetchQuery({
          ...candlesQuery(tab.symbol,baseOf(tab.interval) ?? "15m",tab.feed), ...drawn, staleTime:55_000,
        });
      }
    },120);
  }
  const [markets, setMarkets] = useState(() => focusLayout ? readMarketTabs(tabKey) : []);
  const [, initialMarket] = useRoute("/terminal/:symbol");
  const [resume] = useState(() => !initialMarket && !fromBook && !was ? lastTab(tabKey, markets) : undefined);
  const [symbol, setSymbol] = useState(was?.symbol ?? trade?.symbol ?? fromBook?.symbol ?? resume?.symbol ?? (chartOnly ? "BTC" : "BTCUSDT"));
  const [interval, setInterval_] = useState<string>(() => was?.interval ?? trade?.tf ?? resume?.interval ?? markets.find((m) => m.symbol === symbol && baseOf(m.interval))?.interval ?? "15m");
  // The trade chosen by hand, kept when the desk is drawn again for the same account.
  const [held, setHeld] = useState<Held | null>(() => (was?.account === account ? was.held ?? null : null));
  useEffect(() => {
    view.current = { account, symbol, interval, held };
  }, [view, account, symbol, interval, held]);
  // The feed timeframe the chart's is built from: itself for the venues' own, a finer one for the owner's (3m from 1m).
  const baseTf = baseOf(interval) ?? "15m";
  const tfFold = baseTf === interval ? null : tfMs(interval);
  const intraday = (tfMs(interval) ?? 0) < 86_400_000;
  const [tfs, setTfsState] = useState(readTimeframes);
  const setTfs = (next: { all: string[]; shown: string[] }) => {
    const v = { all: sortTfs(next.all), shown: sortTfs(next.shown) };
    setTfsState(v);
    saveTimeframes(v);
  };
  const [tfDraft, setTfDraft] = useState("");
  // A workspace or a keyboard shortcut can choose an interval outside the visible strip.
  const tfStrip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = tfStrip.current;
    const active = strip?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (!strip || !active) return;
    const reveal = () => {
      const button = active.getBoundingClientRect(), box = strip.getBoundingClientRect();
      if (button.left < box.left) strip.scrollLeft += button.left - box.left;
      else if (button.right > box.right) strip.scrollLeft += button.right - box.right;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [interval, tfs]);
  // A letter typed on the chart lands here, as on TradingView.
  const symbolInput = useRef<HTMLInputElement>(null);
  const fav = useFavourites();
  // Opened on a market from the Call Sheet (/terminal/BTC): the Binance perpetual when this account has it, else the name as given.
  const routed = initialMarket ?? fromBook;
  // A link from Telegram says whose prices it means (/terminal/BTC@hyperliquid): opened as named.
  const { symbol: asked, from: askedFrom } = routed?.symbol ? marketAsked(decodeURIComponent(routed.symbol)) : { symbol: null, from: null };
  const askedAs = askedFrom ? `${asked}@${askedFrom}` : asked;
  const took = useRef<string | null>(was ? `${askedAs}|${rules.length}` : null);
  useEffect(() => {
    // Back at the plain address: the same market asked for again is news.
    if (!asked) took.current = null;
    if (!asked || took.current === `${askedAs}|${rules.length}`) return;
    // The list of markets came later: only the name asked for is made whole, not a market picked since.
    const seen = took.current?.startsWith(`${askedAs}|`);
    took.current = `${askedAs}|${rules.length}`;
    if (seen && symbol !== asked) return;
    setSymbol(!askedFrom && !chartOnly && rules.some((r) => r.symbol === `${asked}USDT`) ? `${asked}USDT` : asked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, askedAs, askedFrom, rules, chartOnly]);
  // Picked in the search while its address is already open: the address does not change, the market does.
  useEffect(() => {
    const on = (e: Event) => {
      const name = (e as CustomEvent<string>).detail;
      setSymbol(rules.some((r) => r.symbol === `${name}USDT`) ? `${name}USDT` : name);
    };
    window.addEventListener(PICK_MARKET, on);
    return () => window.removeEventListener(PICK_MARKET, on);
  }, [rules]);
  // The level clicked on the chart: what it is and what its coach said, under the chart.
  const [picked, setPickedLevel] = useState<ContextLevel | null>(null);
  // Where the level was clicked, inside the chart's box: the card opens beside it.
  const [pickAt, setPickAt] = useState<{ x: number; y: number } | null>(null);
  const chartBox = useRef<HTMLDivElement | null>(null);
  const setPicked = (l: ContextLevel | null, at?: { x: number; y: number }) => {
    setPickedLevel(l);
    const r = chartBox.current?.getBoundingClientRect();
    setPickAt(l && at && r ? { x: at.x - r.left, y: at.y - r.top } : null);
  };
  // The chart over the whole window, for drawing: Esc or the button again brings the page back.
  const [full, setFull] = useState(false);
  const [showTicket, setShowTicket] = useState(false);
  const [action, setAction] = useState<ManageAction | null>(null);
  // The trades and the coaches' takes: two cards that pop up from the bottom, as the chat does. Remembered.
  const [tradesOpen, setTradesOpen] = useDockOpen("terminal-trades");
  const [newsOpen, setNewsOpen] = useDockOpen("terminal-news");
  const [viewH, setViewH] = useState(() => window.innerHeight);
  /*
   * On a phone the chart is as tall as the screen has room for under the header and its own bar, above the
   * pills: a finger on the chart moves the chart, not the page, so a chart taller than the screen could not
   * be scrolled past. The height follows the screen as it turns.
   */
  const phone = useMediaQuery("(max-width: 639px)");
  // More charts beside this one (TradingView's layouts), on a screen wide enough for them: kept per account.
  const narrow = useMediaQuery("(max-width: 1023px)");
  const [manualLayout, setLayState] = useState<LayoutState>(readLayout);
  const setLay = (next: LayoutState) => {
    setLayState(next);
    saveLayout(next);
  };
  useEffect(() => {
    if (!phone || full) return;
    const size = () => setViewH(window.innerHeight);
    size();
    window.addEventListener("resize", size);
    return () => window.removeEventListener("resize", size);
  }, [phone, full]);
  useEffect(() => {
    if (!full) return;
    const size = () => setViewH(window.innerHeight);
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === "Escape" && !e.defaultPrevented && !(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) setFull(false);
    };
    size();
    window.addEventListener("resize", size);
    window.addEventListener("keydown", key);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("resize", size);
      window.removeEventListener("keydown", key);
      document.body.style.overflow = "";
    };
  }, [full]);
  useEffect(() => setPicked(null), [symbol]);
  const rule = useMemo(() => rules.find((r) => r.symbol === symbol) ?? null, [rules, symbol]);
  // Not a Binance perpetual but one of Hyperliquid's markets, by the venue's own name whatever case was typed: charted, not traded from here.
  const { data: hlNames = NO_NAMES, isFetched: hlFetched } = useHlSymbols(true);
  // "ANT", "Anthropic" or "xyz:ANT" all open xyz:ANT: a name stands for its ticker, a bare ticker finds its book.
  // But for the future a link names as such.
  const asFuture = askedFrom === "sheet" && symbol === asked;
  const hlSymbol = useMemo(() => (rule || asFuture ? null : resolveHlName(symbol, hlNames)), [rule, asFuture, hlNames, symbol]);
  // Neither: a market the Call Sheet reads from its delayed source, the index futures the coaches quote (ES, NQ).
  const sheetSymbol = !rule && !hlSymbol && FUTURES.includes(symbol) ? symbol : null;
  const feed: Feed = hlSymbol ? "hyperliquid" : sheetSymbol ? "sheet" : "binance";
  const charted = rule ? symbol : hlSymbol ?? sheetSymbol;
  const activeKey = feed + "/" + charted;
  const peer = useMemo(() => {
    if (!focusLayout || !charted) return;
    for (const {left, right} of groups(markets)) {
      if (right && tabId(left) === activeKey) return right;
      if (right && tabId(right) === activeKey) return left;
    }
  }, [focusLayout, markets, activeKey, charted]);
  // Pairing is local to the tab. Leaving it restores the manual layout.
  const lay: LayoutState = peer ? {layout:"2h",panes:[{symbol:peer.symbol,tf:peer.interval,link:false}]} : manualLayout;
  const panesShown = narrow ? 0 : extraPanes(lay.layout);
  const twoRows = panesShown > 0 && (lay.layout === "2v" || lay.layout === "4");
  const mainMarket = useMemo(() => ({ charted, feed }), [charted, feed]);
  // The chat's version of the last setup it rated on this market, drawn beside the trader's while switched on.
  const ai = useAiSetups();
  const aiHere = charted ? ai.by[aiMarket(charted)] ?? null : null;
  const candlesQ = useTerminalCandles(charted, baseTf, feed, 60_000, "always");
  // The charts he opens most are learned and kept read ahead: switching to one draws at once.
  useChartHabits(charted, baseTf, feed);
  // The quick switch (Tab): the last charts, the markets with a trade on, the ones opened most.
  const [switching, setSwitching] = useState(false);
  const journalAll = useAllTrades().data;
  // Market tabs remember only the viewing context. Never restore order inputs or confirmations.
  useEffect(() => {
    if (!focusLayout || !charted) return;
    // Settled on, not passed through while a symbol is typed.
    const remember = () => {
      const next = visitMarket(markets, {symbol:charted, interval, feed});
      if (next !== markets) setMarkets(next);
      try { localStorage.setItem(tabKey + ".active", feed + "/" + charted); } catch { /* memory only */ }
    };
    if (markets.some(m => m.symbol === charted && m.feed === feed)) return remember();
    const t = setTimeout(remember, 750);
    return () => clearTimeout(t);
  }, [charted, interval, feed, focusLayout, tabKey, markets]);
  useEffect(() => {
    if (!focusLayout) return;
    try { localStorage.setItem(tabKey, JSON.stringify(markets)); } catch { /* in-memory only */ }
  }, [markets, tabKey, focusLayout]);
  useEffect(() => {
    if (!charted) return;
    const t = setTimeout(() => noteLook({ symbol: charted, feed, interval }), 1_500);
    return () => clearTimeout(t);
  }, [charted, feed, interval]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== "Tab" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      // Preserve keyboard navigation within the book, popovers and other focusable controls.
      if (t && t !== document.body && (t.isContentEditable || t.closest('[tabindex],input,textarea,select,button,a,summary,[role="dialog"]'))) return;
      e.preventDefault();
      setSwitching(true);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  // Folded in the hook: the history once, the live bars on each tick.
  const { candles, live: tapeLive, tick } = useLiveKlines(charted, baseTf, candlesQ.data?.candles ?? [], feed, candlesQ.isPlaceholderData, tfFold);
  const last = candles.length ? candles[candles.length - 1].c : null;
  // The coaches' levels on this symbol, behind the order lines.
  // One coach alone on the chart: picked from the list under it.
  const [solo, setSolo] = useState<string | null>(null);
  useEffect(() => setSolo(null), [symbol]);
  const coach = useCoachLevels(charted, last, feed, solo);
  // A Call Sheet market as this account charts it: the Binance perpetual when it has one, else the name as it is.
  const openMarket = (k: string) => setSymbol(!chartOnly && rules.some((r) => r.symbol === `${k}USDT`) ? `${k}USDT` : k);
  // The open watchlist's markets: first in the strip above the chart while the list beside it is folded.
  const watch = currentList(useWatchlists());
  const onList = listed(watch.rows, charted ?? symbol);
  const pinNow = (sym: string) => changeRows((rows) => toggleMarket(rows, sym));
  // The same markets as a list beside the chart: folded away or open, remembered.
  const [listOpen, setListOpen] = useState(readListOpen);
  useTakenIn(LIST_KEY, () => setListOpen(readListOpen()));
  const foldList = (open: boolean) => {
    setListOpen(open);
    try {
      localStorage.setItem(scopedKey(LIST_KEY), open ? "1" : "0");
    } catch {
      /* Storage blocked: holds for this visit. */
    }
  };
  // Where a listed market is charted from, as opening it would decide.
  const ruled = useMemo(() => new Set(chartOnly ? [] : rules.map((r) => r.symbol)), [rules, chartOnly]);
  const onBinance = useCallback((p: string) => ruled.has(p), [ruled]);
  const listMarket = useCallback((p: string) => resolveMarket(p, hlNames, onBinance, true), [hlNames, onBinance]);
  const pins = useMemo(() => marketsOf(watch).filter((p) => listMarket(p)).slice(0, 40), [watch, listMarket]);
  const listable = useMemo(() => [...FUTURES.map((name) => ({ name, venue: "Futures" })), ...hlNames.map((name) => ({ name, venue: "Hyperliquid" })), ...Array.from(ruled, (name) => ({ name, venue: "Binance" }))], [hlNames, ruled]);
  const stripTickers = useMemo(() => {
    const own = listOpen ? [] : pins.map((p) => ({ instrument: p, at: null as string | null, pinned: true }));
    const rest = coach.tickers.filter((t) => !listed(watch.rows, t.instrument)).map((t) => ({ ...t, pinned: false }));
    return [...own, ...rest];
  }, [pins, watch, coach.tickers, listOpen]);
  const openStrip = (p: string) => {
    const m = listMarket(p);
    if (m) setSymbol(m.charted);
    else openMarket(p);
  };
  useWatchlistKeys(charted, listMarket, (m) => setSymbol(m.charted));
  const switchTo = (r: SwitchRow) => {
    setSwitching(false);
    if (r.feed) setSymbol(r.symbol);
    else openMarket(r.symbol);
    // The timeframe the market was left on.
    if (r.interval && tfs.all.includes(r.interval)) setInterval_(r.interval);
  };
  const switchOpen = useMemo(() => (journalAll ?? []).filter((t) => (t.status === "open" || t.status === "pending") && !t.paper).map((t) => ({ symbol: t.symbol, direction: t.direction })), [journalAll]);
  const switchAll = useMemo(() => [...FUTURES, ...hlNames.map((n) => n.toUpperCase()), ...rules.map((r) => r.symbol)], [hlNames, rules]);
  // The Call Sheet's markets as this account can chart them, for the scan: a Binance perpetual, a Hyperliquid market, or a delayed future.
  // The scan reads the markets looked at last and the ones added to it; the Call Sheet's fill it out. Read afresh on opening.
  const [scanAt, setScanAt] = useState(0);
  const [scanAdded, setScanAdded] = useState(readScanAdded);
  useTakenIn(SCAN_KEY, () => setScanAdded(readScanAdded()));
  const scanMarkets = useMemo(
    () =>
      ((recent) =>
        scanNames(recent, scanAdded, coach.tickers.map((t) => t.instrument)).flatMap((k): { name: string; symbol: string; feed: Feed }[] => {
        // Looked at before: on the market and feed it was looked at on.
        const seen = recent.find((l) => marketKey(l.symbol) === k);
        if (seen && (seen.feed === "binance" || seen.feed === "hyperliquid" || seen.feed === "sheet") && !(chartOnly && seen.feed === "binance")) return [{ name: k, symbol: seen.symbol, feed: seen.feed }];
        if (!chartOnly && rules.some((r) => r.symbol === `${k}USDT`)) return [{ name: k, symbol: `${k}USDT`, feed: "binance" }];
        const hl = hlNames.find((n) => n.toUpperCase() === k);
        if (hl) return [{ name: k, symbol: hl, feed: "hyperliquid" }];
        const builder = hlNames.find((n) => marketKey(n) === k);
        if (builder) return [{ name: k, symbol: builder, feed: "hyperliquid" }];
        return FUTURES.includes(k) ? [{ name: k, symbol: k, feed: "sheet" }] : [];
      }))(readRecent()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [coach.tickers, chartOnly, rules, hlNames, scanAdded, scanAt],
  );
  const phoneBar = focusLayout && phone;
  const [readOpen, setReadOpen] = useState(false);
  const [ind, setInd] = useState<Indicators>(readIndicators);
  const [pinnedLens, pinLens] = useState<Lens | null>(null);
  const [peek, setPeek] = useState<Lens | null>(null);
  const lens = focusLayout ? peek ?? pinnedLens : null;
  const clean = lens === "Clean";
  const onCount = (Object.keys(ind) as (keyof Indicators)[]).filter((k) => ind[k]).length;
  const isDefault = (Object.keys(DEFAULT_INDICATORS) as (keyof Indicators)[]).every((k) => ind[k] === DEFAULT_INDICATORS[k]);
  // "Hide indicators" from the chart's right-click menu: everything off for now, as it was when shown again. Not saved.
  const [indStash, setIndStash] = useState<Indicators | null>(null);
  const toggleIndicators = () => {
    if (indStash) {
      setInd(indStash);
      setIndStash(null);
    } else {
      setIndStash(ind);
      setInd(Object.fromEntries(Object.keys(ind).map((k) => [k, false])) as unknown as Indicators);
    }
  };
  const [hiddenTools, setHiddenTools] = useState<Partial<Indicators>>({});
  const flip = (k: keyof Indicators) => {
    if (phoneBar && k === "read") setReadOpen(!ind.read);
    if (focusLayout && ind[k]) setHiddenTools(prev => ({...prev,[k]:true}));
    setInd((was) => {
      const next = { ...was, [k]: !was[k] };
      try {
        // While they are hidden, the setup underneath is what is saved, with this one changed in it.
        const kept = indStash ? { ...indStash, [k]: next[k] } : next;
        if (indStash) setIndStash(kept);
        localStorage.setItem(IND_KEY(), JSON.stringify({ ...kept, v: SETUP_VERSION }));
      } catch {
        /* not kept */
      }
      return next;
    });
  };
  // The phone's Read shortcut can fold the table without disabling the study.
  // A favourite should reveal that folded table on the very first tap.
  const readFolded = phoneBar && ind.read && !readOpen;
  const toggleFavourite = (key: string) => {
    if (key === "read" && readFolded) setReadOpen(true);
    else flip(key as keyof Indicators);
  };
  // How far price normally travels today, from the day bars: only below the daily chart, where "today" is a stretch of bars.
  // Daily levels: opens and yesterday's value area, on UTC days, so not for the futures (their session is not a UTC day).
  const lvlOn = ind.lvl && intraday && feed !== "sheet";
  const dayQ = useTerminalCandles((ind.atr || ind.atr20 || lvlOn) && intraday ? charted : null, "1d", feed, 60_000);
  const days = dayQ.data?.candles;
  // Today's bar from the day feed can be a quarter minute old: the tape's last price widens it.
  const dayBars = useMemo(() => {
    if (!intraday || !days?.length || last == null) return null;
    const today = days[days.length - 1];
    return [...days.slice(0, -1), { ...today, h: Math.max(today.h, last), l: Math.min(today.l, last) }];
  }, [days, interval, last]);
  const atr = useMemo(() => (ind.atr && dayBars ? dailyAtrLevels(dayBars) : null), [ind.atr, dayBars]);
  // The same on 20 completed days: the "ATR 20, offset 1" setting.
  const atr20 = useMemo(() => (ind.atr20 && dayBars ? dailyAtrLevels(dayBars, 20) : null), [ind.atr20, dayBars]);
  // The lines move only when today makes a new high or low, so they are redrawn only then, not on every tick.
  const atrSig = [atr, atr20].map((a) => (a ? `${a.hi}|${a.lo}|${a.reachedHi}|${a.reachedLo}` : "")).join("/");
  const [look, setLookState] = useState<IndicatorLook>(readLook);
  /* Renko bricks replace the bars on the chart only; the read, ATR and levels stay on the real bars. */
  const renkoOn = look.candleStyle === "renko";
  const chartCandles = useMemo(() => (renkoOn ? renko(candles) : candles), [candles, renkoOn]);
  // The changes made to this market's trades (stop, target, entry moved, part closed): a small grey mark over the
  // bar each was made in, with the coaches' own marks.
  const venueLog = useTerminalLog(true).data;
  const eventMarks = useMemo(() => {
    if (!charted || !venueLog?.length || !chartCandles.length) return [];
    const bars = chartCandles;
    return tradeEvents(venueLog, [charted]).flatMap((e) => {
      let bar = null as (typeof bars)[number] | null;
      for (const k of bars) {
        if (k.t > e.at) break;
        bar = k;
      }
      return bar ? [{ at: e.at, price: bar.h, long: false, text: e.text, color: "#9ca3af" }] : [];
    });
  }, [charted, venueLog, chartCandles]);
  const allMarks = useMemo(() => [...coach.marks, ...eventMarks], [coach.marks, eventMarks]);
  const setLook = (change: Partial<IndicatorLook>) =>
    setLookState((was) => {
      const next = { ...was, ...change };
      try {
        localStorage.setItem(LOOK_KEY(), JSON.stringify({ ...next, v: SETUP_VERSION }));
      } catch {
        /* not kept */
      }
      return next;
    });
  /** Back to the default setup: the default indicators, the band's marks off. */
  const toDefault = () => {
    setInd({ ...DEFAULT_INDICATORS });
    try {
      localStorage.setItem(IND_KEY(), JSON.stringify({ ...DEFAULT_INDICATORS, v: SETUP_VERSION }));
    } catch {
      /* not kept */
    }
    setLook({ markSize: DEFAULT_MARK_SIZE });
  };
  // Bumped to put the Market Read table back in its corner.
  const [readHome, setReadHome] = useState(0);
  // What a Market Read row rests on, drawn while the mouse is on that row.
  const [track, setTrack] = useState<ReadOverlay>(NO_OVERLAY);
  const [scan] = useRoute("/continuations");
  const assist = useRetracementAssist(JSON.stringify([account,feed,charted]), interval, candles,
    !focusLayout || !charted || candlesQ.isPlaceholderData || candlesQ.isError ? "Waiting for current candles"
      : renkoOn ? "Switch to time-based candles" : "", lens != null,
    {symbol,feed,tick,scan,resolve:listMarket,show:m=>setSymbol(m.charted)});
  const assistLines = JSON.stringify(assist.view?.lines ?? []);
  const chartCurves = useMemo(() => assist.view?.curve
    ? [...(track.curves ?? []),assist.view.curve] : track.curves,[assist.view?.curve,track.curves]);
  // 5-minute bars: on 15m the POC of a fast day lands hundreds of dollars off (checked on BTC, 9 Dec).
  const quarterQ = useTerminalCandles(lvlOn ? charted : null, "5m", feed, 300_000);
  // The liquidation map is a switch in the screener's settings, off by default: while it is off it is neither offered nor drawn.
  const liqMapOn = useScreenerSettings().data?.liqMap === true;
  // Coinalyze's free API is for personal use: its panes are offered to the owner only.
  const isOwner = useQuery<SessionResponse>({ queryKey: ["/api/session"] }).data?.user?.isOwner === true;
  const shownIndicators = useMemo(() => INDICATORS.filter(([k]) => (k !== "liqmap" || liqMapOn) && (isOwner || !(POS_PANES as readonly string[]).includes(k))), [liqMapOn, isOwner]);
  // Market flow: OI, funding and the liquidation map from the server; Binance's liquidations live from its stream.
  const flowOn = (ind.oi || ind.cvd || (ind.liqmap && liqMapOn) || ind.liqest) && feed !== "sheet";
  const flowQ = useTerminalFlow(flowOn ? charted : null, baseTf, feed);
  const liveLiqs = useLiveLiquidations(charted, ind.cvd && feed === "binance");
  const flow = useMemo(
    () => (flowOn ? { data: flowQ.data ?? null, liqs: liveLiqs, oi: ind.oi, cvd: ind.cvd && feed === "binance", map: ind.liqmap && liqMapOn, est: ind.liqest } : null),
    [flowOn, flowQ.data, liveLiqs, ind.oi, ind.cvd, ind.liqmap, ind.liqest, feed, liqMapOn],
  );
  // Positioning across exchanges (Coinalyze): asked only while a pane is on; a server without the key draws none.
  const posWanted = isOwner && POS_PANES.some((k) => ind[k]) && feed !== "sheet";
  const posQ = usePositioning(posWanted ? charted : null, interval, feed, posWanted);
  const positioning = useMemo(() => {
    if (!posWanted || posQ.data?.on === false) return null;
    return { data: posQ.data ?? null, panes: { acvd: ind.acvd, tdelta: ind.tdelta, lsr: ind.lsr, netpos: ind.netpos } };
  }, [posWanted, posQ.data, ind.acvd, ind.tdelta, ind.lsr, ind.netpos]);
  const posPanes = positioning ? POS_PANES.filter((k) => positioning.panes[k]).length : 0;
  const flowPanes = (flow?.oi ? 1 : 0) + (flow?.cvd ? 1 : 0) + posPanes + PANE_STUDIES.filter((k) => ind[k]).length;
  // One row of charts, or two (stacked, or the grid of four): a row is half the height then.
  const rowH = twoRows ? (full ? Math.max(200, (viewH - 190) / 2) : 340) : full ? Math.max(320, viewH - (focusLayout && !phone ? 108 : 150)) : phone ? Math.max(300, viewH - 270) : 500;
  const mainH = rowH + (clean ? 0 : 110 * flowPanes);
  const daily = useMemo(() => {
    if (!lvlOn || !days?.length || !quarterQ.data?.candles?.length) return [];
    // Only the opens and yesterday's value area, as his template has them; yesterday's high, low and middle stay off.
    return dailyLevels(days, quarterQ.data.candles).filter((l) => l.kind !== "pdx");
  }, [lvlOn, days, quarterQ.data]);
  const dailySig = daily.map((l) => `${l.name}${l.price}`).join("|");
  // Which of yesterday's levels today has reached: redrawn only when that changes.
  const daySig = useMemo(() => {
    const today = days?.[days.length - 1];
    if (!today) return "";
    const hi = Math.max(today.h, last ?? today.h);
    const lo = Math.min(today.l, last ?? today.l);
    return daily.map((l) => (l.price <= hi && l.price >= lo ? 1 : 0)).join("");
  }, [days, daily, last]);
  // Structure MAs' 4h 200, from the 4h chart's own bars, below the 4h chart only.
  const h4On = ind.ma && (tfMs(interval) ?? 0) < 14_400_000;
  const h4Q = useTerminalCandles(h4On ? charted : null, "4h", feed, 60_000);
  const structure = useMemo(() => (ind.ma ? { h4: h4On && h4Q.data?.candles?.length ? h4Structure(h4Q.data.candles) : null } : null), [ind.ma, h4On, h4Q.data]);
  // Price alerts of this market: lines on the chart, and the price last picked there for a new one.
  const [alertLines, setAlertLines] = useState<ContextLevel[]>([]);
  const chartAlerts = usePriceAlertsOnChart(charted, feed, last, setAlertLines);
  // Setups watched on this market, waiting for their touch: a dashed line at the limit, named on hover (a click on its
  // card fills the ticket), and a box beside the candles as a planned position's. The eye hides both.
  const watchesQ = useWatches();
  const hiddenHere = useChartHidden(symbol);
  const watchHere = useMemo(
    () => (hlSymbol ? (watchesQ.data?.watches ?? []).filter((w) => w.coin === hlSymbol && w.status === "live" && w.state.phase === "waiting" && w.state.entry != null && w.state.stop != null) : []),
    [watchesQ.data, hlSymbol],
  );
  const watchLine = (w: WatchView): ContextLevel => ({ price: w.state.entry!, priceHigh: null, title: w.name, color: "#B2B5BE", fade: 1, dashed: true, dotted: false, zone: false, box: false, src: "watch", about: { label: w.name, note: w.note, idea: "", date: "", at: null, instrument: w.coin } });
  const watchLines = useMemo(() => watchHere.map(watchLine), [watchHere]); // eslint-disable-line react-hooks/exhaustive-deps
  const watchBoxes = useMemo<PlanBox[]>(
    () => watchHere.filter((w) => !hiddenHere.has(levelId(watchLine(w)))).map((w) => ({ side: w.params.long ? "long" : "short", entry: w.state.entry!, stop: w.state.stop!, target: w.state.target })),
    [watchHere, hiddenHere.list], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const pickWatch = (l: ContextLevel) => {
    const w = watchHere.find((x) => x.name === l.title && x.state.entry === l.price) ?? watchHere.find((x) => x.name === l.title);
    if (w) setUpWatch(w);
  };
  const behind = useMemo<ContextLevel[]>(() => {
    const out = [...coach.levels];
    // The indicators' levels are drawn as a coach's are: from the bar they came to be in, a dot where price first
    // reached them, fainter after. Today's ATR bounds start at today's open.
    const today = days?.[days.length - 1];
    const line = (price: number, title: string, reached: boolean, dashed = false): ContextLevel => ({ price, priceHigh: null, title, color: reached ? "#B39DDB" : "#7F8FA6", fade: 1, dashed, dotted: !dashed, zone: false, box: false, src: "atr", ...(today ? { from: today.t } : {}) });
    if (atr) out.push(line(atr.hi, "ATR hi", atr.reachedHi), line(atr.lo, "ATR lo", atr.reachedLo));
    if (atr20) out.push(line(atr20.hi, "ATR20 hi", atr20.reachedHi, true), line(atr20.lo, "ATR20 lo", atr20.reachedLo, true));
    // His Daily levels colours: opens and the POC the key grey, the value area's edges a step fainter; opens dashed.
    for (const l of daily) out.push({ price: l.price, priceHigh: null, title: l.name, color: l.kind === "open" || l.name === "pdPOC" ? "#B2B5BE" : "#868993", fade: 1, dashed: l.kind === "open", dotted: false, zone: false, box: false, src: "daily", from: l.from });
    out.push(...track.lines);
    out.push(...alertLines);
    out.push(...watchLines);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coach.levels, atrSig, dailySig, daySig, track.lines, alertLines, watchLines]);
  // A line of a coach's notes under the pointer: what it names is lit on the chart, his averages at their value now, his "if this, then that" drawn.
  const [saidText, setSaidText] = useState<string | null>(null);
  const saidLines = useMemo(() => (saidText ? [saidText] : []), [saidText]);
  const maValue = useMaValues(saidText ? charted : null, feed, saidLines);
  const saidRead = saidText ? readSaid(saidText, maValue) : null;
  const named = (l: ContextLevel) => !!saidRead && saidRead.prices.some((p) => linkNames({ text: "", ifPrice: p, cond: "above", word: "", targets: [] }, l.price, l.priceHigh));
  const onChartLevels = useMemo(
    () => (saidRead && saidRead.prices.length ? behind.map((l) => (named(l) ? { ...l, fade: 1 } : { ...l, fade: Math.min(l.fade, 0.15) })) : behind),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [behind, saidRead?.prices.join(",")],
  );
  // A level's source for its hover card: the coach by his short name; the indicators name themselves.
  const coachNameOf = (src: string) => coach.all.find((c) => c.id === src)?.name ?? ({ atr: "ATR", daily: "Daily levels", alert: "Alert", watch: "Watching" } as Record<string, string>)[src] ?? src;
  const book = useTerminalBook(account);
  const ticker = useTicker(account, rule ? symbol : null);

  // The journal's own copy of what this terminal has on. The server's stream
  // reads a fill back within the second; this is the net under it, and the
  // refresh of what the page shows.
  const reconcile = useReconcile();
  const reconcileRef = useRef(reconcile);
  reconcileRef.current = reconcile;
  useEffect(() => {
    if (chartOnly) return;
    const tick = () => {
      // Not while the tab is out of sight (the server's own watcher keeps the journal right); at once on return.
      if (document.visibilityState !== "visible") return;
      // Read as it is now, not as it was when the timer was set: one check at a time.
      if (!reconcileRef.current.isPending) reconcileRef.current.mutate();
    };
    tick();
    const id = window.setInterval(tick, 15_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account]);

  const tradeQuery = useTerminalTrades();
  const { data: trades = NO_TRADES } = tradeQuery;
  const mine = useMemo(
    () =>
      trades
        .map((t) => ({ t, ref: parseTerminalRef(t.terminal) }))
        .filter((x): x is { t: TradeWithTags; ref: NonNullable<ReturnType<typeof parseTerminalRef>> } => !!x.ref && x.ref.account === account)
        .filter((x) => x.t.status === "open" || x.t.status === "pending"),
    [trades, account],
  );
  /*
   * Which trade the desk is on. Picked from the book — that also brings its
   * symbol onto the chart — or, failing that, whatever this terminal has on
   * for the chart's symbol. A second ticket can be opened beside it (a hedge
   * on the same symbol, say) without leaving the trade.
   */
  const [ticketToo, setTicketToo] = useState(false);
  /** Counts the trades he chose, picked or took off, so an answer that comes late knows. */
  const choices = useRef(0);
  const live = deskTrade(mine, symbol, {
    held,
    // Closed since, it still holds its place: the controls do not move to another trade by themselves.
    picked: trade?.feed === "binance" && trade.symbol === symbol ? trade.on ?? {} : null,
    side: fromBook?.account === account && fromBook?.symbol === symbol ? fromBook.side : null,
  });
  const compact = focusLayout && !!live && !hlSymbol && !chartOnly;
  const panelOpen = showTicket || (compact && ticketToo);
  const hidePanel = () => {
    setAction(null);
    setShowTicket(false);
    if (compact) setTicketToo(false);
  };
  useEffect(() => {
    setAction(null);
    setShowTicket(false);
  }, [live?.t.id, symbol, full]);
  const select = (x: { t: TradeWithTags; ref: { symbol: string } }) => {
    choices.current++;
    if (trade?.feed === "binance" && trade.on?.id !== x.t.id) setTrade(null);
    setHeld({ symbol: x.ref.symbol, id: x.t.id });
    setSymbol(x.ref.symbol);
    setTicketToo(false);
  };
  useEffect(() => {
    setTicketToo(false);
    // Another market: what was held for the last one is let go.
    setHeld((h) => (h?.symbol === symbol ? h : null));
    if (trade?.gone && trade.symbol !== symbol) setTrade(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);
  useEffect(() => {
    if (ticketToo && live) setSide(live.t.direction === "long" ? "short" : "long");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketToo]);

  // The original stop or target being reached while a trade is on: said once, here and on the desktop.
  const say = useCallback(
    (title: string, body: string, tone: "stop" | "target") => {
      toast({ title, description: body, variant: tone === "stop" ? "destructive" : "default", duration: 15_000 });
      if (notificationsAllowed()) {
        try {
          new Notification(title, { body, tag: title });
        } catch {
          /* no desktop notifications here */
        }
      }
    },
    [toast],
  );
  usePlanAlerts(mine, say);

  /* ---------------- the ticket ---------------- */
  const [side, setSide] = useState<"long" | "short">("long");
  const [entryType, setEntryType] = useState<"market" | "limit">("market");
  // A new symbol is a new drawing, and its price is its own: these start empty on each market.
  const { entry: typedEntry, setEntry, stop, setStop, targets, setTargets, qty, setQty } = useTicketFields(symbol);
  const [sizeMode, setSizeMode] = useState<"risk" | "qty">("risk");
  const [risk, setRisk] = useState("50");
  const [leverage, setLeverage] = useState("5");
  const [confirm, setConfirm] = useState(false);
  // Real money asks for a word, not a click: a second click is a reflex.
  const [typed, setTyped] = useState("");
  // However it closes, the word goes with it: the next plan asks for it again.
  const closeConfirm = () => {
    setConfirm(false);
    setTyped("");
  };
  const armedToSend = env !== "live" || typed.trim().toUpperCase() === "SEND";

  // A market entry is priced where the market is; the field follows the tape.
  // A limit starts there too, as a line to drag — not as a blank to fill.
  // While a new market's bars load the chart still holds the last one's: neither takes that price.
  const ownBars = candlesQ.isPlaceholderData ? undefined : candlesQ.data?.candles;
  const marketAt = ownBars ? last : null;
  const limitAt = ownBars?.[ownBars.length - 1]?.c ?? null;
  // On a market this ticket cannot trade (Hyperliquid, a future) the price is read, not stored: storing it drew the whole page a second time on every tick.
  const untraded = !rule && entryType === "market" && marketAt != null;
  const entry = untraded ? String(marketAt) : typedEntry;
  useEffect(() => {
    if (untraded) return;
    if (entryType === "market" && marketAt != null) setEntry(String(marketAt));
    if (entryType === "limit" && limitAt != null) setEntry((e) => (numOrNull(e) == null ? String(limitAt) : e));
  }, [untraded, entryType, marketAt, limitAt, symbol]);

  /*
   * How far a stop sits when it is added from the chart: about two bars'
   * worth of range, which is what a stop that is not inside the noise has
   * to be. The target is twice that. Both are a starting line to drag.
   */
  const typicalRange = useMemo(() => {
    const recent = candles.slice(-20);
    if (recent.length === 0) return null;
    return recent.reduce((s, k) => s + (k.h - k.l), 0) / recent.length;
  }, [candles]);
  const snap = (p: number) => (rule ? Number(p.toFixed(Math.max(0, Math.round(-Math.log10(rule.tickSize))))) : p);
  const entryActions = useMemo(() => {
    if (live && !ticketToo) return null;
    const e = numOrNull(entry);
    if (e == null) return null;
    const dist = Math.max(typicalRange != null ? typicalRange * 2 : e * 0.005, rule?.tickSize ?? 0);
    const dir = side === "long" ? 1 : -1;
    return {
      price: e,
      hasSl: numOrNull(stop) != null,
      hasTp: numOrNull(targets[0] ?? "") != null,
      onSl: () => setStop(String(snap(e - dir * dist))),
      onTp: () => {
        const s = numOrNull(stop);
        const risk = s != null ? Math.abs(e - s) : dist;
        setTargets((xs) => [String(snap(e + dir * risk * 2)), ...xs.slice(1)]);
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, ticketToo, entry, stop, targets, side, typicalRange, rule]);
  const planFor = useCallback(
    (forSide: "long" | "short"): TerminalPlan | null => {
      const e = numOrNull(entry);
      const s0 = numOrNull(stop);
      if (e == null || s0 == null) return null;
      return {
        symbol,
        side: forSide,
        entryType,
        entryPrice: e,
        stop: s0,
        targets: targets.map(numOrNull).filter((x): x is number => x != null),
        riskDollars: sizeMode === "risk" ? numOrNull(risk) : null,
        qty: sizeMode === "qty" ? numOrNull(qty) : null,
        leverage: Number(leverage) || 0,
      };
    },
    [symbol, entryType, entry, stop, targets, sizeMode, risk, qty, leverage],
  );
  const plan = useMemo(() => planFor(side), [planFor, side]);
  const sized = plan && rule ? sizePlan(plan, rule) : null;
  // Both buttons are live at once, as on the venue: each is sized for its own side.
  const sizedFor = (forSide: "long" | "short") => {
    const pl = planFor(forSide);
    return pl && rule ? sizePlan(pl, rule) : null;
  };
  const sizedLong = sizedFor("long");
  const sizedShort = sizedFor("short");
  // The side the drawing implies: a stop under the entry is a long's.
  useEffect(() => {
    const e = numOrNull(entry);
    const s0 = numOrNull(stop);
    if (e != null && s0 != null && s0 !== e) setSide(s0 < e ? "long" : "short");
  }, [entry, stop]);

  // On a Hyperliquid market the lines and their drags belong to its own desk (components/hl-desk.tsx).
  const hlDesk = useRef<HlDeskHandle>(null);
  /*
   * What the chart has drawn, read at the moment an order goes out (not on every tick): the levels its entry may
   * sit on, kept with the trade (shared/entry-context.ts).
   */
  const chartNowRef = useRef<() => ChartNow>(() => ({ tf: null, levels: [], fibs: [] }));
  chartNowRef.current = () => {
    const vw = ind.vwap && candles.length && (tfMs(interval) ?? Infinity) <= VWAP_MAX_BAR[look.vwapFrom] ? sessionVwap(candles, look.vwapFrom) : [];
    const ma = ind.ma && candles.length ? structureMAs(candles, null)[candles.length - 1] : null;
    const h4 = structure?.h4?.length ? structure.h4[structure.h4.length - 1].v : null;
    const { levels, fibs } = levelsFromChart({
      context: behind,
      sourceName: coachNameOf,
      drawings: snapRef.current?.().drawings ?? [],
      vwap: vw.length ? { value: vw[vw.length - 1], from: look.vwapFrom } : null,
      mas: [...(ma ? [{ name: "MA100", value: ma.ma100 }, { name: "MA200", value: ma.ma200 }, { name: "MA300", value: ma.ma300 }] : []), ...(h4 != null ? [{ name: "4h MA200", value: h4 }] : [])],
    });
    return { tf: interval, levels, fibs, setupAt:assist.setupAt };
  };
  const chartNow = useCallback(() => chartNowRef.current(), []);
  const [hlLines, setHlLines] = useState<Level[]>([]);
  const [planBox, setPlanBox] = useState<PlanBox | null>(null);
  const [keptBoxes, setKeptBoxes] = useState<PlanBox[]>([]);
  /*
   * "Set it up": a trade handed to the ticket (the dollar button on a drawn long or short, on the AI's version,
   * or in the chat). The chart goes to its market first; the ticket takes it once that market is the one charted.
   */
  const [handed, setHanded] = useState<(TradeSetup & { n: number }) | null>(null);
  useEffect(() => {
    const take = () => {
      const s = takeSetup();
      if (!s) return;
      setHanded((was) => ({ ...s, n: (was?.n ?? 0) + 1 }));
      if (!charted || aiMarket(charted) !== aiMarket(s.coin)) openMarket(s.coin.toUpperCase().replace(/(USDT|USDC)$/, ""));
    };
    take();
    window.addEventListener(SETUP_EVENT, take);
    return () => window.removeEventListener(SETUP_EVENT, take);
  }, [charted]); // eslint-disable-line react-hooks/exhaustive-deps
  const handedHere = handed && charted && aiMarket(charted) === aiMarket(handed.coin) ? handed : null;
  // A trade handed over to be set up opens the trades card, where its ticket is.
  useEffect(() => {
    if (handedHere && hlSymbol) setTradesOpen(true);
  }, [handedHere?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  // On a Binance market the same hand-over fills that account's own ticket.
  useEffect(() => {
    if (!handedHere || hlSymbol) return;
    setSide(handedHere.side);
    setEntryType("limit");
    setEntry(String(handedHere.entry));
    setStop(String(handedHere.stop));
    setTargets([handedHere.target != null ? String(handedHere.target) : ""]);
  }, [handedHere?.n, hlSymbol]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------------- the chart's lines ---------------- */
  const liveBrackets = useMemo(() => bracketsOf(live?.ref ?? null, book.data?.orders ?? []), [live, book.data]);
  const levels = useMemo<Level[]>(() => {
    const drawn: Level[] = [];
    if (!live || ticketToo) {
      const e = numOrNull(entry);
      const s0 = numOrNull(stop);
      if (e != null) drawn.push({ price: e, label: entryType === "market" ? `${side} · market` : `${side} · limit`, color: "entry", dashed: entryType === "market", field: entryType === "limit" ? "entryPrice" : undefined });
      if (s0 != null) drawn.push({ price: s0, label: "stop", color: "stop", dashed: true, field: "initialStop" });
      const t1 = numOrNull(targets[0] ?? "");
      if (t1 != null) drawn.push({ price: t1, label: "target", color: "target", dashed: true, field: "initialTarget" });
      targets.slice(1).forEach((t) => {
        const v = numOrNull(t);
        if (v != null) drawn.push({ price: v, label: "target", color: "target", dashed: true, faint: true });
      });
    }
    if (live) {
      const t = live.t;
      // With a ticket open beside it, the live trade's lines are shown but not dragged: the drag belongs to the drawing.
      const drag = !ticketToo;
      const out: Level[] = [
        t.status === "pending"
          ? { price: t.entryPrice, label: "entry · resting", color: "entry", dashed: true, field: "entryPrice" }
          : { price: t.entryPrice, label: "entry", color: "entry", dashed: false },
      ];
      const waiting = live.ref.armOnFill;
      const pos = t.status === "open" && book.data?.positions.find(p => p.symbol === live.ref.symbol && p.positionSide === live.ref.positionSide);
      const basis = { entry: pos && pos.entryPrice || t.entryPrice, size: pos ? Math.abs(pos.amt) : t.size, long: t.direction === "long", stop: live.ref.idea?.stop ?? t.initialStop };
      if (liveBrackets.stop) out.push({ price: liveBrackets.stop.stopPrice!, label: "stop", color: "stop", dashed: false, basis, field: drag ? "initialStop" : undefined });
      else if (waiting) out.push({ price: Number(waiting.stop.stopPrice), label: "stop · on fill", color: "stop", dashed: true, basis, field: drag ? "initialStop" : undefined });
      else if (t.initialStop != null) out.push({ price: t.initialStop, label: "stop · not resting", color: "stop", dashed: true, faint: true });
      if (liveBrackets.targets.length) for (const o of liveBrackets.targets) out.push({ price: o.stopPrice!, label: o.closePosition ? "target" : `take ${num(o.origQty)}`, color: "target", dashed: false, field: drag && o.closePosition ? "initialTarget" : undefined });
      else if (waiting) for (const o of waiting.targets) out.push({ price: Number(o.stopPrice), label: "target · on fill", color: "target", dashed: true, field: drag ? "initialTarget" : undefined });
      if (!drag) out[0] = { ...out[0], field: undefined };
      return [...out.map((l) => (ticketToo ? { ...l, faint: true } : l)), ...drawn];
    }
    return drawn;
  }, [live, book.data, ticketToo, liveBrackets, entry, stop, targets, entryType, side]);

  // The trade a lens looks at: the plan or trade picked, else the only one on.
  const onBoxes = keptBoxes.filter((b) => b.open);
  const inspected = planBox ?? (onBoxes.length === 1 ? onBoxes[0] : null);
  // The disabled form seeds a market price even on delayed futures. That is neither an entry nor a trade direction.
  const delayedChart = focusLayout && !!sheetSymbol && !live;
  const inspectSide = delayedChart ? undefined : hlSymbol ? inspected?.side : live && !ticketToo ? live.t.direction : numOrNull(entry) ? side : undefined;
  const inspectEntry = delayedChart ? undefined : hlSymbol ? inspected?.entry : live && !ticketToo ? live.t.entryPrice : numOrNull(entry) ?? undefined;
  const swing = useMemo(() => !focusLayout || candlesQ.isPlaceholderData ? null :
    inspectSwing(candles,coach.levels,inspectSide === "short" || inspectSide === "long" ? inspectSide : undefined,inspectEntry),
    [focusLayout,candlesQ.isPlaceholderData,candles,coach.levels,inspectSide,inspectEntry]);
  const chartLines = delayedChart ? NO_TICKET_LINES : hlSymbol ? hlLines : levels;
  // The trade this was opened with, on its own market: its box and lines beside what the Terminal draws itself.
  const carried = trade && !trade.gone && trade.symbol === charted && trade.feed === feed ? trade : null;
  const drawnBoxes = hlSymbol ? (planBox ? [...keptBoxes, planBox] : keptBoxes) : [];
  const added = carried && beside(carried, chartLines, drawnBoxes);
  const addedKey = JSON.stringify(added?.lines ?? []);
  const allLines = useMemo(() => (addedKey === "[]" ? chartLines : [...chartLines, ...(JSON.parse(addedKey) as Level[])]), [chartLines, addedKey]);
  // Off the chart; the desk stays on the trade it is on.
  const takeOff = () => {
    choices.current++;
    if (live || trade?.feed === "binance") setHeld({ symbol, id: live?.t.id ?? null });
    setTrade(null);
  };
  // A trade picked in the list goes on the chart, on its own market; picked again, it comes off.
  const pickTrade = (picked: TradeView, row: TradeRow) => {
    if (carried?.key === picked.key) return takeOff();
    const to = pickOf(row, hlNames, !hlFetched || rulesPending, (s) => rules.some((r) => r.symbol === s));
    if (!to) return;
    choices.current++;
    setTrade(to.at && { ...picked, ...to.at, on: to.on, tf: interval, frame: "full" });
    setHeld(null);
    setTicketToo(false);
    setSymbol(to.symbol);
    if (to.account && to.account !== account) {
      // The desk is drawn again for that account, on this market.
      view.current = { account: to.account, symbol: to.symbol, interval };
      setAccount(to.account);
    }
  };
  const hereNames = useMemo(() => (hlSymbol ? levelInstruments("hyperliquid", hlSymbol) : NO_NAMES), [hlSymbol]);
  // Read only while it is open: every account is asked for it.
  const allTrades = tradesOpen && <Suspense fallback={null}><AllTrades here={hereNames} shown={carried?.key ?? null} onPick={pickTrade} onOpen={openMarket} /></Suspense>;
  // The chart draws its levels anew whenever they change, so they change only when what is shown does, not on every
  // tick (the swing) or every step of a line being dragged (what is near it).
  const lensLines = swing && (lens === "Fib" ? swing.lines : lens === "Overlap" ? swing.zones.filter(z => z.names.length).map(z => z.shade) : null);
  const lensKey = lensLines ? JSON.stringify(lensLines) : "";
  const nearKey = focusLayout ? onChartLevels.flatMap((l,i) => chartLines.some(t => Math.abs(t.price-l.price) <= t.price * 0.0005) ? [i] : []).join() : "";
  const visibleContext = useMemo(() => {
    if (!focusLayout) return onChartLevels;
    const near = new Set(nearKey.split(",").filter(Boolean).map(Number));
    const base = onChartLevels.flatMap((l,i) => {
      if (l.src === "alert") return [l];
      if (clean) return [];
      if (l.src === "watch") return [l];
      return near.has(i) || l.earlier || lens === "Fib" || lens === "Overlap" ? [{ ...l, fade: Math.min(l.fade,0.22) }] : [l];
    });
    return lensLines ? base.concat(lensLines) : assist.view ? base.concat(assist.view.lines) : base;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[nearKey,lensKey,assistLines,onChartLevels,focusLayout,clean,lens]);
  const hint = useMemo(() => {
    if (candlesQ.isPlaceholderData) return null;
    if (lens === "Trend") return structureRead(candles) || "Waiting for structure";
    if (lens !== "Fib" && lens !== "Overlap") return null;
    if (!swing) return "No confirmed swing";
    if (lens === "Fib") return "Auto · " + interval + " · " + num(swing.start.price) + " → " + num(swing.end.price) + " · " + swing.cue;
    return swing.zones.filter(z => z.names.length).map(z => z.gap.toFixed(2) + "% · " + z.names.map(coachNameOf).join(" + ")).join(" / ") || "No pocket overlap";
  },[lens,swing,candles,candlesQ.isPlaceholderData,coach.all,interval]);

  /*
   * The chart as the chat sees it: the market and timeframe, the read, the order lines, the coaches' levels and
   * trades with their words, what was drawn, and a picture. Asked for only when a question is sent.
   */
  const snapRef = useRef<null | (() => { canvas: HTMLCanvasElement | null; drawings: { kind: string; points: { time: number; price: number }[]; text?: string; stopLevel?: number; profitLevel?: number }[]; from: number | null; to: number | null })>(null);
  const screenRef = useRef<() => ChartScreen | null>(() => null);
  screenRef.current = () => {
    if (!charted || !candles.length) return null;
    const snap = snapRef.current?.() ?? null;
    const px = (v: number) => (Math.abs(v) >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(+v.toPrecision(6)));
    const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ");
    const near = last == null ? behind : [...behind].sort((a, b) => Math.abs(a.price - last) - Math.abs(b.price - last)).slice(0, 40);
    const said = coach.said.map((c) => `- ${c.name}: ${biasText(c.bias)}${c.lead ? ` · ${c.lead}` : ""}`);
    const namedLevels = (): CheckLevel[] =>
      behind.map((l) => {
        const who = l.src && !["atr", "daily", "read"].includes(l.src) ? coach.all.find((c) => c.id === l.src)?.name ?? l.src : "";
        const what = l.title || l.about?.label || (l.box ? "box" : "level");
        return { price: l.price, high: l.priceHigh, name: who ? `${what} (${who}${l.about?.inferred ? ", inferred" : ""})` : what };
      });
    const lines = [
      `${charted} (${feed}) on the ${interval} chart · last ${last != null ? px(last) : "?"}`,
      snap?.from != null && snap.to != null ? `On screen: ${day(snap.from)} to ${day(snap.to)} UTC` : "",
      `Read on this timeframe: ${readLine(charted, interval, readTimeframe(candles))}`,
      atr ? `Daily ATR band: ${px(atr.lo)} – ${px(atr.hi)}${atr.reachedHi ? " (high reached)" : ""}${atr.reachedLo ? " (low reached)" : ""}` : "",
      hlSymbol ? "" : chartLines.length ? `Order lines:\n${chartLines.map((l) => `- ${l.label} ${px(l.price)}`).join("\n")}` : "No order ticket filled in.",
      near.length ? `Levels on the chart, nearest first:\n${near.map((l) => `- ${l.title || (l.box ? "box" : "level")} ${px(l.price)}${l.priceHigh != null ? `–${px(l.priceHigh)}` : ""}${l.src && !["atr", "daily", "read"].includes(l.src) ? ` (${coach.all.find((c) => c.id === l.src)?.name ?? l.src}${l.about?.inferred ? ", inferred" : l.about?.fromChart ? ", from his chart" : ""})` : ""}${l.about?.note ? `: ${l.about.note.slice(0, 160)}` : ""}`).join("\n")}` : "",
      coach.marks.length ? `Coaches' running trades:\n${coach.marks.map((m) => `- ${m.text} from ${px(m.price)}`).join("\n")}` : "",
      said.length ? `What the coaches say on this market:\n${said.join("\n")}` : "",
      (() => {
        // The order ticket, when it holds an entry and a stop, measured the same way.
        const e = numOrNull(entry);
        const s0 = numOrNull(stop);
        if (live || e == null || s0 == null) return "";
        const setup: CheckSetup = { symbol: charted, side, entry: e, stop: s0, targets: targets.map(numOrNull).filter((x): x is number => x != null), entryType, interval };
        const wrong = setupProblems(setup);
        return `My order ticket, measured:\n${(wrong.length ? wrong : setupFacts(setup, namedLevels(), atr?.atr ?? null, last)).map((x) => `- ${x}`).join("\n")}`;
      })(),
      ...(snap?.drawings ?? []).flatMap((d) => {
        // A position drawn with the tool, measured against every level on the chart, in R.
        const p = positionOf({ kind: d.kind, points: d.points, style: { stopLevel: d.stopLevel, profitLevel: d.profitLevel } });
        if (!p) return [];
        const setup: CheckSetup = { symbol: charted, side: p.side, entry: p.entry, stop: p.stop, targets: [p.target], entryType: "limit", interval };
        const wrong = setupProblems(setup);
        return [`My drawn ${p.side}, measured:\n${(wrong.length ? wrong : setupFacts(setup, namedLevels(), atr?.atr ?? null, last)).map((x) => `- ${x}`).join("\n")}`];
      }),
      snap?.drawings.length ? `What I drew:\n${snap.drawings.map((d) => `- ${d.kind}: ${d.points.map((p) => `${px(p.price)} at ${day(p.time)}`).join(" → ")}${d.text ? ` "${d.text}"` : ""}`).join("\n")}` : "I drew nothing.",
      // Last, so a long message is cut here first: the candles on screen, as the chart draws them.
      screenCandles(candles, snap?.from ?? null, snap?.to ?? null, interval, px),
    ].filter(Boolean);
    const data = snap?.canvas ? canvasJpeg(snap.canvas) : null;
    return { title: `${charted} ${interval}`, text: lines.join("\n"), image: data ? { media: "image/jpeg", data } : null };
  };
  useEffect(() => setChartScreen(() => screenRef.current()), []);

  const move = useMoveBracket();
  const moveEntry = useMoveEntry();
  const onLevel = (field: LevelField, price: number, done: boolean) => {
    const p = rule ? Number(price.toFixed(Math.max(0, Math.round(-Math.log10(rule.tickSize))))) : price;
    if (live && !ticketToo) {
      if (!done) return;
      if (field === "entryPrice" && live.t.status === "pending") {
        moveEntry
          .mutateAsync({ tradeId: live.t.id, price: p })
          .then(() => toast({ title: "Entry moved", description: `${symbol} resting at ${num(p)}.` }))
          .catch((err: any) => toast({ title: "Not moved", description: said(err).slice(0, 200), variant: "destructive" }));
        return;
      }
      const kind = field === "initialStop" ? "stop" : field === "initialTarget" ? "target" : null;
      if (!kind) return;
      move
        .mutateAsync({ tradeId: live.t.id, kind, price: p })
        .then(() => toast({ title: kind === "stop" ? "Stop moved" : "Target moved", description: `${symbol} ${kind} now ${num(p)}.` }))
        .catch((err: any) => toast({ title: "Not moved", description: said(err).slice(0, 200), variant: "destructive" }));
      return;
    }
    if (field === "entryPrice") setEntry(String(p));
    else if (field === "initialStop") setStop(String(p));
    else if (field === "initialTarget") setTargets((xs) => [String(p), ...xs.slice(1)]);
  };

  /* ---------------- sending ---------------- */
  const send = useSendPlan();
  async function doSend() {
    if (!plan) return;
    const before = choices.current;
    try {
      const now = chartNowRef.current();
      const context = buildEntryContext({ market: symbol, tf: now.tf, setup:now.setupAt?.(plan.entryPrice,plan.side), side: plan.side, entry: plan.entryPrice, stop: plan.stop, target: plan.targets[0] ?? null, levels: now.levels, fibs: now.fibs, tick: rule?.tickSize ?? null });
      const r = await send.mutateAsync({ account, plan, gate: gatePassFor(gateKey) ?? undefined, context });
      closeConfirm();
      if (r.refused.length) {
        toast({
          title: "Sent — but the venue refused part of it",
          description: r.refused.map((x) => `${x.which}: ${x.reason}`).join(" · ").slice(0, 300),
          variant: "destructive",
        });
      } else {
        toast({ title: `${side === "long" ? "Long" : "Short"} ${symbol} sent`, description: `${r.sized.qty} ${rule?.baseAsset ?? ""} · stop ${num(plan.stop)}${plan.targets.length ? ` · target ${num(plan.targets[0])}` : ""}. Logged as trade #${r.trade.id}.` });
      }
      setStop("");
      setTargets([""]);
      setTicketToo(false);
      // The answer can come after he moved on: then what he chose since stands.
      if (choices.current === before && view.current?.symbol === symbol) setHeld({ symbol, id: r.trade.id });
    } catch (err: any) {
      toast({ title: "Not sent", description: said(err).slice(0, 300), variant: "destructive" });
    }
  }

  const sizingHint = !rule ? (rulesPending ? "Loading markets…" : "Select an available market.")
    : numOrNull(entry) == null ? (entryType === "market" ? "Waiting for a market price…" : "Enter a limit price.")
    : "Draw or enter a stop to size the trade.";

  const tk = ticker.data;
  const up = (tk?.changePct ?? 0) >= 0;
  const fundingIn = tk?.nextFundingTime ? Math.max(0, tk.nextFundingTime - Date.now()) : null;
  const hhmmss = (ms: number) => {
    const t = Math.floor(ms / 1000);
    return `${String(Math.floor(t / 3600)).padStart(2, "0")}:${String(Math.floor((t % 3600) / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
  };
  const maxQty = (forSide: "long" | "short") => {
    const e = numOrNull(entry);
    if (free == null || e == null || !rule) return null;
    void forSide;
    const q = (free * (Number(leverage) || 1)) / e;
    return Math.floor(q / rule.stepSize) * rule.stepSize;
  };
  /*
   * The gate before Send: green for this symbol within ten minutes, or asked
   * now. The answers ride along with the plan and land on the trade.
   */
  const prefs = usePrefs();
  const [gateFor, setGateFor] = useState<"long" | "short" | null>(null);
  const gateKey = `${account}:${symbol}`;
  const arm = (forSide: "long" | "short") => {
    setSide(forSide);
    if (prefs.gate.terminal && !gatePassFor(gateKey)) {
      setGateFor(forSide);
      return;
    }
    setConfirm(true);
  };

  // Hundreds of names to look up: put together when the lists change, not on every tick of the price.
  const symbolOptions = useMemo(
    () => (
      <datalist id="terminal-symbols">
        {rules.slice(0, 400).map((r) => (
          <option key={r.symbol} value={r.symbol} />
        ))}
        {FUTURES.map((n) => (
          <option key={`fut-${n}`} value={n} label="Futures, 15 min late" />
        ))}
        {hlNames.map((n) => (
          <option key={`hl-${n}`} value={n.toUpperCase()} label="Hyperliquid" />
        ))}
        {Object.entries(SYMBOL_ALIASES).map(([name, t]) => {
          const hl = resolveHlName(t, hlNames);
          return hl ? <option key={`alias-${name}`} value={name} label={hl} /> : null;
        })}
      </datalist>
    ),
    [rules, hlNames],
  );
  // The same functions from one tick to the next, always doing what the latest drawing of the page would.

  const listOpenRow = useSteady((m: ListMarket) => setSymbol(m.charted));
  const listFold = useSteady(() => foldList(false));
  const listUnfold = useSteady(() => foldList(true));
  const [toolsOpen, setToolsOpen] = useState(false);
  const fullButton = (
    <button
      type="button"
      onClick={() => setFull((f) => !f)}
      className={`${phoneBar ? "" : phone ? "order-last ml-auto" : "order-last"} grid size-9 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground sm:size-7`}
      title={full ? "Leave full screen (Esc)" : focusLayout ? "Full screen · double-click empty chart space · Shift + double-click for HL management" : "Full screen"}
      aria-label={full ? "Leave full screen" : "Full screen"}
      aria-pressed={full}
      data-testid="terminal-fullscreen"
    >
      {full ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
    </button>
  );
  const defaultButton = <button
    type="button"
    onClick={toDefault}
    aria-pressed={isDefault}
    title="The default setup: band, volume, MAs, volume profile, daily levels, VWAP, ATR and the Market Read"
    className={`rounded px-1.5 py-0.5 text-[12px] leading-5 transition-colors ${isDefault ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
    data-testid="terminal-indicators-default"
  >
    Default
  </button>;
  const quoteStats = tk && <>
    <Tick k="Mark" v={tk.mark != null ? num(tk.mark) : "—"} />
    <Tick k="24h change" v={tk.changePct != null ? `${tk.change != null ? num(tk.change) : ""} ${tk.changePct >= 0 ? "+" : ""}${tk.changePct.toFixed(2)}%` : "—"} tone={tk.changePct == null ? "" : up ? UP : DOWN} />
    <Tick k="Funding / countdown" v={`${tk.fundingRate != null ? `${(tk.fundingRate * 100).toFixed(4)}%` : "—"}${fundingIn != null ? ` / ${hhmmss(fundingIn)}` : ""}`} />
  </>;
  const newsClose = useSteady(() => setPicked(null));

  const watchlist = (handle?: React.ReactNode) => <Watchlist handle={handle} charted={charted} resolve={listMarket}
    ready={hlFetched && hlNames.length > 0} onBinance={onBinance} markets={listable} onOpen={listOpenRow} onFold={listFold} />;
  const oldQuote = (candlesQ.isError || candlesQ.isPaused) && !tapeLive;
  const quoteBar = (
    <div className={focusLayout ? "flex min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 bg-card px-2 py-1 text-xs max-[359px]:!gap-x-0.5 sm:max-w-[75%] sm:border-r" : "flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 bg-card px-3 py-1.5"} data-testid="bar-terminal-ticker">
      {/* Fullscreen covers the page header. Keep the account outside the scrolling market tabs. */}
      {focusLayout && full && account && (
        <span className={`min-w-0 text-xs font-medium [overflow-wrap:anywhere] max-sm:basis-full ${env === "live" ? "text-amber-500" : "text-muted-foreground"}`}>
          {account} · {env === "live" ? "LIVE" : "Testnet"}
        </span>
      )}
      <div className="flex min-w-0 items-center">
        <Input
          ref={symbolInput}
          aria-label="Market symbol"
          list="terminal-symbols"
          value={symbol}
          onChange={(e) => setSymbol(e.target.value.toUpperCase().trim())}
          className={`h-8 min-w-0 rounded-sm border-0 bg-transparent px-1 py-0 font-display font-semibold uppercase shadow-none hover:bg-secondary focus-visible:bg-background focus-visible:ring-ring ${focusLayout ? "w-24 text-base focus:w-32 md:text-base" : "w-28 text-lg md:text-lg"}`}
          title={symbol}
          spellCheck={false}
          data-testid="input-terminal-symbol"
        />
        <button type="button" onClick={() => setSwitching(true)} className="grid size-8 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring sm:size-7" title="Switch chart (Tab)" aria-label="Switch chart" data-testid="button-quick-switch">
          <ArrowLeftRight className="h-3.5 w-3.5" />
        </button>
        {(charted ?? symbol) && (
          <button type="button" onClick={() => pinNow(charted ?? symbol)} aria-pressed={onList} className={`grid size-8 shrink-0 place-items-center rounded-sm transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring sm:size-7 ${onList ? "text-foreground" : "text-muted-foreground"}`} title={onList ? "Take off the list" : "Add to the list"} data-testid="button-pin-market">
            {onList ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
          </button>
        )}
        {symbolOptions}
      </div>
      {/* The chart can hold the previous market while loading. Never quote that price beside the new symbol. */}
      {candlesQ.isPlaceholderData ? (
        <span role="status" className="text-xs text-muted-foreground">Updating…</span>
      ) : last != null && (
        <span className={`flex min-w-0 flex-col border-l border-border pl-3 leading-tight ${focusLayout ? "sm:flex-row sm:items-baseline sm:gap-1.5" : ""}`} data-testid="text-terminal-last">
          <span className={(focusLayout && sheetSymbol) || oldQuote ? "text-xs text-amber-500" : "text-xs text-muted-foreground"}>
            {!focusLayout && !oldQuote && "Last · "}{oldQuote ? "Last known" : sheetSymbol ? (focusLayout ? "15m delayed" : "Delayed") : tapeLive ? "Live" : "Polling"}
          </span>
          <span className={`break-all font-mono font-medium tabular-nums ${focusLayout ? "order-first text-sm" : "text-base"}`}>
            {num(last)}
          </span>
        </span>
      )}
      {tk && (
        <>
          {focusLayout ? (
            <Popover>
              <PopoverTrigger asChild>
                <button type="button" className="grid size-8 place-items-center rounded-sm text-muted-foreground hover:bg-secondary hover:text-foreground sm:size-7" aria-label="Market details" title="Market details">
                  <ChevronDown size={13}/>
                </button>
              </PopoverTrigger>
              <PopoverContent className="grid w-72 grid-cols-2 gap-3 p-3" align="start">
                {quoteStats}
                {free != null && <div className="sm:hidden"><Tick k={`Free (${quote})`} v={num(free)} /></div>}
                <Tick k="High" v={tk.high != null ? num(tk.high) : "—"} />
                <Tick k="Low" v={tk.low != null ? num(tk.low) : "—"} />
                <Tick k={`Volume (${quote})`} v={tk.quoteVolume != null ? fmtAmount(tk.quoteVolume, 0) : "—"} />
              </PopoverContent>
            </Popover>
          ) : (
            <div className="flex w-full flex-wrap gap-x-5 gap-y-1 border-t border-border pt-1.5 sm:contents" role="group" aria-label="Market statistics">
              {quoteStats}
              <Tick k="24h high" v={tk.high != null ? num(tk.high) : "—"} />
              <Tick k="24h low" v={tk.low != null ? num(tk.low) : "—"} />
              <Tick k={`24h vol (${quote})`} v={tk.quoteVolume != null ? fmtAmount(tk.quoteVolume, 0) : "—"} />
            </div>
          )}
        </>
      )}
      {carried && (
        <span className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 tabular-nums [overflow-wrap:anywhere]" data-testid="terminal-carried-trade">
          <span className={`capitalize ${carried.side === "long" ? "text-gain" : "text-loss"}`}>{carried.side}</span>
          <span className={carried.stale ? "text-amber-500" : "text-muted-foreground"} title={carried.stale ? "No fresh answer from this account: as last read" : undefined}>{carried.source}</span>
          {carried.r != null && <b className={carried.r > 0 ? "text-gain" : carried.r < 0 ? "text-loss" : ""}>{fmtR(carried.r)}</b>}
          <button type="button" onClick={takeOff} className="rounded p-0.5 text-muted-foreground hover:text-foreground" title="Take the trade off the chart" aria-label="Take the trade off the chart">
            <X className="h-3 w-3" />
          </button>
        </span>
      )}
      {hlSymbol && <span className="text-[12px] text-muted-foreground" title="Hyperliquid" data-testid="text-terminal-chart-only">{focusLayout ? (chartOnly ? "HL" : "HL · chart only") : chartOnly ? "Hyperliquid" : "Hyperliquid · chart only"}</span>}
      {sheetSymbol && (!focusLayout || last == null || oldQuote || candlesQ.isPlaceholderData) && <span className="text-[12px] text-amber-500" data-testid="text-terminal-delayed">Futures · 15 min late</span>}
      {!rule && !charted && (rules.length > 0 || hlNames.length > 0) && <span className="text-[12px] text-amber-500">not a perpetual on this host</span>}
    </div>
  );

  return (
    <div className="overflow-hidden rounded-sm border border-border bg-border" data-testid="desk" data-read-open={focusLayout ? readOpen : undefined}>
      {switching && <QuickSwitch current={charted ?? symbol} open={switchOpen} all={switchAll} onPick={switchTo} onClose={() => setSwitching(false)} />}
      <div className={`grid gap-px ${chartOnly || hlSymbol || delayedChart || (compact && !ticketToo) ? "" : "xl:grid-cols-[minmax(0,1fr)_360px]"}`}>
        {/* ------------------------------ left: ticker, chart, panel ------------------------------ */}
        {/* One column as wide as the page, whatever its contents would like: a long coach line or many markets used to widen it past the card, and the price scale went off the edge. */}
        <div className={full ? `fixed inset-0 ${focusLayout && panelOpen && !compact && !chartOnly && !hlSymbol && !delayedChart ? "lg:right-[360px]" : ""} z-50 grid auto-rows-max grid-cols-[minmax(0,1fr)] content-start gap-px overflow-y-auto overflow-x-hidden bg-background` : "grid min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)] gap-px overflow-hidden"} data-testid="terminal-chart-column">
          {/* The Call Sheet's markets to walk through: BTC, ES and NQ first, then the latest posted on. */}
          {(focusLayout || stripTickers.length > 0) && (
            <div className={focusLayout ? "flex min-w-0 bg-card max-sm:flex-col" : "contents"}>
            {focusLayout && quoteBar}
            <div className={focusLayout ? "flex min-w-0 flex-1 items-center bg-card" : "contents"}>
              {focusLayout && <div data-terminal-shortcuts className="flex shrink-0 items-center border-r border-border px-1 text-xs sm:hidden [&>button]:min-h-9 [&>button]:px-1">
                <button type="button" aria-pressed={toolsOpen} onClick={() => setToolsOpen(!toolsOpen)}>Tools</button>
                {ind.read && candles.length > 0 && <button type="button" aria-pressed={readOpen} onClick={() => setReadOpen(!readOpen)}>Read</button>}
                {coach.said.length > 0 && <button type="button" aria-expanded={newsOpen} onClick={() => setNewsOpen(!newsOpen)}>News</button>}
                <button type="button" aria-expanded={tradesOpen} onClick={() => setTradesOpen(!tradesOpen)}>Trades</button>
              </div>}
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto bg-card px-3 py-1" role="group" aria-label="Pinned and Call Sheet markets" data-testid="terminal-sheet-tickers">
              {focusLayout && (
                <div role="group" aria-label="Market tabs" className="flex shrink-0 items-center gap-0.5 sm:gap-1">
                  <SavedViews label="Workspaces" storageKey={tabKey + ".views"} schema={workspace}
                    current={charted ? {
                      active: {symbol:charted, feed, interval},
                      tabs: visitMarket(markets, {symbol:charted, feed, interval}),
                      indicators: indStash ?? ind,
                    } : null}
                    restore={saved => {
                      const next = { ...DEFAULT_INDICATORS };
                      for (const k of Object.keys(next) as (keyof Indicators)[]) next[k] = saved.indicators[k] ?? next[k];
                      setIndStash(null);
                      setInd(next);
                      setMarkets(validPairs(saved.tabs));
                      setSymbol(saved.active.symbol);
                      setInterval_(saved.active.interval);
                      try {
                        localStorage.setItem(IND_KEY(), JSON.stringify({...next, v:SETUP_VERSION}));
                        localStorage.setItem(tabKey + ".active", saved.active.feed + "/" + saved.active.symbol);
                      } catch { /* memory only */ }
                    }}
                  />
                  <MarketStrip tabs={markets} active={activeKey} narrow={narrow} save={setMarkets}
                    warm={prepareTab} cancel={cancelWarm}
                    open={m => {setSymbol(m.symbol); setInterval_(m.interval);}} />
                  <button type="button" aria-label="Add market tab" title="Add market tab · Tab" onClick={() => setSwitching(true)} className="rounded px-2 text-lg text-muted-foreground hover:bg-secondary">+</button>
                </div>
              )}
              {stripTickers.filter((t) => !focusLayout || !markets.some((m) => marketKey(m.symbol) === marketKey(t.instrument))).map((t, i) => {
                const on = marketKey(charted ?? symbol) === marketKey(t.instrument);
                const gap = t.pinned && i === pins.length - 1 && i < stripTickers.length - 1;
                const name = t.instrument.replace(/^[a-z0-9]+:/i, "");
                return (
                  <button
                    key={t.instrument}
                    type="button"
                    onClick={() => openStrip(t.instrument)}
                    onContextMenu={(e) => {
                      if (!t.pinned) return;
                      e.preventDefault();
                      pinNow(t.instrument);
                    }}
                    aria-pressed={on}
                    className={`shrink-0 rounded-sm px-2 py-0.5 font-display text-sm font-semibold leading-5 transition-colors max-sm:min-h-9 ${on ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"} ${gap ? "mr-2" : ""}`}
                    title={t.pinned ? `${t.instrument}, pinned · right-click to unpin` : t.at ? `Last posted ${new Date(t.at).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}` : "Nothing posted lately"}
                    data-testid={`terminal-sheet-ticker-${t.instrument}`}
                  >
                    {t.pinned && <Pin className="mr-1 inline h-2.5 w-2.5 -translate-y-px text-muted-foreground" aria-hidden />}
                    {name}
                  </button>
                );
              })}
              {/* Market Read on all of them at once: read only while it is open. */}
              <Popover onOpenChange={(o) => o && setScanAt(Date.now())}>
                <PopoverTrigger asChild>
                  <button type="button" className="ml-2 shrink-0 rounded px-2 py-0.5 text-[12px] leading-5 text-muted-foreground transition-colors hover:text-foreground" title="Market Read across the markets looked at last" data-testid="terminal-scan">
                    Scan
                  </button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-auto max-w-[90vw] overflow-auto p-1.5">
                  <MarketScan
                    markets={scanMarkets}
                    current={charted}
                    added={scanAdded}
                    onAdd={(k) => setScanAdded(toggleScanAdded(k))}
                    onOpen={(k, tf) => {
                      // The row's own market: a builder book's opens as itself, not under its bare name.
                      const row = scanMarkets.find((m) => m.name === k);
                      if (row && row.feed !== "binance") setSymbol(row.symbol);
                      else openMarket(k);
                      if (tf) setInterval_(tf);
                    }}
                  />
                </PopoverContent>
              </Popover>
            </div>
            </div>
            </div>
          )}
          {!focusLayout && quoteBar}

          {/* chart */}
          <div className="min-w-0 overflow-hidden bg-card" data-testid="card-terminal-chart">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-2 py-1 [container-type:inline-size]">
              <div className={`flex min-w-0 items-center sm:border-r sm:pr-2 ${phoneBar ? "flex-1" : "max-w-full"}`} role="group" aria-label="Timeframes">
                <div ref={tfStrip} className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:thin] max-[359px]:gap-0">
                  {tfs.shown.map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setInterval_(f)}
                      aria-pressed={interval === f}
                      className={`h-9 min-w-6 shrink-0 border-b-2 px-1.5 font-mono text-xs leading-5 transition-colors focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-ring max-[359px]:px-0.5 sm:h-7 ${interval === f ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
                      data-testid={`terminal-tf-${f}`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
                <Popover>
                  <PopoverTrigger asChild>
                    <button type="button" className="flex h-9 min-w-8 shrink-0 items-center justify-center rounded-sm font-mono text-xs text-muted-foreground hover:bg-secondary hover:text-foreground max-[359px]:min-w-7 sm:h-7 sm:min-w-7" aria-label="Manage timeframes" title="Manage timeframes" data-testid="terminal-tf-menu">
                      {!tfs.shown.includes(interval) && <span className="px-1 text-foreground">{interval}</span>}
                      <ChevronDown className="h-3 w-3" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="max-h-[min(72dvh,var(--radix-popover-content-available-height))] w-56 overflow-y-auto overscroll-contain p-2 text-[12px]" data-testid="terminal-tf-list">
                    {tfs.all.map((f) => (
                      <label key={f} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 hover:bg-secondary/60">
                        <input
                          type="checkbox"
                          checked={tfs.shown.includes(f)}
                          onChange={(e) => setTfs({ all: tfs.all, shown: e.target.checked ? [...tfs.shown, f] : tfs.shown.filter((x) => x !== f) })}
                          data-testid={`terminal-tf-show-${f}`}
                        />
                        <span className="font-mono">{f}</span>
                        <span className="ml-auto" />
                        <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              fav.toggle(`tf:${f}`);
                            }}
                            title={fav.has(`tf:${f}`) ? "Remove from the floating bar" : "Add to the floating bar"}
                            className={fav.has(`tf:${f}`) ? "text-foreground" : "text-muted-foreground/40 hover:text-foreground"}
                            data-testid={`fav-tf-${f}`}
                          >
                            <Star className="h-3 w-3" fill={fav.has(`tf:${f}`) ? "currentColor" : "none"} />
                          </button>
                        {!DEFAULT_TFS.includes(f) && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              setTfs({ all: tfs.all.filter((x) => x !== f), shown: tfs.shown.filter((x) => x !== f) });
                              if (interval === f) setInterval_("15m");
                            }}
                            className="text-muted-foreground hover:text-foreground"
                            aria-label={`Remove ${f}`}
                          >
                            ×
                          </button>
                        )}
                      </label>
                    ))}
                    <form
                      className="mt-2 flex gap-1 border-t border-border/60 pt-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const f = normTf(tfDraft);
                        if (!baseOf(f)) return;
                        setTfs({ all: tfs.all.includes(f) ? tfs.all : [...tfs.all, f], shown: tfs.shown.includes(f) ? tfs.shown : [...tfs.shown, f] });
                        setInterval_(f);
                        setTfDraft("");
                      }}
                    >
                      <input
                        value={tfDraft}
                        onChange={(e) => setTfDraft(e.target.value)}
                        aria-label="Custom timeframe" aria-invalid={!!tfDraft && !baseOf(normTf(tfDraft))} placeholder="e.g. 3m, 2h, 1w"
                        className={`h-6 min-w-0 flex-1 rounded border bg-background px-1.5 font-mono text-[12px] outline-none ${tfDraft && !baseOf(normTf(tfDraft)) ? "border-loss" : "border-border"}`}
                        data-testid="terminal-tf-input"
                      />
                      <button type="submit" disabled={!baseOf(normTf(tfDraft))} className="rounded px-1.5 text-primary disabled:opacity-40" data-testid="terminal-tf-add">
                        Add
                      </button>
                    </form>
                  </PopoverContent>
                </Popover>
              </div>
              {/* On phones, keep the interval and view controls together. Chart studies take their own line. */}
              {phoneBar && assist.control}
              {phoneBar && fullButton}
              <div className={phoneBar ? "flex w-full min-w-0 flex-wrap items-center justify-between gap-1 border-t border-border/60 [&_button]:min-h-9 [&_button]:min-w-6 [&_button]:px-1" : "contents"}>
              <div className="flex min-w-0 flex-wrap items-center gap-0.5" role="group" aria-label="Indicators" data-testid="terminal-indicators">
                {!focusLayout && defaultButton}
                <Popover>
                  <PopoverTrigger asChild>
                    <button type="button" className="flex min-h-9 items-center gap-1 rounded-sm px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground sm:min-h-7" title="Every indicator, and how they are drawn" data-testid="terminal-indicator-settings">
                      {phoneBar && coach.all.length ? <><Sigma size={15} /><span className="sr-only">Indicators</span></> : "Indicators"} <span className="font-mono text-[11px] tabular-nums">{onCount}</span>
                      <ChevronDown className="h-3 w-3" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="max-h-[70vh] w-72 space-y-3 overflow-y-auto p-3 text-[12px]">
                    {focusLayout && defaultButton}
                    {focusLayout && <IndicatorSlots current={indStash ?? ind} apply={next => {
                      localStorage.setItem(IND_KEY(), JSON.stringify({ ...next, v: SETUP_VERSION }));
                      setIndStash(null);
                      setInd(next);
                    }} />}
                    <div>
                      {shownIndicators.map(([k, label, title]) => (
                        <label key={k} className="flex cursor-pointer items-center gap-2 py-0.5 text-muted-foreground hover:text-foreground" title={title}>
                          <input type="checkbox" checked={ind[k]} onChange={() => flip(k)} data-testid={`terminal-indicator-${k}`} />
                          <span className={ind[k] ? "text-foreground" : ""}>{label}</span>
                          <span className="ml-auto text-[11px] text-muted-foreground/60">{DEFAULT_INDICATORS[k] ? "default" : ""}</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              fav.toggle(`ind:${k}`);
                            }}
                            title={fav.has(`ind:${k}`) ? "Remove from the floating bar" : "Add to the floating bar"}
                            className={fav.has(`ind:${k}`) ? "text-foreground" : "text-muted-foreground/40 hover:text-foreground"}
                            data-testid={`fav-ind-${k}`}
                          >
                            <Star className="h-3 w-3" fill={fav.has(`ind:${k}`) ? "currentColor" : "none"} />
                          </button>
                        </label>
                      ))}
                    </div>
                    <div className="space-y-3 border-t border-border/60 pt-3">
                    <div>
                      <div className="mb-1.5 flex justify-between">
                        <span className="font-medium">Band marks</span>
                        <span className="font-mono text-muted-foreground">{look.markSize === 0 ? "off" : `${look.markSize.toFixed(2)}×`}</span>
                      </div>
                      <Slider min={0} max={2} step={0.25} value={[look.markSize]} onValueChange={([v]) => setLook({ markSize: v })} aria-label="Size of the band's flip and pullback marks" data-testid="slider-band-mark-size" />
                    </div>
                    <div className="flex items-center gap-2" data-testid="candle-style">
                      <span className="font-medium">Candles</span>
                      <span className="ml-auto flex gap-0.5">
                        {CANDLE_STYLES.map(([k, label]) => (
                          <button
                            key={k}
                            type="button"
                            onClick={() => setLook({ candleStyle: k })}
                            aria-pressed={look.candleStyle === k}
                            title={k === "renko" ? "Bricks of one 14-bar ATR; indicators follow the bricks" : undefined}
                            className={`rounded px-1.5 py-0.5 text-[11px] ${look.candleStyle === k ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                            data-testid={`candle-style-${k}`}
                          >
                            {k === "normal" ? "plain" : label}
                          </button>
                        ))}
                      </span>
                    </div>
                    <div className="flex items-center gap-2" data-testid="vwap-from">
                      <span className="font-medium">VWAP from</span>
                      <span className="ml-auto flex gap-0.5">
                        {(["day", "week", "month"] as const).map((f) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => setLook({ vwapFrom: f })}
                            aria-pressed={look.vwapFrom === f}
                            className={`rounded px-1.5 py-0.5 text-[11px] ${look.vwapFrom === f ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                            data-testid={`vwap-from-${f}`}
                          >
                            {f}
                          </button>
                        ))}
                      </span>
                    </div>
                    <p className="-mt-2 text-[11px] text-muted-foreground">Use the anchor tool to select a candle.</p>
                    <label className="flex cursor-pointer items-center gap-2 text-muted-foreground hover:text-foreground" title="Name every level on the price scale, the far and faint ones too. Off, the faintest keep only their line.">
                      <input type="checkbox" checked={look.labelAll} onChange={(e) => setLook({ labelAll: e.target.checked })} data-testid="check-label-all" />
                      Label every level at the right edge
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-muted-foreground hover:text-foreground" title="An open trade's tags show R, not dollars: managed on R and structure.">
                      <input type="checkbox" checked={look.rOnly} onChange={(e) => setLook({ rOnly: e.target.checked })} data-testid="check-r-only" />
                      Open trades in R, no dollars
                    </label>
                    <LineStyles />
                    <div>
                      <div className="mb-1 font-medium">Market Read rows</div>
                      {READ_ROWS.map(([k, label]) => (
                        <label key={k} className="flex cursor-pointer items-center gap-2 py-0.5 text-muted-foreground hover:text-foreground">
                          <input
                            type="checkbox"
                            checked={!look.readHidden.includes(k)}
                            onChange={(e) => setLook({ readHidden: e.target.checked ? look.readHidden.filter((r) => r !== k) : [...look.readHidden, k] })}
                            data-testid={`check-read-row-${k}`}
                          />
                          {label}
                        </label>
                      ))}
                      <label className="mt-1.5 flex cursor-pointer items-center gap-2 border-t border-border/60 pt-1.5 text-muted-foreground hover:text-foreground" title="A desktop alert when the 1h, 4h or 1D tile goes into or out of a range, and when Scalp, Intraday and Swing line up or turn. Only while this page is open.">
                        <input
                          type="checkbox"
                          checked={look.readAlerts}
                          onChange={(e) => {
                            setLook({ readAlerts: e.target.checked });
                            if (e.target.checked && typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
                          }}
                          data-testid="check-read-alerts"
                        />
                        Alerts on trend / range changes
                      </label>
                      <button
                        type="button"
                        className="mt-1.5 text-sky-400 hover:underline"
                        onClick={() => {
                          resetReadPlace();
                          setReadHome((n) => n + 1);
                        }}
                        data-testid="button-read-reset-place"
                      >
                        Table back to its corner
                      </button>
                    </div>
                    </div>
                  </PopoverContent>
                </Popover>
                {/* Inline shortcuts duplicate the menu. Show them only when the chart column has room. */}
                {!narrow && <div className={focusLayout ? "hidden min-w-0 flex-wrap items-center gap-0.5 [@container_(min-width:54rem)]:flex" : "contents"}>
                  {shownIndicators
                    .filter(([k]) => ind[k] || DEFAULT_INDICATORS[k] || (focusLayout && (hiddenTools[k] || indStash?.[k])))
                    .map(([k, label, title]) => {
                      const Icon = INDICATOR_ICONS[k] ?? Activity;
                      return (
                        <button key={k} type="button" onClick={(e) => { flip(k); if (e.detail) letGo(); }} aria-pressed={ind[k]}
                          aria-label={label} title={`${label}: ${title}`}
                          className="chart-toggle size-7" data-testid={`terminal-ind-icon-${k}`}>
                          <Icon size={15} aria-hidden />
                        </button>
                      );
                    })}
                </div>}
              </div>
              {coach.all.length > 0 && (
                <Popover>
                  <PopoverTrigger asChild>
                    <button type="button" className="ml-2 flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[12px] leading-5 text-muted-foreground transition-colors hover:text-foreground" title="Whose levels are on the chart" data-testid="terminal-coach-picker">
                      {phoneBar ? <Users size={14} /> : <span className="flex items-center gap-0.5">
                        {coach.all
                          .filter((c) => c.on && c.here)
                          .slice(0, 6)
                          .map((c) => (
                            <span key={c.id} className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: c.color }} />
                          ))}
                      </span>}
                      <span className={focusLayout ? "max-sm:sr-only" : ""}>Coaches</span> <span className="tabular-nums text-muted-foreground/70">{coach.all.filter((c) => c.on).length}/{coach.all.length}</span>
                      <ChevronDown className="h-3 w-3" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="max-h-[70vh] w-72 overflow-y-auto p-1.5 text-[12px]" data-testid="terminal-coaches">
                    <CoachPicker all={coach.all} toggle={coach.toggle} only={coach.only} swap={coach.swap} named={coach.groupOrder} />
                  </PopoverContent>
                </Popover>
              )}
              {aiHere && (
                <span className="flex items-center">
                  <button
                    type="button"
                    onClick={() => showAiSetups(!ai.show)}
                    className={`rounded px-1.5 py-0.5 text-[12px] leading-5 transition-colors ${ai.show ? "text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                    title={ai.show ? "Hide the AI's version of the setup" : "Show the AI's version of the setup, beside yours"}
                    aria-pressed={ai.show}
                    data-testid="terminal-ai-toggle"
                  >
                    AI
                  </button>
                  <button
                    type="button"
                    onClick={() => setUpTrade({ coin: charted!, side: aiHere.side, entry: aiHere.entry, stop: aiHere.stop, target: aiHere.targets[0] ?? null, from: "ai" })}
                    className="mx-0.5 flex h-5 w-5 items-center justify-center rounded bg-primary text-white hover:bg-primary/90"
                    title="Set it up: open the order ticket filled in with the AI's version"
                    aria-label="Set up the AI's trade"
                    data-testid="terminal-ai-set-up"
                  >
                    <DollarSign className="h-3 w-3" />
                  </button>
                  {ai.show && (
                    <button type="button" onClick={() => clearAiSetup(charted!)} className="rounded p-0.5 text-muted-foreground hover:text-foreground" title="Remove the AI's version" data-testid="terminal-ai-clear">
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </span>
              )}
              {focusLayout && !phoneBar && assist.control}
              {focusLayout && <InspectionTools pin={pinnedLens} setPin={pinLens} peek={setPeek} active={lens} caution={!!swing?.zones.some(z => z.inside)} />}
              {focusLayout && <TerminalUtilities current={charted} choose={(coin, from) => {
                const tab = markets.find(m => m.symbol === coin && m.feed === from);
                setSymbol(coin);
                if (tab) setInterval_(tab.interval);
              }}/>}
              </div>
              {!narrow && !peer && <LayoutSwitch value={lay.layout} onChange={(layout) => setLay({ ...lay, layout })} className="order-last ml-auto" />}
              {!phone && (
                <button type="button" onClick={(e) => (foldList(!listOpen), e.detail && letGo())} className={`order-last flex shrink-0 items-center rounded p-1 transition-colors hover:text-foreground ${narrow || peer ? "ml-auto" : ""} ${listOpen ? "text-foreground" : "text-muted-foreground"}`} title="Watchlist · Space steps through it" aria-pressed={listOpen} data-testid="terminal-list-toggle">
                  <List className="h-3.5 w-3.5" />
                </button>
              )}
              {!phoneBar && fullButton}
              {focusLayout && (full || compact) && !panelOpen && !chartOnly && !hlSymbol && !delayedChart && (
                <button type="button" aria-expanded={showTicket} onClick={() => setShowTicket(!showTicket)} className="order-last rounded-md bg-secondary px-2 py-1 text-xs font-medium">
                  {live ? "Manage" : "Order ticket"}
                </button>
              )}
              {live && (
                <p className="ml-2 text-[12px] text-sky-400/90" data-testid="text-terminal-managing">
                  {focusLayout ? (ticketToo ? "Drawing a new order" : <><span className="sm:hidden">Tap to edit · drag to send</span><span className="hidden sm:inline">Click to edit · drag to send</span></>) : <>Managing #{live.t.id}{ticketToo ? " — drawing a new order beside it" : ` — drag the ${live.t.status === "pending" ? "entry, " : ""}stop or target to move the resting order`}</>}
                  {live.ref.unprotected && live.t.status === "open" && <span className="ml-2 font-semibold text-loss">No stop is resting on this position.</span>}
                </p>
              )}
              {candlesQ.isError && (
                <p role="status" className="ml-2 break-words text-[12px] text-amber-500" data-testid="text-terminal-candles-error">
                  {interval} feed unavailable · {said(candlesQ.error).slice(0, 160)}{" "}
                  <button type="button" className="font-medium text-primary" onClick={() => void candlesQ.refetch()} disabled={candlesQ.isFetching || candlesQ.isPaused}>
                    {candlesQ.isPaused ? "Offline" : candlesQ.isFetching ? "Retrying…" : "Retry"}
                  </button>
                </p>
              )}
            </div>
            <div className="relative flex min-w-0 gap-px bg-border/40">
            <div className={panesShown ? `grid min-w-0 flex-1 gap-px bg-border/40 ${lay.layout === "2v" ? "grid-cols-[minmax(0,1fr)]" : "grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"}` : "min-w-0 flex-1"} data-testid="terminal-charts" data-paired={!!peer && !narrow} data-tools-open={focusLayout ? toolsOpen : undefined}>
            <div ref={chartBox} className="relative min-w-0 overflow-hidden bg-card p-1.5">
              {hint && <div role="status" data-testid="inspection-hint" className="pointer-events-none absolute bottom-20 left-14 z-20 max-w-[75%] rounded border bg-card/95 px-2 py-1 text-xs tabular-nums shadow-sm">{hint}</div>}
              {/* Candles on their way: a new market, a new timeframe, or the first load. */}
              <LoadBar loading={candlesQ.isFetching && (candlesQ.isLoading || candlesQ.isPlaceholderData)} className="absolute inset-x-0 top-0 z-20" />
              {candles.length > 0 && (
                <FloatingBar
                  items={fav.list}
                  indicators={shownIndicators.map(([k, label, title]) => ({ key: k, label, description: title, on: k === "read" && readFolded ? false : ind[k] }))}
                  onIndicator={toggleFavourite}
                  interval={interval}
                  onInterval={setInterval_}
                />
              )}
              {picked && (
                <LevelCard
                  coach={coach}
                  picked={picked}
                  onClose={() => setPicked(null)}
                  className="absolute z-20 w-[360px] max-w-[calc(100%-60px)]"
                  style={(() => {
                    // Beside the click, on whichever side has room; the bottom-left corner when the click is not known.
                    const box = chartBox.current?.getBoundingClientRect();
                    if (!pickAt || !box) return { left: 48, bottom: 40 };
                    const left = pickAt.x + 380 > box.width ? Math.max(8, pickAt.x - 372) : pickAt.x + 12;
                    return pickAt.y > box.height / 2 ? { left, bottom: Math.max(8, box.height - pickAt.y + 12) } : { left, top: pickAt.y + 12 };
                  })()}
                />
              )}
              {ind.read && candles.length > 0 && (
                <MarketRead
                  key={readHome}
                  concealed={clean}
                  symbol={charted}
                  feed={feed}
                  interval={interval}
                  onInterval={setInterval_}
                  onTrack={setTrack}
                  hidden={look.readHidden}
                  alerts={look.readAlerts}
                  crypto={feed === "binance" || (feed === "hyperliquid" && !(charted ?? "").includes(":"))}
                />
              )}
              {candles.length === 0 ? (
                <p className="py-24 text-center text-[12px] text-muted-foreground" data-testid="text-terminal-no-candles">
                  {candlesQ.isLoading ? "Loading the tape…" : charted ? "No candles." : "Pick a perpetual."}
                </p>
              ) : (
                <ErrorBoundary resetKey={`${charted}|${interval}|${look.candleStyle}`} what="The chart" note="Your drawings, orders and ticket are untouched.">
                <Suspense fallback={<div className="h-[500px] animate-pulse rounded-md bg-secondary/30" />}>
                  <Candles
                    keys={{ terminalTabs: focusLayout, timeframes: tfs.all, onTimeframe: setInterval_, onLetter: () => {
                      symbolInput.current?.focus();
                      symbolInput.current?.select();
                    } }}
                    seriesKey={charted ?? symbol}
                    onMaximize={focusLayout ? () => setFull(f => !f) : undefined}
                    clean={clean}
                    zoomMemory={focusLayout ? zooms.current : undefined}
                    zoomKey={charted && !candlesQ.isPlaceholderData ? JSON.stringify([tabKey,feed,charted,interval,look.candleStyle]) : undefined}
                    interval={interval}
                    held={candlesQ.isPlaceholderData}
                    candles={chartCandles}
                    levels={allLines}
                    position={added?.position ? { ...added.position, frame: carried!.frame } : null}
                    onFitPosition={carried ? () => setTrade({ ...carried, frame: "full" }) : undefined}
                    startAt={carried?.position?.from ? carried.position.from * 1000 : undefined}
                    onLevelClick={compact && !ticketToo && !candlesQ.isPlaceholderData ? (field) => {
                      if (field !== "initialStop" && field !== "initialTarget" && field !== "entryPrice") return;
                      setAction(field === "initialStop" ? "stop" : field === "initialTarget" ? "target" : "entry");
                      setShowTicket(true);
                    } : undefined}
                    onLevel={delayedChart ? undefined : hlSymbol ? (f, price, done, id) => hlDesk.current?.onLevel(f, price, done, id) : onLevel}
                    onManage={hlSymbol ? (price, x, y, boxId) => void hlDesk.current?.manageAt(price, x, y, boxId) : null}
                    onBoxClick={hlSymbol ? (id) => hlDesk.current?.select(id) : null}
                    loadPage={(before) => look.candleStyle === "renko" ? Promise.resolve({ candles: [] }) : fetchTerminalPage(charted ?? symbol, baseTf, before, feed).then((r) => (tfFold ? { ...r, candles: foldBars(r.candles, tfFold) } : r))}
                    height={mainH}
                    entryActions={delayedChart ? null : entryActions}
                    drawingsKey={symbol}
                    assistPick={assist.picker}
                    assistDrawings={assist.onDrawings}
                    assistHistory={assist.onHistory}
                    context={visibleContext}
                    ifThen={saidRead?.link ? [{ ...saidRead.link, focus: true }] : undefined}
                    ifThenMarks={saidRead?.marks}
                    sourceName={coachNameOf}
                    contextMarks={clean ? undefined : allMarks}
                    days={clean ? undefined : coach.days}
                    onContextPick={(l, at) => (l.src === "watch" ? pickWatch(l) : l.src !== "atr" && l.src !== "alert" && setPicked(l, at))}
                    band={!clean && (ind.band || lens === "Trend")}
                    bandMarkSize={look.markSize}
                    quietTrend={focusLayout && lens !== "Trend"}
                    inspectFib={lens === "Fib" && !candlesQ.isPlaceholderData}
                    overBand={clean ? undefined : track.band}
                    overCurves={clean ? undefined : chartCurves}
                    labelAll={look.labelAll}
                    rOnly={look.rOnly}
                    squeeze={!clean && ind.squeeze}
                    volume={!clean && ind.vol}
                    structure={clean ? null : structure ?? (lens === "Trend" ? { h4: null } : null)}
                    profile={!clean && lens !== "Fib" && lens !== "Overlap" && ind.vp}
                    aiSetup={!clean && ai.show && !planBox ? aiHere : null}
                    planBox={hlSymbol ? planBox : null}
                    keptBoxes={hlSymbol ? (!clean && watchBoxes.length ? [...keptBoxes, ...watchBoxes] : keptBoxes) : undefined}
                    onSetUp={charted && !delayedChart ? (p) => setUpTrade({ coin: charted, ...p, from: "drawn" }) : undefined}
                    coachDrawings={clean ? undefined : coach.drawings}
                    vwap={!clean && ind.vwap}
                    vwapFrom={look.vwapFrom}
                    candleStyle={look.candleStyle}
                    indicatorsMenu={{ hidden: indStash != null, toggle: toggleIndicators }}
                    onHideIndicator={(k) => ind[k] && flip(k)}
                    alerts={chartAlerts}
                    rulesCoin={hlSymbol || undefined}
                    snapRef={snapRef}
                    flow={clean ? undefined : flow}
                    positioning={clean ? undefined : positioning}
                    studies={clean ? undefined : ind}
                    link={panesShown ? "terminal" : undefined}
                  />
                </Suspense>
                </ErrorBoundary>
              )}
            </div>
            {lay.panes.slice(0, panesShown).map((p, i) => (
              // A pair's chart is never the manual pane made over: what was half typed there would be saved as its market.
              <div key={peer ? "pair" : i} className="min-w-0 overflow-hidden bg-card p-1.5">
                <ChartPane
                  index={i + 1}
                  pane={p}
                  comparison={peer}
                  onChange={(next) => peer
                    ? setMarkets(ms => ms.map(m => tabId(m) === tabId(peer) ? {...m,interval:next.tf} : m))
                    : setLay({ ...lay, panes: lay.panes.map((x, j) => (j === i ? next : x)) })}
                  main={mainMarket}
                  tfs={tfs.all}
                  trades={trades}
                  height={(lay.layout === "2h" || (lay.layout === "4" && i === 0) ? mainH : rowH) - PANE_BAR}
                  link="terminal"
                />
              </div>
            ))}
            </div>
            {listOpen && !phone && (focusLayout
              ? <WatchlistDock storageKey={tabKey+".watchlist"}>{watchlist}</WatchlistDock>
              : watchlist())}
            {!listOpen && !phone && (
              <FoldedWatchlist charted={charted} resolve={listMarket} ready={hlFetched && hlNames.length > 0} onBinance={onBinance} markets={listable} onOpen={listOpenRow} onUnfold={listUnfold} />
            )}
            </div>
          </div>

          {/* A Hyperliquid market: the chart stays the whole width; its trades (and the ticket, once a trade is set up) sit under it. Alerts live on the chart (right-click). */}
          {/* The trades (this market's, the ticket, the other markets') and the coaches' takes pop up from the bottom,
              in full screen too. Folded, they stay mounted: the ticket's lines and box on the chart, and a drag of them, live there. */}
          <BottomDock id="terminal-trades" label="Trades" icon={<ArrowLeftRight className="h-4 w-4" />} open={tradesOpen} onOpen={setTradesOpen} at="left-3">
            {hlSymbol ? (
              <div className="grid min-w-0" data-testid="terminal-hl-below">
                <HlDesk otherMarkets={allTrades} ref={hlDesk} coin={hlSymbol} last={last} chartNow={chartNow} onLines={setHlLines} setup={handedHere} onBox={setPlanBox} onKept={setKeptBoxes} onPending={(n) => {
                      if (n > 0) setTradesOpen(true);
                    }} />
                <TerminalRules coin={hlSymbol} />
                <SetupWatches coin={hlSymbol} bars={candles} />
              </div>
            ) : allTrades}
          </BottomDock>
          {coach.said.length > 0 && (
            <BottomDock id="terminal-news" label="News" icon={<Newspaper className="h-4 w-4" />} open={newsOpen} onOpen={setNewsOpen} at={tradesOpen ? "left-[464px]" : "left-[132px]"} atPhone="max-sm:left-[132px]">
              <CoachPanel coach={coach} picked={picked} onClose={newsClose} solo={solo} onSolo={setSolo} floating onHoverText={setSaidText} />
            </BottomDock>
          )}
          {/* In full screen too: the chart fills the screen, the positions and orders are a scroll below it. */}
          {!chartOnly && <BottomPanel account={account} mine={mine} bookQuery={book} tradeQuery={tradeQuery} selectedId={live?.t.id ?? null} onSelect={select} />}
        </div>

        {/* ------------------------------ right: the order form ------------------------------ */}
        <div className={`min-w-0 grid-cols-1 content-start gap-px ${
          compact && !ticketToo
            ? "fixed left-1/2 top-1/2 z-50 max-h-[85dvh] w-[min(340px,94vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded border border-border bg-card shadow-lg lg:left-24 lg:translate-x-0"
            : focusLayout && full && panelOpen
              ? "fixed bottom-0 right-0 top-0 z-50 w-[min(360px,100vw)] overflow-y-auto border-l border-border bg-card shadow-2xl"
              : "overflow-hidden bg-card"
        } ${chartOnly || hlSymbol || delayedChart || (focusLayout && (full || compact) && !panelOpen) ? "hidden" : "grid"}`}>
          {focusLayout && (full || compact) && panelOpen && (
            <button type="button" className="flex items-center justify-between bg-secondary px-3 py-2 text-xs" onClick={hidePanel}>
              <b>{account} · {env === "live" ? "Live" : "Testnet"}</b> Hide panel ×
            </button>
          )}
          {live && <ReadStatus label="Venue book" query={book} />}
          {/* Hidden, not taken away. */}
          {live && <ManagePanel action={action} setAction={setAction} key={live.t.id} live={live} book={book.data} rule={rule} last={marketAt} account={account} onNewOrder={() => setTicketToo((v) => !v)} ticketOpen={ticketToo} />}
          {(!live || ticketToo) && (
            <div className="min-w-0 bg-card" data-testid="card-terminal-ticket">
              {/* margin mode · leverage · available */}
              <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5">
                <span className="font-display text-sm font-semibold">Hedge</span>
                <label className="flex min-h-8 items-center rounded-sm border border-input bg-background px-1.5 text-xs font-medium focus-within:border-ring sm:min-h-7">
                  <input aria-label="Leverage multiplier" value={leverage} onChange={(e) => setLeverage(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" className="w-8 bg-transparent text-right font-mono outline-none" data-testid="input-terminal-leverage" />
                  <span>×</span>
                </label>
                <span className={`ml-auto text-xs text-muted-foreground ${focusLayout ? "xl:hidden" : ""}`}>
                  Available <span className="font-mono font-medium tabular-nums text-foreground">{free != null ? fmtAmount(free, 2) : "—"}</span> {quote}
                </span>
              </div>
              <div className="space-y-3 px-3 pb-3">
                <div className="flex items-center gap-5 border-b border-border text-[13px] font-medium">
                  {(["limit", "market"] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => {
                        setEntry(entry); // a limit starts from the price on show
                        setEntryType(k);
                      }}
                      className={`-mb-px min-h-10 border-b-2 capitalize transition-colors focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-ring sm:min-h-9 ${entryType === k ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
                      aria-pressed={entryType === k}
                      data-testid={`button-terminal-${k}`}
                    >
                      {k}
                    </button>
                  ))}
                </div>

                <Row label="Price" unit={quote} testId="input-terminal-entry" value={entryType === "market" && marketAt != null && Number(entry) === marketAt ? num(marketAt) : entry} onChange={setEntry} disabled={entryType === "market"} placeholder={entryType === "market" ? "Market" : ""}
                  right={entryType === "limit" && marketAt != null ? <button type="button" className="text-[12px] text-primary hover:underline" onClick={() => setEntry(String(marketAt))}>Last</button> : undefined} />
                <div className="grid grid-cols-2 gap-2">
                  <Row label="Stop loss" unit={quote} testId="input-terminal-stop" value={stop} onChange={setStop} tone={DOWN} />
                  <Row label="Take profit" unit={quote} testId="input-terminal-target" value={targets[0] ?? ""} onChange={(v) => setTargets((xs) => [v, ...xs.slice(1)])} tone={UP} />
                </div>
                {targets.length > 1 && (
                  <div className="grid grid-cols-2 gap-2">
                    {targets.slice(1).map((t, i) => (
                      <Row key={i} label={`Take profit ${i + 2}`} unit={quote} testId={`input-terminal-target-${i + 2}`} value={t} onChange={(v) => setTargets((xs) => xs.map((x, j) => (j === i + 1 ? v : x)))} tone={UP} />
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-x-4 text-xs font-medium">
                  {targets.length < 3 && (
                    <button type="button" className="text-primary hover:underline max-sm:min-h-8" onClick={() => setTargets((xs) => [...xs, ""])} data-testid="button-terminal-add-target">
                      + Add target
                    </button>
                  )}
                  {targets.length > 1 && (
                    <button type="button" className="text-muted-foreground hover:text-foreground max-sm:min-h-8" onClick={() => setTargets((xs) => xs.slice(0, -1))}>
                      − Remove last
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-[auto_minmax(0,1fr)] items-stretch gap-2 max-[380px]:grid-cols-1">
                  <Segmented
                    size="xs"
                    value={sizeMode}
                    onChange={setSizeMode}
                    ariaLabel="Size by"
                    options={[
                      { id: "risk", label: "Risk", testId: "button-terminal-size-risk" },
                      { id: "qty", label: "Size", testId: "button-terminal-size-qty" },
                    ]}
                  />
                  {sizeMode === "risk" ? (
                    <Row label="Risk" unit={quote} testId="input-terminal-risk" value={risk} onChange={setRisk} />
                  ) : (
                    <Row label="Size" unit={rule?.baseAsset ?? ""} testId="input-terminal-qty" value={qty} onChange={setQty} />
                  )}
                </div>
                {sizeMode === "risk" && (
                  <div className="flex divide-x divide-border overflow-hidden rounded-sm border border-border">
                    {[25, 50, 100, 200].map((r) => (
                      <button key={r} type="button" aria-pressed={risk === String(r)} onClick={() => setRisk(String(r))} className={`min-h-9 flex-1 px-1 font-mono text-xs transition-colors focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-ring sm:min-h-7 ${risk === String(r) ? "bg-secondary font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`} data-testid={`button-terminal-risk-${r}`}>
                        ${r}
                      </button>
                    ))}
                  </div>
                )}

                {sized && sized.problems.length === 0 ? (
                  <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-y border-border py-2.5 text-xs tabular-nums text-muted-foreground [&>span:nth-child(even)]:font-mono" data-testid="text-terminal-sized">
                    <span>Size</span><span className="text-right text-foreground">{sized.qty} {rule?.baseAsset}</span>
                    <span>Notional ({quote})</span><span className="text-right text-foreground">{fmtAmount(sized.notional, 2)}</span>
                    <span>Risk ({quote})</span><span className={`text-right font-semibold ${DOWN}`}>{fmtAmount(sized.riskDollars, 2)}</span>
                    {plan && rewardToRisk(plan.entryPrice, plan.stop, plan.targets[0]) != null && (
                      <>
                        <span>To target</span><span className={`text-right ${UP}`}>{rewardToRisk(plan.entryPrice, plan.stop, plan.targets[0])!.toFixed(2)}R</span>
                      </>
                    )}
                  </div>
                ) : (
                  <p className="text-[12px] text-amber-500" data-testid="text-terminal-problems">
                    {sized?.problems[0] ?? sizingHint}
                  </p>
                )}

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <Button className="h-10 bg-gain text-sm font-semibold text-black hover:bg-gain/85 disabled:border-border disabled:bg-secondary disabled:text-muted-foreground disabled:opacity-100" disabled={!rule || !hedge || send.isPending || !(live ? ticketToo : true) || !sizedLong || sizedLong.problems.length > 0} onClick={() => arm("long")} data-testid="button-terminal-long">
                    {send.isPending && side === "long" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Buy / Long
                  </Button>
                  <Button className="h-10 bg-loss text-sm font-semibold text-white hover:bg-loss/85 disabled:border-border disabled:bg-secondary disabled:text-muted-foreground disabled:opacity-100" disabled={!rule || !hedge || send.isPending || !(live ? ticketToo : true) || !sizedShort || sizedShort.problems.length > 0} onClick={() => arm("short")} data-testid="button-terminal-short">
                    {send.isPending && side === "short" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Sell / Short
                  </Button>
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono text-[11px] text-muted-foreground [&>div]:flex-wrap [&_span]:break-all">
                  <div className="flex justify-between"><span>Cost</span><span>{sizedLong && sizedLong.problems.length === 0 ? fmtAmount(sizedLong.margin, 2) : "—"}</span></div>
                  <div className="flex justify-between"><span>Cost</span><span>{sizedShort && sizedShort.problems.length === 0 ? fmtAmount(sizedShort.margin, 2) : "—"}</span></div>
                  <div className="flex justify-between"><span>Max</span><span>{maxQty("long") != null ? `${num(maxQty("long")!)} ${rule?.baseAsset ?? ""}` : "—"}</span></div>
                  <div className="flex justify-between"><span>Max</span><span>{maxQty("short") != null ? `${num(maxQty("short")!)} ${rule?.baseAsset ?? ""}` : "—"}</span></div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <Dialog open={gateFor != null} onOpenChange={(o) => !o && setGateFor(null)}>
        <DialogContent className="max-w-md" data-testid="dialog-terminal-gate">
          <DialogHeader>
            <DialogTitle className="sr-only">Pre-trade gate</DialogTitle>
          </DialogHeader>
          <GateQuestions
            questions={prefs.gate.questions}
            where="terminal"
            onDone={(record) => {
              rememberGatePass(gateKey, record);
              setGateFor(null);
              setConfirm(true);
            }}
            testId="terminal-gate"
          />
        </DialogContent>
      </Dialog>

      <Dialog open={confirm} onOpenChange={(o) => !o && closeConfirm()}>
        <DialogContent className="max-w-sm" data-testid="dialog-terminal-confirm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm">
              Send this plan? <EnvBadge env={env} />
            </DialogTitle>
          </DialogHeader>
          {plan && sized && (
            <ul className="space-y-1 font-mono text-xs">
              <li>
                <b className={side === "long" ? "text-gain" : "text-loss"}>{side.toUpperCase()}</b> {symbol} · {sized.qty} {rule?.baseAsset} · {leverage}×
              </li>
              <li>entry {entryType === "market" ? "at market" : `limit ${num(plan.entryPrice)}`}</li>
              <li className="text-loss">stop {num(plan.stop)} · first on the book</li>
              {plan.targets.map((t, i) => (
                <li key={i} className="text-gain">
                  target {plan.targets.length > 1 ? i + 1 : ""} {num(t)}
                </li>
              ))}
              <li className="text-muted-foreground">
                risk {fmtAmount(sized.riskDollars, 2)} · {fmtAmount(sized.notional, 0)} notional · {fmtAmount(sized.margin, 0)} margin
              </li>
            </ul>
          )}
          {env === "live" && (
            <label className="block space-y-1 pt-1">
              <span className="block text-[11px] uppercase tracking-wider text-loss">Real money — type SEND to confirm</span>
              <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus spellCheck={false} autoComplete="off" className="h-8 font-mono text-sm uppercase" data-testid="input-terminal-type-send" />
            </label>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" size="sm" onClick={closeConfirm} data-testid="button-terminal-confirm-no">
              Not yet
            </Button>
            <Button size="sm" className={side === "long" ? "bg-gain text-black hover:bg-gain/85" : "bg-loss text-white hover:bg-loss/85"} onClick={() => void doSend()} disabled={send.isPending || !armedToSend} data-testid="button-terminal-confirm-yes">
              {send.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Send
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Desktop notifications for the original stop or target being hit: asked for with a click, as browsers require. */
function AlertsBell() {
  const [state, setState] = useState<NotificationPermission | "unsupported">(() => (typeof Notification === "undefined" ? "unsupported" : Notification.permission));
  if (state === "unsupported") return null;
  if (state !== "default") {
    const on = state === "granted";
    const Icon = on ? Bell : BellOff;
    return (
      <span role="status" className="inline-flex min-h-8 items-center gap-1.5 text-xs text-muted-foreground"
        title={on ? "Desktop notifications for original stop and target hits" : "Stop and target notifications are blocked in this browser’s site settings."}
        data-testid="button-terminal-alerts">
        <Icon size={14} aria-hidden />
        <span>
          <span className="max-sm:sr-only">SL/TP </span>
          <span className="max-[359px]:sr-only">Alerts </span>
          <span className="max-[359px]:capitalize">{on ? "on" : "blocked"}</span>
        </span>
      </span>
    );
  }
  return (
    <Button
      size="sm"
      variant="ghost"
      className="h-8 gap-1.5 px-2 text-xs text-muted-foreground"
      title="Turn on desktop alerts for original stop and target hits"
      onClick={() => void Notification.requestPermission().then((p) => setState(p))}
      data-testid="button-terminal-alerts"
    >
      <BellOff aria-hidden /> <span><span className="max-sm:sr-only">SL/TP </span>Alerts</span>
    </Button>
  );
}

/* ------------------------------ managing a trade ------------------------------ */

type Live = { t: TradeWithTags; ref: NonNullable<ReturnType<typeof parseTerminalRef>> };

/**
 * What you do to a trade once it is on: move the stop and the target, take
 * some off, add some, move a resting entry, close. Each is one call to the
 * venue and one line in the journal; the recent terminal log sits under it
 * so a refusal is read here rather than guessed at.
 */
type ManageAction = "entry" | "stop" | "target" | "take" | "add" | "exit";

function ManagePanel({
  action,
  setAction,
  live,
  book,
  rule,
  last,
  account,
  onNewOrder,
  ticketOpen,
}: {
  action: ManageAction | null;
  setAction: (v: ManageAction | null) => void;
  live: Live;
  book: BookData | undefined;
  rule: SymbolRules | null;
  last: number | null;
  account: string;
  onNewOrder: () => void;
  ticketOpen: boolean;
}) {
  const { toast } = useToast();
  const arm = useArm();
  const [, navigate] = useLocation();
  const { t, ref } = live;
  const resting = t.status === "pending";
  const pos = (book?.positions ?? []).find((p) => p.symbol === ref.symbol && p.positionSide === ref.positionSide) ?? null;
  const br = bracketsOf(ref, book?.orders ?? []);
  const waiting = resting ? ref.armOnFill : undefined;
  const currentStop = br.stop?.stopPrice ?? (waiting ? Number(waiting.stop.stopPrice) : null);
  const currentTarget = br.targets[0]?.stopPrice ?? (waiting?.targets[0] ? Number(waiting.targets[0].stopPrice) : null);
  const held = pos ? Math.abs(pos.amt) : t.size;
  const long = t.direction === "long";
  const entry = pos?.entryPrice || t.entryPrice;
  // Against the original risk: a stop moved to breakeven does not make the next tick a ten-R trade.
  const stopForR = ref.idea?.stop ?? t.initialStop ?? currentStop ?? null;
  const risk = stopForR != null ? Math.abs(t.entryPrice - stopForR) : null;
  const focus = useLayout().version === "v5";
  const rNow = !focus && pos && risk ? ((long ? 1 : -1) * (pos.markPrice - entry)) / risk : null;

  const [stopIn, setStopIn] = useState(currentStop != null ? String(currentStop) : "");
  const [targetIn, setTargetIn] = useState(currentTarget != null ? String(currentTarget) : "");
  const [entryIn, setEntryIn] = useState(String(t.entryPrice));
  const [takeQty, setTakeQty] = useState("");
  const [takeAtQty, setTakeAtQty] = useState("");
  const [takeAtPrice, setTakeAtPrice] = useState("");
  const [addQty, setAddQty] = useState("");
  const [addType, setAddType] = useState<"market" | "limit">("market");
  const [addPrice, setAddPrice] = useState("");
  // The fields follow the book until they are being typed in.
  useEffect(() => setStopIn(currentStop != null ? String(currentStop) : ""), [currentStop]);
  useEffect(() => setTargetIn(currentTarget != null ? String(currentTarget) : ""), [currentTarget]);
  useEffect(() => setEntryIn(String(t.entryPrice)), [t.entryPrice]);

  const move = useMoveBracket();
  const moveEntry = useMoveEntry();
  const reduce = useReduce();
  const add = useAddSize();
  const takeAt = useTakeAt();
  const cancelOrder = useCancelOrder();
  const close = useCloseTerminalTrade();
  const cancel = useCancelTerminalTrade();
  const busy = useTradesSending().has(t.id);
  // The original risk, for the one-click stops: breakeven and a locked R.
  const idea = ref.idea;
  const risk0 = (idea?.stop ?? t.initialStop) != null ? Math.abs(t.entryPrice - (idea?.stop ?? t.initialStop)!) : null;
  const dir = long ? 1 : -1;
  const beAt = t.entryPrice;
  const lockAt = risk0 != null ? t.entryPrice + dir * risk0 : null;
  const canLock = (p: number | null) => p != null && pos != null && (long ? pos.markPrice > p : pos.markPrice < p) && p !== currentStop;
  const heldFor = (() => {
    const ms = Date.now() - new Date(t.entryTime).getTime();
    if (!Number.isFinite(ms) || ms < 0) return null;
    const m = Math.floor(ms / 60_000);
    return m < 60 ? `${m}m` : m < 60 * 24 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
  })();
  const { data: log = [] } = useTerminalLog(true);
  const mineLog = log.filter((l) => l.tradeId === t.id).slice(0, 6);

  const run = (title: string, p: Promise<unknown>, done: string) =>
    p.then(() => toast({ title, description: done })).catch((err: any) => toast({ title: `${title} — not done`, description: said(err).slice(0, 220), variant: "destructive" }));
  const digits = rule ? Math.max(0, Math.round(-Math.log10(rule.tickSize))) : 2;
  const fmt = (v: number) => v.toFixed(digits);

  const tone = (v: number | null | undefined) => (v == null ? "" : v >= 0 ? "text-gain" : "text-loss");
  const sideCls = long ? "bg-gain/15 text-gain" : "bg-loss/15 text-loss";

  const actions: [ManageAction, string][] = [["stop", book && currentStop == null ? "Add stop" : "Stop"], ["target", book && currentTarget == null ? "Add target" : "Target"]];
  if (resting) actions.unshift(["entry", "Entry"]);
  else actions.push(["take", "Take profit"], ["add", "Add size"], ["exit", "Close"]);

  return (
    <Card className="overflow-hidden rounded-none border-0 bg-card shadow-none" data-testid="card-terminal-manage">
      {/* ---- the position ---- */}
      <div className="border-b border-border px-3 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`border-l-2 px-1.5 py-0.5 font-display text-xs font-semibold tracking-wide ${sideCls} ${long ? "border-gain" : "border-loss"}`}>{long ? "LONG" : "SHORT"}</span>
          <span className="break-all font-display text-base font-semibold">{ref.symbol}</span>
          {resting && <span className="text-xs text-muted-foreground">Resting</span>}
          <span className="ml-auto flex items-center gap-1 text-[11px] text-muted-foreground">
            <button type="button" className="inline-flex items-center gap-0.5 transition-colors hover:text-foreground" onClick={() => navigate(`/trade/${t.id}`)} title="Open the trade's page" data-testid="link-manage-trade">
              #{t.id} <ExternalLink className="h-3 w-3" />
            </button>
            <span>· {ref.leverage}×</span>
          </span>
        </div>
        {(!focus || !action || action === "take" || action === "add" || action === "exit") && <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            {!resting && <div className="mb-1 text-xs text-muted-foreground">Unrealized P&L</div>}
            {pos && !resting ? (
              <div className={`font-mono text-2xl font-semibold leading-none tabular-nums ${tone(pos.unrealized)}`} data-testid="text-manage-upnl">
                {fmtMoney(pos.unrealized)}
                {rNow != null && <span className="ml-2 text-sm font-medium opacity-80">{rNow >= 0 ? "+" : ""}{rNow.toFixed(2)}R</span>}
              </div>
            ) : (
              <div className="font-mono text-2xl font-semibold leading-none text-muted-foreground">—</div>
            )}
            <div className="mt-1.5 font-mono text-[12px] text-muted-foreground">
              {num(held)} {rule?.baseAsset ?? ""} @ {num(entry)}
            </div>
          </div>
          {pos && !resting && (
            <div className="grid w-full grid-cols-3 gap-2 border-t border-border pt-2 font-mono text-xs tabular-nums" data-testid="text-manage-position">
              <div><div className="mb-1 font-sans text-muted-foreground">Mark</div>{num(pos.markPrice)}</div>
              <div><div className="mb-1 font-sans text-muted-foreground">Liq. price</div>{pos.liquidationPrice != null ? num(pos.liquidationPrice) : "—"}</div>
              <div><div className="mb-1 font-sans text-muted-foreground">Duration</div>{heldFor ?? "—"}</div>
            </div>
          )}
        </div>}
        {(!focus || (!action && (currentStop !== (idea?.stop ?? t.initialStop) || currentTarget !== (idea?.targets[0] ?? t.initialTarget) || entry !== (idea?.entry ?? t.entryPrice)))) && (
        <p className="mt-2 font-mono text-[11px] text-muted-foreground/80">
          idea · {num(ref.idea?.entry ?? t.entryPrice)} · stop {(ref.idea?.stop ?? t.initialStop) != null ? num((ref.idea?.stop ?? t.initialStop)!) : "—"} · target{" "}
          {(ref.idea?.targets[0] ?? t.initialTarget) != null ? num((ref.idea?.targets[0] ?? t.initialTarget)!) : "—"}
        </p>
        )}
        {!resting && (!focus || planVerdictOf(t, ref).verdict) && <PlanWatchLine t={t} ref_={ref} mark={focus ? null : pos?.markPrice ?? last} />}
      </div>

      <div className={focus ? "space-y-3 p-3" : "space-y-4 p-3.5"}>
        {focus && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Manage trade">
            {actions.map(([key, label]) => (
              <button key={key} type="button" aria-expanded={action === key}
                onClick={() => setAction(action === key ? null : key)}
                className={`rounded-md border px-2.5 py-1.5 text-xs font-medium ${action === key ? "border-primary bg-secondary" : "border-border hover:bg-secondary"} ${key === "exit" || (key === "stop" && book && !currentStop) ? "text-loss" : ""}`}>
                {label}
              </button>
            ))}
            {!resting && <button type="button" onClick={onNewOrder} className="rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-secondary">{ticketOpen ? "Hide ticket" : "New order"}</button>}
          </div>
        )}
        {resting && (!focus || action === "entry") && (
          <section className="space-y-1.5">
            <SectionLabel>Resting entry</SectionLabel>
            <div className="grid grid-cols-[1fr_auto_auto] items-center gap-1.5">
              <Input aria-label="Entry price" value={entryIn} onChange={(e) => setEntryIn(e.target.value)} inputMode="decimal" className="h-8 font-mono text-sm" data-testid="input-manage-entry" />
              <Button size="sm" variant="outline" className={CHIP} disabled={busy || numOrNull(entryIn) == null || numOrNull(entryIn) === t.entryPrice}
                onClick={() => run("Entry moved", moveEntry.mutateAsync({ tradeId: t.id, price: numOrNull(entryIn)! }), `Resting at ${entryIn}.`)} data-testid="button-manage-move-entry">
                Move
              </Button>
              <Button size="sm" variant="ghost" className={`${CHIP} text-muted-foreground`} disabled={busy}
                onClick={() => run("Cancelled", cancel.mutateAsync(t.id), "The resting order is off the book.")} data-testid="button-manage-cancel">
                Cancel
              </Button>
            </div>
          </section>
        )}

        {/* ---- protection ---- */}
        {(!focus || action === "stop") && (<section className="space-y-1.5">
          <div className="flex items-center justify-between">
            <SectionLabel tone={book && currentStop == null && !waiting ? "text-loss" : undefined}>
              Stop{currentStop == null ? (waiting ? " · on fill" : book ? " · none resting" : " · unknown") : br.stop ? "" : " · on fill"}
            </SectionLabel>
            {!resting && pos && rNow != null && <span className="font-mono text-[11px] text-muted-foreground">{rNow >= 0 ? "+" : ""}{rNow.toFixed(2)}R now</span>}
          </div>
          <div className="grid grid-cols-[1fr_auto] items-center gap-1.5">
            <Input aria-label="Stop price" value={stopIn} onChange={(e) => setStopIn(e.target.value)} inputMode="decimal" placeholder="stop price" className={`h-8 font-mono text-sm ${currentStop == null && !waiting ? "border-loss/50" : ""}`} data-testid="input-manage-stop" />
            <Button size="sm" variant="outline" className={CHIP} disabled={busy || numOrNull(stopIn) == null || numOrNull(stopIn) === currentStop}
              onClick={() => run("Stop set", move.mutateAsync({ tradeId: t.id, kind: "stop", price: numOrNull(stopIn)! }), `${ref.symbol} stop ${stopIn}.`)} data-testid="button-manage-set-stop">
              {currentStop == null ? "Place" : "Set"}
            </Button>
          </div>
          {!resting && (
            <details open={!focus || undefined}>
              <summary className={focus ? "cursor-pointer py-1 text-xs text-muted-foreground" : "hidden"}>Stop shortcuts</summary>
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant="outline" className={CHIP} disabled={busy || !canLock(beAt)} title="Move the stop to entry before fees and slippage"
                onClick={() => run("Stop at breakeven", move.mutateAsync({ tradeId: t.id, kind: "stop", price: beAt }), `${ref.symbol} stop ${num(beAt)}.`)} data-testid="button-manage-be">
                → breakeven
              </Button>
              {lockAt != null && (
                <Button size="sm" variant="outline" className={CHIP} disabled={busy || !canLock(lockAt)} title="Stop one original risk into profit"
                  onClick={() => run("Locked +1R", move.mutateAsync({ tradeId: t.id, kind: "stop", price: lockAt }), `${ref.symbol} stop ${num(lockAt)}.`)} data-testid="button-manage-lock-1r">
                  lock +1R
                </Button>
              )}
            </div>
            </details>
          )}
        </section>)}

        {/* ---- target ---- */}
        {(!focus || action === "target") && (<section className="space-y-1.5">
          <SectionLabel>Target{currentTarget == null ? (book ? " · none" : " · unknown") : br.targets.length ? "" : " · on fill"}</SectionLabel>
          <div className="grid grid-cols-[1fr_auto] items-center gap-1.5">
            <Input aria-label="Target price" value={targetIn} onChange={(e) => setTargetIn(e.target.value)} inputMode="decimal" placeholder="target price" className="h-8 font-mono text-sm" data-testid="input-manage-target" />
            <Button size="sm" variant="outline" className={CHIP} disabled={busy || numOrNull(targetIn) == null || numOrNull(targetIn) === currentTarget}
              onClick={() => run("Target set", move.mutateAsync({ tradeId: t.id, kind: "target", price: numOrNull(targetIn)! }), `${ref.symbol} target ${targetIn}.`)} data-testid="button-manage-set-target">
              {currentTarget == null ? "Place" : "Set"}
            </Button>
          </div>
        </section>)}

        {!resting && (
          <>
            {/* ---- take profit ---- */}
            {(!focus || action === "take") && (<section className="space-y-1.5">
              <SectionLabel>Take profit</SectionLabel>
              <div className="flex flex-wrap items-center gap-1.5">
                {[0.25, 0.5, 0.75].map((f) => (
                  <Button key={f} size="sm" variant="outline" className={`${CHIP} ${arm.armed === `take-${f}` ? ARMED : ""}`} disabled={busy || !pos}
                    onClick={() => arm.press(`take-${f}`, () => run(`Took ${Math.round(f * 100)}%`, reduce.mutateAsync({ tradeId: t.id, fraction: f }), `${fmt(held * f)} ${rule?.baseAsset ?? ""} off at market.`))} data-testid={`button-manage-take-${Math.round(f * 100)}`}>
                    {arm.armed === `take-${f}` ? `Sell ${fmt(held * f)}?` : `${Math.round(f * 100)}%`}
                  </Button>
                ))}
                <Input aria-label="Quantity to close" value={takeQty} onChange={(e) => setTakeQty(e.target.value)} placeholder="qty" inputMode="decimal" className="h-7 w-20 font-mono text-[12px]" data-testid="input-manage-take-qty" />
                <Button size="sm" variant="outline" className={CHIP} disabled={busy || !pos || numOrNull(takeQty) == null}
                  onClick={() => run("Took profit", reduce.mutateAsync({ tradeId: t.id, qty: numOrNull(takeQty)! }), `${takeQty} off at market.`).then(() => setTakeQty(""))} data-testid="button-manage-take-qty">
                  at market
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Input aria-label="Take profit quantity" value={takeAtQty} onChange={(e) => setTakeAtQty(e.target.value)} placeholder="qty" inputMode="decimal" className="h-7 w-20 font-mono text-[12px]" data-testid="input-manage-take-at-qty" />
                <Input aria-label="Take profit price" value={takeAtPrice} onChange={(e) => setTakeAtPrice(e.target.value)} placeholder="at price" inputMode="decimal" className="h-7 w-24 font-mono text-[12px]" data-testid="input-manage-take-at-price" />
                <Button size="sm" variant="outline" className={CHIP} disabled={busy || !pos || numOrNull(takeAtQty) == null || numOrNull(takeAtPrice) == null}
                  onClick={() => run("Take resting", takeAt.mutateAsync({ tradeId: t.id, qty: numOrNull(takeAtQty)!, price: numOrNull(takeAtPrice)! }), `${takeAtQty} off at ${takeAtPrice} when it gets there.`).then(() => { setTakeAtQty(""); setTakeAtPrice(""); })} data-testid="button-manage-take-at">
                  rest it
                </Button>
              </div>
              {br.targets.filter((o) => !o.closePosition).length > 0 && (
                <ul className="space-y-0.5 font-mono text-[11px] text-muted-foreground" data-testid="list-manage-takes">
                  {br.targets.filter((o) => !o.closePosition).map((o) => (
                    <li key={o.orderId} className="flex items-center gap-2">
                      <span className="h-1 w-1 rounded-full bg-gain" />
                      <span>take {num(o.origQty)} at {num(o.stopPrice ?? 0)}</span>
                      <button type="button" className="inline-flex items-center text-muted-foreground transition-colors hover:text-loss" disabled={cancelOrder.isPending} title="Cancel this take"
                        onClick={() => run("Take cancelled", cancelOrder.mutateAsync({ account, symbol: ref.symbol, orderId: o.orderId }), "Off the book.")} data-testid={`button-manage-cancel-take-${o.orderId}`}>
                        <X className="h-3 w-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>)}

            {/* ---- add ---- */}
            {(!focus || action === "add") && (<section className="space-y-1.5">
              <SectionLabel>Add size</SectionLabel>
              <div className="flex flex-wrap items-center gap-1.5">
                <Input aria-label="Quantity to add" value={addQty} onChange={(e) => setAddQty(e.target.value)} placeholder="qty" inputMode="decimal" className="h-7 w-20 font-mono text-[12px]" data-testid="input-manage-add-qty" />
                <Segmented size="xs" value={addType} onChange={setAddType} ariaLabel="Add at" options={[{ id: "market", label: "market", testId: "button-manage-add-market" }, { id: "limit", label: "limit", testId: "button-manage-add-limit" }]} />
                {addType === "limit" && (
                  <Input aria-label="Add price" value={addPrice} onChange={(e) => setAddPrice(e.target.value)} placeholder={last != null ? fmt(last) : "price"} inputMode="decimal" className="h-7 w-24 font-mono text-[12px]" data-testid="input-manage-add-price" />
                )}
                <Button size="sm" variant="outline" className={CHIP} disabled={busy || numOrNull(addQty) == null || (addType === "limit" && numOrNull(addPrice) == null)}
                  onClick={() => run("Added", add.mutateAsync({ tradeId: t.id, qty: numOrNull(addQty)!, price: addType === "limit" ? numOrNull(addPrice) : null }), addType === "limit" ? `${addQty} resting at ${addPrice}.` : `${addQty} more at market.`).then(() => setAddQty(""))} data-testid="button-manage-add">
                  add
                </Button>
              </div>
              {(ref.addOrderIds?.length ?? 0) > 0 && (
                <p className="font-mono text-[11px] text-muted-foreground">
                  {(book?.orders ?? []).filter((o) => ref.addOrderIds!.includes(o.orderId)).map((o) => `${num(o.origQty)} resting at ${num(o.price ?? 0)}`).join(" · ") || `${ref.addOrderIds!.length} add${ref.addOrderIds!.length === 1 ? "" : "s"} filled`}
                </p>
              )}
            </section>)}

            {(!focus || action === "exit") && <div className="grid grid-cols-[1fr_auto] gap-2 pt-1">
              <Button variant="outline" className="h-9 border-loss/40 text-xs font-semibold text-loss hover:bg-loss/10 hover:text-loss" disabled={busy || !pos}
                onClick={() => arm.press("close", () => run("Closed at market", close.mutateAsync(t.id), "The position is flat and the brackets are off."))} data-testid="button-manage-close">
                {arm.armed === "close" ? `Close ${fmt(held)} ${rule?.baseAsset ?? ""} at market? Press again` : "Close at market"}
              </Button>
              {!focus && <Button variant="ghost" className="h-9 text-xs text-muted-foreground" onClick={onNewOrder} data-testid="button-manage-new-order">
                {ticketOpen ? "Hide ticket" : "New order"}
              </Button>}
            </div>}
          </>
        )}

        {!focus && mineLog.length > 0 && (
          <ul className="space-y-0.5 border-t border-border/60 pt-2 font-mono text-[11px]" data-testid="list-manage-log">
            {mineLog.map((l) => (
              <li key={l.id} className={`flex gap-2 truncate ${l.ok ? "text-muted-foreground/80" : "text-loss"}`} title={l.response ?? ""}>
                <span className="shrink-0 tabular-nums">{new Date(l.at).toLocaleTimeString(undefined, { hour: "2-digit", hourCycle: "h23", minute: "2-digit", second: "2-digit" })}</span>
                <span className="truncate">{l.action} {l.ok ? "" : `— ${(l.response ?? "").slice(0, 80)}`}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

/** One scale for every small action on the desk. */
// Taller under the sm breakpoint: these send orders, and a thumb needs more than 28px to hit the right one.
const CHIP = "h-9 sm:h-7 rounded-md border-border/60 bg-secondary/30 px-2.5 font-mono text-[12px] hover:bg-secondary/70 disabled:opacity-40";
/** The look of a button that has been pressed once and will act on the second press. */
const ARMED = "border-loss/70 bg-loss/15 text-loss hover:bg-loss/25";

/**
 * Two presses for anything that sends a market order.
 *
 * Entering a position asks for the word SEND; leaving one took a single tap
 * on a 28px chip beside two others. The first press arms the button, which
 * then says what it is about to do, and the second within three seconds
 * does it. Left alone, it goes back to what it was.
 */
function useArm(ms = 3000) {
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(null), ms);
    return () => clearTimeout(t);
  }, [armed, ms]);
  const press = (key: string, go: () => void) => {
    if (armed === key) {
      setArmed(null);
      go();
    } else setArmed(key);
  };
  return { armed, press };
}

function SectionLabel({ children, tone }: { children: React.ReactNode; tone?: string }) {
  return <span className={`block font-display text-sm font-semibold ${tone ?? "text-muted-foreground"}`}>{children}</span>;
}


/** Which original level the tape has reached, and what set-and-forget would be worth now. */
function PlanWatchLine({ t, ref_, mark }: { t: TradeWithTags; ref_: NonNullable<ReturnType<typeof parseTerminalRef>>; mark: number | null }) {
  const w = ref_.planWatch;
  const plan = planVerdictOf(t, ref_);
  const idea = ref_.idea;
  const nowR = rAt(mark, t.entryPrice, idea?.stop ?? t.initialStop, t.direction);
  const hhmm = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  if (plan.verdict) {
    const stop = plan.verdict === "stop_first";
    return (
      <p className={`mt-1 text-[12px] font-medium ${stop ? "text-loss" : "text-gain"}`} data-testid="text-manage-plan-hit">
        Original {stop ? "stop" : "target"} hit{plan.at ? ` at ${hhmm(plan.at)}` : ""} — set and forget {plan.planR != null ? fmtR(plan.planR) : ""}
        {nowR != null && <span className="text-muted-foreground">; you are at {fmtR(nowR)}</span>}
      </p>
    );
  }
  return (
    <p className="mt-1 text-[11px] text-muted-foreground/80" data-testid="text-manage-plan-watch">
      {w ? "Neither original level reached yet" : "Watching the tape for the original levels"}
      {nowR != null && ` · ${fmtR(nowR)} now`}
    </p>
  );
}


/** The resting brackets that carry a trade's tag. */
/** The brackets on the book for a trade: by the tag its own orders carry, or by the ids an adopted one was given. */
function bracketsOf(ref: { tag: string; stopOrderId?: number | null; targetOrderIds?: number[] } | null, orders: VenueOrder[]): { stop: VenueOrder | null; targets: VenueOrder[] } {
  if (!ref) return { stop: null, targets: [] };
  const ids = new Set([ref.stopOrderId, ...(ref.targetOrderIds ?? [])].filter((x): x is number => x != null));
  const mine = orders.filter((o) => o.clientOrderId.startsWith(ref.tag) || ids.has(o.orderId));
  return {
    stop: mine.find((o) => o.type === "STOP_MARKET") ?? null,
    targets: mine.filter((o) => o.type === "TAKE_PROFIT_MARKET"),
  };
}

/* ------------------------------ the bottom panel ------------------------------ */

const UP = "text-gain";
const DOWN = "text-loss";

function Tick({ k, v, tone = "" }: { k: string; v: string; tone?: string }) {
  return (
    <span className="flex flex-col gap-0.5 whitespace-nowrap leading-tight">
      <span className="text-xs text-muted-foreground">{k}</span>
      <span className={`font-mono text-[13px] font-medium tabular-nums ${tone}`}>{v}</span>
    </span>
  );
}

/** Stop and target share a row. Give each value the full field width below its label and unit. */
function Row({ label, unit, value, onChange, disabled, placeholder, tone = "", right, testId }: { label: string; unit?: string; value: string; onChange: (v: string) => void; disabled?: boolean; placeholder?: string; tone?: string; right?: React.ReactNode; testId: string }) {
  return (
    <label className={`min-w-0 items-center rounded-sm border border-input bg-background px-2.5 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/40 ${tone ? "grid grid-cols-[minmax(0,1fr)_auto] gap-x-1 py-1.5" : "flex h-10 gap-2"} ${disabled ? "opacity-70" : ""}`}>
      <span className={`shrink-0 text-[12px] ${tone || "text-muted-foreground"}`}>{label}</span>
      <input value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} placeholder={placeholder} inputMode="decimal" className="col-span-2 row-start-2 w-full min-w-0 flex-1 bg-transparent text-right font-mono text-sm tabular-nums outline-none placeholder:text-muted-foreground/60 max-sm:text-base" data-testid={testId} />
      {right}
      {unit && <span className="shrink-0 text-[12px] text-muted-foreground">{unit}</span>}
    </label>
  );
}

type Mine = { t: TradeWithTags; ref: NonNullable<ReturnType<typeof parseTerminalRef>> };

/**
 * Positions, open orders and the log, as tabs under the chart: the venue's
 * own arrangement, which is where a trader's eyes already go. A position row
 * is the way to its trade; the quick actions sit at its end.
 */
function BottomPanel({ account, mine, bookQuery, tradeQuery, selectedId, onSelect }: {
  account: string; mine: Mine[]; bookQuery: ReturnType<typeof useTerminalBook>; tradeQuery: ReturnType<typeof useTerminalTrades>;
  selectedId: number | null; onSelect: (x: Mine) => void;
}) {
  const book = bookQuery.data;
  const [tab, setTab] = useState<"positions" | "orders" | "log">("positions");
  const positions = book?.positions ?? [];
  const orders = book?.orders ?? [];
  const unmanaged = positions.filter((p) => !mine.some((m) => m.ref.symbol === p.symbol && m.ref.positionSide === p.positionSide));
  const logQuery = useTerminalLog(tab === "log");
  const log = logQuery.data ?? [];
  const haveTrades = tradeQuery.data != null;
  const bookCurrent = bookQuery.isSuccess && !bookQuery.isPaused;
  const tradesCurrent = tradeQuery.isSuccess && !tradeQuery.isPaused;
  const showPositions = mine.length > 0 || unmanaged.length > 0 || (bookCurrent && tradesCurrent);
  const tabs: { id: typeof tab; label: string; n: number }[] = [
    { id: "positions", label: "Positions", n: haveTrades && book ? mine.length + unmanaged.length : 0 },
    { id: "orders", label: "Open Orders", n: orders.length },
    { id: "log", label: "Log", n: 0 },
  ];
  return (
    <div className="min-w-0 overflow-hidden bg-card" data-testid="card-terminal-book">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-3 text-[13px] font-medium">
        {tabs.map((x) => (
          <button key={x.id} type="button" onClick={() => setTab(x.id)} aria-pressed={tab === x.id} className={`-mb-px border-b-2 py-2 transition-colors ${tab === x.id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`} data-testid={`tab-terminal-${x.id}`}>
            {x.label}
            {x.n > 0 && <span className="ml-1.5 font-mono text-xs text-muted-foreground">{x.n}</span>}
          </button>
        ))}
        <span className="ml-auto max-w-full break-words py-1 text-xs text-muted-foreground">{tab === "log" ? "All accounts" : account}</span>
      </div>
      {tab === "log" ? <ReadStatus label="Log" query={logQuery} /> : (
        <>
          <ReadStatus label="Venue book" query={bookQuery} />
          <ReadStatus label="Journal" query={tradeQuery} />
        </>
      )}
      <div key={tab} className="terminal-book-scroll overflow-auto" role="region" aria-label={tabs.find((item) => item.id === tab)?.label} tabIndex={0}>
        {tab === "positions" && showPositions && <PositionsTable tradesCurrent={tradesCurrent} account={account} mine={mine} book={book} selectedId={selectedId} onSelect={onSelect} unmanaged={unmanaged} />}
        {tab === "orders" && (bookCurrent || orders.length > 0) && <OrdersTable account={account} mine={tradesCurrent ? mine : undefined} orders={orders} />}
        {tab === "log" && (
          <ul className="min-w-[34rem] divide-y divide-border/30 px-3 py-1 font-mono text-[12px]" data-testid="list-terminal-log">
            {logQuery.isSuccess && !logQuery.isPaused && log.length === 0 && <li className="py-3 text-center text-muted-foreground">Nothing yet.</li>}
            {log.slice(0, 40).map((l) => (
              <li key={l.id} className={`flex gap-3 py-1 ${l.ok ? "text-muted-foreground" : DOWN}`} title={l.response ?? ""}>
                <span className="shrink-0 tabular-nums">{new Date(l.at).toLocaleTimeString(undefined, { hour: "2-digit", hourCycle: "h23", minute: "2-digit", second: "2-digit" })}</span>
                <span className="w-24 shrink-0 truncate" title={l.account}>{l.account}</span>
                <span className="w-24 shrink-0 truncate text-foreground/80" title={l.action}>{l.action}</span>
                {l.tradeId != null && <span className="shrink-0">#{l.tradeId}</span>}
                <span className="truncate">{l.ok ? (l.request ?? "").slice(0, 120) : `failed — ${(l.response ?? "").slice(0, 120)}`}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const TH = "px-2 py-1.5 text-left text-[11px] font-medium text-muted-foreground whitespace-nowrap first:pl-3 last:pr-3";
const TD = "px-2 py-2 font-mono text-[12px] tabular-nums whitespace-nowrap first:pl-3 last:pr-3";

function PositionsTable({ account, mine, book, selectedId, onSelect, unmanaged, tradesCurrent }: { tradesCurrent: boolean; account: string; mine: Mine[]; book: ReturnType<typeof useTerminalBook>["data"]; selectedId: number | null; onSelect: (x: Mine) => void; unmanaged: VenuePositionRow[] }) {
  const focus = useLayout().version === "v5";
  const { toast } = useToast();
  const arm = useArm();
  const [, navigate] = useLocation();
  const close = useCloseTerminalTrade();
  const cancel = useCancelTerminalTrade();
  const reduce = useReduce();
  const sending = useTradesSending();
  const move = useMoveBracket();
  const adopt = useAdoptPosition();
  const act = (what: "close" | "cancel", id: number) =>
    (what === "close" ? close : cancel)
      .mutateAsync(id)
      .then((r) => toast({ title: what === "close" ? "Closed at market" : "Cancelled", description: `Trade #${id} is ${r.trade.status}.` }))
      .catch((err: any) => toast({ title: "Not done", description: said(err).slice(0, 200), variant: "destructive" }));
  const positions = book?.positions ?? [];
  const posFor = (symbol: string, side: "LONG" | "SHORT") => positions.find((p) => p.symbol === symbol && p.positionSide === side);
  if (mine.length === 0 && unmanaged.length === 0) return <p className="px-3 py-6 text-center text-[12px] text-muted-foreground">No open positions.</p>;
  return (
    <table className="terminal-positions w-full min-w-[560px] border-collapse">
      <thead>
        <tr className="border-b border-border/30">
          <th className={TH}>Symbol</th>
          <th className={TH}>Size</th>
          <th className={TH}>Entry / Mark</th>
          <th className={TH}>Margin / Liq.</th>
          <th className={TH}>P&L (ROI){!focus && " / R"}</th>
          <th className={TH}>Protection</th>
          <th className={TH}><span className="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border/30">
        {mine.map(({ t, ref }) => {
          const p = posFor(ref.symbol, ref.positionSide);
          const br = bracketsOf(ref, book?.orders ?? []);
          const waiting = t.status === "pending" ? ref.armOnFill : undefined;
          const stop0 = ref.idea?.stop ?? t.initialStop ?? null;
          const risk0 = stop0 != null ? Math.abs(t.entryPrice - stop0) : null;
          const rNow = p && risk0 ? ((t.direction === "long" ? 1 : -1) * (p.markPrice - t.entryPrice)) / risk0 : null;
          const selected = selectedId === t.id;
          const long = t.direction === "long";
          const size = p && t.status === "open" ? Math.abs(p.amt) : t.size;
          const entryPx = p && t.status === "open" && p.entryPrice ? p.entryPrice : t.entryPrice;
          const margin = p ? (size * entryPx) / (ref.leverage || 1) : null;
          const roi = p && margin ? (p.unrealized / margin) * 100 : null;
          const stopPx = br.stop?.stopPrice ?? (waiting ? Number(waiting.stop.stopPrice) : null);
          return (
            <tr
              key={t.id}
              aria-current={selected ? "true" : undefined}
              className={`cursor-pointer transition-colors ${selected ? "bg-primary/10" : "hover:bg-secondary/40"}`}
              onClick={() => onSelect({ t, ref })}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
                e.preventDefault();
                if (!e.repeat) onSelect({ t, ref });
              }}
              aria-pressed={selected}
              data-testid={`row-terminal-trade-${t.id}`}
            >
              <td className={TD}>
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 font-display text-sm font-semibold"><SymbolIcon symbol={ref.symbol} size={14} />{ref.symbol}</span>
                  <span className={`font-sans font-medium ${long ? UP : DOWN}`}>{long ? "Long" : "Short"} {ref.leverage}×</span>
                  {t.status === "pending" && <span className="font-sans text-muted-foreground">Resting</span>}
                </div>
              </td>
              <td className={`${TD} ${long ? UP : DOWN}`}>{num(size)} {ref.symbol.replace(/USDT$|USDC$|BUSD$/, "")}</td>
              <td className={`${TD} leading-tight`}>
                <div>{num(entryPx)}</div>
                <div className="text-muted-foreground">{p ? num(p.markPrice) : "—"}</div>
              </td>
              <td className={`${TD} leading-tight`}>
                <div>{margin != null ? fmtAmount(margin, 2) : "—"}</div>
                <div className="text-amber-400/80">{p?.liquidationPrice != null ? num(p.liquidationPrice) : "—"}</div>
              </td>
              <td className={`${TD} leading-tight ${p ? (p.unrealized >= 0 ? UP : DOWN) : ""}`}>
                {p ? (
                  <>
                    <div>
                      {fmtMoney(p.unrealized)}
                      {roi != null && <span className="ml-1 text-[11px]">({roi >= 0 ? "+" : ""}{roi.toFixed(2)}%)</span>}
                    </div>
                    {!focus && <div className={`text-[11px] ${rNow == null ? "text-muted-foreground" : rNow >= 0 ? UP : DOWN}`}>{fmtR(rNow)}</div>}
                  </>
                ) : t.status === "pending" ? (
                  <span className="text-muted-foreground">resting</span>
                ) : (
                  "—"
                )}
              </td>
              <td className={`${TD} leading-tight`}>
                <div className={UP}><span className="text-muted-foreground">TP </span>{br.targets.length ? br.targets.map((o) => num(o.stopPrice!)).join(" / ") : "—"}</div>
                <div className={!book && !waiting ? "text-muted-foreground" : stopPx == null ? `${DOWN} font-semibold` : DOWN}>
                  <span className="text-muted-foreground">SL </span>{stopPx != null ? num(stopPx) : book ? "no stop" : "unknown"}
                  {waiting && <span className="ml-1 text-[11px] text-muted-foreground">on fill</span>}
                </div>
              </td>
              <td className={`${TD} text-right`} onClick={(e) => e.stopPropagation()}>
                <span className="inline-flex items-center gap-1">
                  {t.status === "pending" ? (
                    <Button size="sm" variant="ghost" className={CHIP} onClick={() => void act("cancel", t.id)} disabled={cancel.isPending} data-testid={`button-terminal-cancel-${t.id}`}>
                      Cancel
                    </Button>
                  ) : (
                    <>
                      {!focus && p && stop0 != null && (long ? p.markPrice > t.entryPrice : p.markPrice < t.entryPrice) && br.stop?.stopPrice !== t.entryPrice && (
                        <Button size="sm" variant="ghost" className={CHIP} disabled={move.isPending} title="Stop to breakeven"
                          onClick={() => move.mutateAsync({ tradeId: t.id, kind: "stop", price: t.entryPrice }).then(() => toast({ title: "Stop at breakeven" })).catch((err: any) => toast({ title: "Not moved", description: said(err).slice(0, 200), variant: "destructive" }))}
                          data-testid={`button-terminal-be-${t.id}`}>
                          BE
                        </Button>
                      )}
                      {p && (
                        <Button size="sm" variant="ghost" className={CHIP} disabled={sending.has(t.id)} title="Take half off at market"
                          onClick={() => arm.press(`half-${t.id}`, () => void reduce.mutateAsync({ tradeId: t.id, fraction: 0.5 }).then(() => toast({ title: "Took 50%" })).catch((err: any) => toast({ title: "Not taken", description: said(err).slice(0, 200), variant: "destructive" })))}
                          data-testid={`button-terminal-half-${t.id}`}>
                          {arm.armed === `half-${t.id}` ? "Close half?" : "50%"}
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" className={`${CHIP} ${arm.armed === `close-${t.id}` ? ARMED : DOWN}`} title="Close the whole position at market" onClick={() => arm.press(`close-${t.id}`, () => void act("close", t.id))} disabled={close.isPending} data-testid={`button-terminal-close-${t.id}`}>
                        {arm.armed === `close-${t.id}` ? `Close ${t.symbol}?` : "Close"}
                      </Button>
                    </>
                  )}
                  <button type="button" className="ml-1 text-muted-foreground transition-colors hover:text-foreground" title="Open the trade's page" onClick={() => navigate(`/trade/${t.id}`)} data-testid={`link-terminal-trade-${t.id}`}>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                </span>
              </td>
            </tr>
          );
        })}
        {unmanaged.map((p) => (
          <tr key={`${p.symbol}-${p.positionSide}`} className="text-muted-foreground" data-testid={`row-terminal-unmanaged-${p.symbol}`}>
            <td className={TD}>
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 font-display text-sm font-semibold text-foreground"><SymbolIcon symbol={p.symbol} size={14} />{p.symbol}</span>
                <span className="font-sans">{p.positionSide} {p.leverage || ""}{p.leverage ? "×" : ""}</span>
                <span className="font-sans">{tradesCurrent ? "not from this terminal" : "Journal link unknown"}</span>
              </div>
            </td>
            <td className={TD}>{num(Math.abs(p.amt))}</td>
            <td className={`${TD} leading-tight`}>
              <div>{num(p.entryPrice)}</div>
              <div>{num(p.markPrice)}</div>
            </td>
            <td className={`${TD} leading-tight`}>
              <div>—</div>
              <div className="text-amber-400/80">{p.liquidationPrice != null ? num(p.liquidationPrice) : "—"}</div>
            </td>
            <td className={`${TD} ${p.unrealized >= 0 ? UP : DOWN}`}>{fmtMoney(p.unrealized)}</td>
            <td className={TD}>—</td>
            <td className={`${TD} text-right`}>
              {tradesCurrent && (p.positionSide === "LONG" || p.positionSide === "SHORT") && (
                <Button size="sm" variant="outline" className={CHIP} disabled={adopt.isPending}
                  onClick={() =>
                    adopt
                      .mutateAsync({ account, symbol: p.symbol, positionSide: p.positionSide as "LONG" | "SHORT" })
                      .then((r) => toast({ title: "Adopted", description: `Trade #${r.trade.id} now manages ${p.symbol} ${p.positionSide}.` }))
                      .catch((err: any) => toast({ title: "Not adopted", description: said(err).slice(0, 200), variant: "destructive" }))
                  }
                  data-testid={`button-terminal-adopt-${p.symbol}`}>
                  Adopt
                </Button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

type VenuePositionRow = NonNullable<ReturnType<typeof useTerminalBook>["data"]>["positions"][number];

function OrdersTable({ account, mine, orders }: { account: string; mine: Mine[] | undefined; orders: VenueOrder[] }) {
  const { toast } = useToast();
  const cancel = useCancelOrder();
  const roleOf = (o: VenueOrder): { trade: number | null; role: string } => {
    if (!mine) return { trade: null, role: "Unknown" };
    for (const { t, ref } of mine) {
      if (ref.symbol !== o.symbol) continue;
      if (ref.entryOrderId === o.orderId) return { trade: t.id, role: "entry" };
      if (ref.stopOrderId === o.orderId) return { trade: t.id, role: "stop loss" };
      if (ref.targetOrderIds.includes(o.orderId)) return { trade: t.id, role: o.closePosition ? "take profit" : "partial take" };
      if ((ref.addOrderIds ?? []).includes(o.orderId)) return { trade: t.id, role: "add" };
      if (o.clientOrderId.startsWith(ref.tag)) return { trade: t.id, role: o.type.replace(/_/g, " ").toLowerCase() };
    }
    return { trade: null, role: "not from this terminal" };
  };
  if (orders.length === 0) return <p className="px-3 py-6 text-center text-[12px] text-muted-foreground">No open orders.</p>;
  return (
    <table className="w-full min-w-[560px] border-collapse" data-testid="card-terminal-orders">
      <thead>
        <tr className="border-b border-border/30">
          <th className={TH}>Symbol</th>
          <th className={TH}>Type</th>
          <th className={TH}>Side</th>
          <th className={`${TH} text-right`}>Price</th>
          <th className={`${TH} text-right`}>Amount</th>
          <th className={`${TH} text-right`}>Trigger</th>
          <th className={TH}>Trade</th>
          <th className={`${TH} text-right`}>Cancel</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border/30">
        {[...orders]
          .sort((a, b) => b.time - a.time)
          .map((o) => {
            const r = roleOf(o);
            return (
              <tr key={`${o.symbol}-${o.orderId}`} className="hover:bg-secondary/20" data-testid={`row-terminal-order-${o.orderId}`}>
                <td className={`${TD} leading-tight`}>
                  <div>
                    <span className="inline-flex items-center gap-1.5 font-display text-sm font-semibold"><SymbolIcon symbol={o.symbol} size={14} />{o.symbol}</span> <span className="font-sans text-muted-foreground">{o.positionSide}</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground">{o.time ? new Date(o.time).toLocaleString(undefined, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : ""}</div>
                </td>
                <td className={`${TD} text-muted-foreground`}>{o.type.replace(/_/g, " ").toLowerCase()}</td>
                <td className={`${TD} ${o.side === "BUY" ? UP : DOWN}`}>{o.side === "BUY" ? "Buy" : "Sell"}</td>
                <td className={`${TD} text-right`}>{o.price != null ? num(o.price) : o.type.includes("MARKET") ? "Market" : "—"}</td>
                <td className={`${TD} text-right`}>{o.closePosition ? "All" : num(o.origQty)}</td>
                <td className={`${TD} text-right`}>{o.stopPrice != null ? `Mark ≤≥ ${num(o.stopPrice)}`.replace("≤≥", o.side === "SELL" ? (o.type.startsWith("TAKE") ? "≥" : "≤") : o.type.startsWith("TAKE") ? "≤" : "≥") : "—"}</td>
                <td className={`${TD} text-[11px] ${r.trade == null ? "text-amber-500/90" : "text-muted-foreground"}`}>{r.trade != null ? `#${r.trade} · ${r.role}` : r.role}</td>
                <td className={`${TD} text-right`}>
                  <button
                    type="button"
                    className="text-muted-foreground transition-colors hover:text-loss disabled:opacity-50"
                    disabled={cancel.isPending}
                    aria-label={`Cancel ${o.symbol} ${o.side} order ${o.orderId}`} title="Cancel this order"
                    onClick={() =>
                      cancel
                        .mutateAsync({ account, symbol: o.symbol, orderId: o.orderId })
                        .then(() => toast({ title: "Order cancelled", description: `${o.symbol} ${o.type.replace(/_/g, " ").toLowerCase()} is off the book.` }))
                        .catch((err: any) => toast({ title: "Not cancelled", description: said(err).slice(0, 200), variant: "destructive" }))
                    }
                    data-testid={`button-terminal-cancel-order-${o.orderId}`}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </td>
              </tr>
            );
          })}
      </tbody>
    </table>
  );
}

/**
 * The candles on screen as numbers, for the chat: at most 80 rows, consecutive bars folded together when more
 * are on screen, so a zoomed-out chart still reads as its whole swing. `from`/`to` in seconds; candles in ms.
 */
function screenCandles(candles: { t: number; o: number; h: number; l: number; c: number }[], from: number | null, to: number | null, interval: string, px: (v: number) => string): string {
  const seen = from != null && to != null ? candles.filter((c) => c.t >= from * 1000 && c.t <= to * 1000) : candles.slice(-80);
  const bars = seen.length ? seen : candles.slice(-80);
  if (!bars.length) return "";
  const per = Math.ceil(bars.length / 80);
  const rows: string[] = [];
  for (let i = 0; i < bars.length; i += per) {
    const g = bars.slice(i, i + per);
    const h = Math.max(...g.map((b) => b.h));
    const l = Math.min(...g.map((b) => b.l));
    rows.push(`${new Date(g[0].t).toISOString().slice(0, 16).replace("T", " ")} ${px(g[0].o)} ${px(h)} ${px(l)} ${px(g[g.length - 1].c)}`);
  }
  return `The candles on screen (${per > 1 ? `${per} ${interval} bars to a row` : interval}; time UTC, open, high, low, close):\n${rows.join("\n")}`;
}
