import AddonUpdate from "@/components/addon-update";
import OwnitRunner from "@/components/ownit-runner";
import { useChartPreload, useLiveTradeCharts } from "@/lib/chart-preload";
import { useLiveUpdates } from "@/lib/live";
import { Suspense, lazy, useEffect, useRef } from "react";
import { Switch, Route, Router, useLocation } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { SigilPaste } from "@/components/sigil-paste";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Shell } from "@/components/shell";
import { ThemeProvider } from "@/lib/theme";
import { GuardrailProvider } from "@/components/daily-guard";
import { StyleFilterProvider } from "@/lib/style-filter";
import { DenomProvider } from "@/lib/denom";
import { LayoutProvider, useLayout } from "@/lib/layout";
import { PublicModeProvider } from "@/lib/public-mode";
import { ChapterProvider } from "@/lib/chapters";
import { useQuery } from "@tanstack/react-query";
import { LoginGate, type SessionResponse } from "@/components/login-gate";
import NotFound from "@/pages/not-found";
import { adminOnly, adminOrDemo } from "@/components/admin-only";
import Journal from "@/pages/journal";
import { PartFallback, TradeView, preloadTradeView } from "@/lib/lazy-parts";

/**
 * The journal loads with the app; everything else arrives when it is opened.
 *
 * You land on the journal, and Stats drags in a charting library, Daily a
 * calendar and Settings a pile of forms, none of which most sessions ever
 * touch. Bundling them into the first paint costs every visit to pay for
 * the pages that a few of them visit.
 *
 * A trade is the one thing nearly every session does open, so it is not
 * left for the click: it is fetched in the background once the journal is
 * up (see lib/lazy-parts.tsx), which keeps it out of the first download
 * without making the first trade wait.
 */
const Daily = lazy(() => import("@/pages/daily"));
const DailyReview = lazy(() => import("@/pages/daily-review"));
const Settings = lazy(() => import("@/pages/settings"));
const Stats = lazy(() => import("@/pages/stats"));
const Review = lazy(() => import("@/pages/review"));
// Off the first load: it reads the whole Call Sheet, and waits a few seconds before it does.
const CallAlerts = lazy(() => import("@/components/call-alerts").then((m) => ({ default: m.CallAlerts })));
const TerminalPage = lazy(() => import("@/pages/terminal"));
const ScreenerPage = lazy(() => import("@/pages/screener"));
const PortfolioPageLazy = lazy(() => import("@/pages/portfolio"));
// Pretend money on live prices, kept in the browser: anyone signed in, a demo visitor most of all.
const Paper = lazy(() => import("@/pages/paper"));
// The owner's own tools: anyone else gets the not-found page, and the server refuses them anyway.
const Terminal = adminOnly(TerminalPage, NotFound);
// The screener is the owner's, and shown, view-only, to a demo visitor.
const Screener = adminOrDemo(ScreenerPage, NotFound);
const Portfolio = adminOnly(PortfolioPageLazy, NotFound);
const Vaults = adminOnly(lazy(() => import("@/pages/vaults")), NotFound);
const CallSheet = adminOnly(lazy(() => import("@/pages/call-sheet")), NotFound);

const TradingHome = lazy(() => import("@/pages/trading-home"));
const Today = lazy(() => import("@/pages/today"));
function Home() {
  const { version } = useLayout();
  const session = useQuery<SessionResponse>({ queryKey: ["/api/session"] });
  if (version === "v5" && session.data?.admin) return <TradingHome terminal={!!session.data.terminal} />;
  return version !== "v2" ? <Today /> : <Journal />;
}

/** A page arriving over the network is a beat, not a blank screen. */
function PageFallback() {
  return (
    <div className="flex min-h-[40vh] items-center justify-center">
      <div className="h-5 w-5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-muted-foreground" />
    </div>
  );
}

/**
 * A trade has its own address but is not its own screen.
 *
 * /trade/:id opens OVER whatever you were looking at: the page underneath
 * stays mounted, keeps its scroll position and its filters, and dismissing
 * the overlay puts you back exactly where you were rather than re-running the
 * page you came from. That is why the Switch is driven by a remembered
 * non-trade location instead of the live one — the router's idea of "the
 * page" deliberately lags behind the URL while a trade is open.
 *
 * The URL is still real: deep links, the back button and a refresh all work.
 * Arriving cold on /trade/:id simply shows the journal underneath.
 */
function AppRouter() {
  useChartPreload();
  // The open and waiting trades' charts, read before one is opened.
  useLiveTradeCharts();
  // Told when the record changes, so a position the tracker found or a stop it saw move appears without a refresh.
  useLiveUpdates();
  const [location] = useLocation();
  const onTrade = location.startsWith("/trade/");
  const lastPage = useRef("/");
  if (!onTrade) lastPage.current = location;
  // The trade page, a few seconds after the journal: ready before the first click, and not in its way.
  useEffect(() => {
    const t = setTimeout(preloadTradeView, 2500);
    return () => clearTimeout(t);
  }, []);

  return (
    <>
      <Suspense fallback={<PageFallback />}>
      <Switch location={onTrade ? lastPage.current : location}>
        {/* Home is the journal under V2 and the Today page under V3; the journal keeps an address of its own either way. */}
        <Route path="/" component={Home} />
        <Route path="/today" component={Today} />
        <Route path="/journal" component={Journal} />
        <Route path="/journal/log" component={Journal} />
        <Route path="/journal/review" component={Journal} />
        <Route path="/calendar" component={Daily} />
        {/* The old address, kept working: it is in bookmarks and in every
            "open that day" handoff written before the rename. */}
        <Route path="/daily" component={Daily} />
        {/* One tab, two halves. The old two addresses still resolve — links
            and bookmarks outlive a navigation change — each landing on the
            half it used to be. */}
        <Route path="/stats" component={Stats} />
        <Route path="/dashboard" component={Stats} />
        <Route path="/analysis" component={Stats} />
        {/* Only exists for the emails the server lists; everyone else gets
            the page's own "not enabled" line, and no API behind it. */}
        <Route path="/terminal" component={Terminal} />
        <Route path="/continuations" component={Terminal} />
        {/* Opened on a market from the Call Sheet: /terminal/BTC. */}
        <Route path="/terminal/:symbol" component={Terminal} />
        <Route path="/terminal/:symbol/:account/:side" component={Terminal} />
        <Route path="/screener" component={Screener} />
        <Route path="/paper" component={Paper} />
        <Route path="/portfolio" component={Portfolio} />
        <Route path="/portfolio/following" component={Portfolio} />
        <Route path="/portfolio/vaults" component={Vaults} />
        <Route path="/portfolio/vaults/:address" component={Vaults} />
        <Route path="/calls/:tab?/:arg?" component={CallSheet} />
        {/* The Sunday pass. Both addresses: the bare one opens the week you
            are in, the dated one a week you were sent to. */}
        <Route path="/review" component={Review} />
        {/* Before the dated week, and it has to be: a week key and a day key
            are the same shape, so "/review/2026-09-22" would swallow the day
            if the wildcard were reached first. */}
        <Route path="/review/day/:day" component={DailyReview} />
        <Route path="/review/:week" component={Review} />
        <Route path="/settings" component={Settings} />
        <Route component={NotFound} />
      </Switch>
      </Suspense>
      {onTrade && (
        <Suspense fallback={<PartFallback over />}>
          <TradeView under={lastPage.current} />
        </Suspense>
      )}
    </>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <Toaster />
          <LoginGate>
            <StyleFilterProvider>
              {/* Inside the gate, because the unit is remembered per account
                  the same way the filters are. */}
              <DenomProvider>
              {/* Which layout the journal wears — remembered per account, so
                  it rides inside the gate with the filters. */}
              <LayoutProvider>
              {/* Outside everything that draws a figure, and inside the gate:
                  the setting is per account, and nothing underneath may paint
                  an amount before this has said whether it may. */}
              <PublicModeProvider>
              <ChapterProvider>
              <GuardrailProvider>
                <Router hook={useHashLocation}>
                  <Shell>
                    <AppRouter />
                    <SigilPaste />
                    <Suspense fallback={null}>
                      <CallAlerts />
                    </Suspense>
                    <AddonUpdate />
                    <OwnitRunner />
                  </Shell>
                </Router>
              </GuardrailProvider>
              </ChapterProvider>
              </PublicModeProvider>
              </LayoutProvider>
              </DenomProvider>
            </StyleFilterProvider>
          </LoginGate>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export default App;
