import { useMediaQuery } from "@/hooks/use-media-query";
import { MessagesSquare } from "lucide-react";
import { CHAT_ASK } from "@/lib/chat-ask";
import { forgetKeptQueries } from "@/lib/kept-queries";
import { GuestBanner } from "@/components/trial";
import { Walkthrough, startTour } from "@/components/walkthrough";
import { BIAS_PRESETS, PALETTES, THEMES, useTheme, type BiasChoice, type PaletteId, type ThemeId } from "@/lib/theme";
import { Logo } from "@/components/logo";
import { EdgeScoreChip } from "@/components/edge-score";
import { useEffect, useState } from "react";
import { NyOpenChip } from "@/components/ny-open";
import { EventsChip } from "@/components/events-chip";
import { FollowedChip } from "@/components/followed-chip";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import {
  BarChart3,
  CalendarDays,
  CalendarRange,
  CandlestickChart,
  Check,
  EyeOff,
  NotebookPen,
  Palette,
  Settings2,
  BookOpen,
  Radar,
  Wallet,
  PhoneCall,
} from "lucide-react";
import { ChatDock } from "@/components/chat-dock";
import { useQuery } from "@tanstack/react-query";
import type { SessionResponse } from "@/components/login-gate";
import { XpChip, XpToaster } from "@/components/xp";
import { useLayout, type LayoutVersion } from "@/lib/layout";
import { usePublicMode } from "@/lib/public-mode";
import { ReviewTabBadge } from "@/components/review-debt";
import { CURRENT, spanLabel, spanRange, useChapters } from "@/lib/chapters";
import { AccountMenu } from "@/components/account-menu";
import { ErrorBoundary } from "@/components/error-boundary";
import { ShellV3, StripFigures } from "@/components/v3/shell-v3";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** The colours worn before V4 was chosen, put back when another layout is. */
const BEFORE_V4_KEY = "edgeline.theme.beforeV4";
const V5_GRAPHITE_KEY = "edgeline.theme.v5graphite";
const IN_GRAPHITE = new Set<LayoutVersion>(["v4", "v5"]);

/* --------------------------------- shell -------------------------------- */

const NAV = [
  { href: "/", label: "Journal", icon: NotebookPen },
  { href: "/calendar", label: "Calendar", icon: CalendarDays },
  { href: "/review", label: "Review", icon: CalendarRange },
  { href: "/stats", label: "Stats", icon: BarChart3 },
  { href: "/settings", label: "Settings", icon: Settings2 },
];

/** The paper account: a tab for a demo visitor, an address for anyone signed in. */
const PAPER_NAV = { href: "/paper", label: "Paper", icon: CandlestickChart };

/** The owner's own tabs, before Settings. The terminal is reached by its address for now, not from the menu. */
const ADMIN_NAV = [
  { href: "/screener", label: "Screener", icon: Radar },
  { href: "/portfolio", label: "Portfolio", icon: Wallet },
  { href: "/calls", label: "Call sheet", icon: PhoneCall },
];

function MobileChat() {
  const { isPublic } = usePublicMode();
  if (isPublic) return null;
  return <button type="button" aria-label="Open chat" className="grid h-10 w-10 place-items-center rounded-md hover:bg-secondary sm:hidden"
    onClick={() => window.dispatchEvent(new CustomEvent(CHAT_ASK))}><MessagesSquare size={17} /></button>;
}

function ThemePicker({ layouts }: { layouts?: React.ReactNode }) {
  const { theme, setTheme, palette, setPalette, bias, setBias } = useTheme();
  const custom = bias.id === "custom" ? bias : { id: "custom" as const, bull: "#22c55e", bear: "#ef4444" };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={layouts ? "Appearance" : "Choose theme"} title="Appearance"
          data-testid="button-theme"
        >
          <Palette className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[9rem]">
        {layouts}
        {THEMES.map((t) => (
          <DropdownMenuItem
            key={t.id}
            onClick={() => setTheme(t.id)}
            data-testid={`theme-${t.id}`}
            className="gap-2 text-xs"
          >
            <span
              className="h-3 w-3 rounded-full border border-border"
              style={{ background: t.swatch }}
            />
            {t.name}
            {theme === t.id && <Check className="ml-auto h-3 w-3" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">Up / down colours</DropdownMenuLabel>
        {PALETTES.map((p) => (
          <DropdownMenuItem
            key={p.id}
            onClick={() => setPalette(p.id)}
            data-testid={`palette-${p.id}`}
            className="gap-2 text-xs"
          >
            <span className="flex h-3 w-3 overflow-hidden rounded-full border border-border">
              <span className="h-full w-1/2" style={{ background: p.up }} />
              <span className="h-full w-1/2" style={{ background: p.down }} />
            </span>
            {p.name}
            {palette === p.id && <Check className="ml-auto h-3 w-3" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">Bullish / bearish</DropdownMenuLabel>
        {BIAS_PRESETS.map((b) => (
          <DropdownMenuItem key={b.id} onClick={() => setBias({ id: b.id })} data-testid={`bias-${b.id}`} className="gap-2 text-xs">
            <span className="flex h-3 w-3 overflow-hidden rounded-full border border-border">
              <span className="h-full w-1/2" style={{ background: b.bull ?? PALETTES.find((x) => x.id === palette)!.up }} />
              <span className="h-full w-1/2" style={{ background: b.bear ?? PALETTES.find((x) => x.id === palette)!.down }} />
            </span>
            {b.name}
            {bias.id === b.id && <Check className="ml-auto h-3 w-3" />}
          </DropdownMenuItem>
        ))}
        {/* Own colours: two pickers in the menu itself, kept open while choosing. */}
        <DropdownMenuItem onSelect={(e) => e.preventDefault()} className="gap-2 text-xs" data-testid="bias-custom">
          <input type="color" aria-label="Bullish colour" value={custom.bull} onChange={(e) => setBias({ id: "custom", bull: e.target.value, bear: custom.bear })} className="h-4 w-4 cursor-pointer rounded border-0 bg-transparent p-0" data-testid="input-bias-bull" />
          <input type="color" aria-label="Bearish colour" value={custom.bear} onChange={(e) => setBias({ id: "custom", bull: custom.bull, bear: e.target.value })} className="h-4 w-4 cursor-pointer rounded border-0 bg-transparent p-0" data-testid="input-bias-bear" />
          Own colours
          {bias.id === "custom" && <Check className="ml-auto h-3 w-3" />}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LayoutSwitch() {
  const compact = useMediaQuery("(max-width: 639px)");
  const { version, setVersion } = useLayout();
  const { theme, setTheme } = useTheme();
  // V4 and V5 wear Graphite. The colours worn before come back with the older layouts.
  const graphite = (from: LayoutVersion) => {
    try {
      if (theme !== "v4" || !IN_GRAPHITE.has(from)) localStorage.setItem(BEFORE_V4_KEY, theme);
    } catch {
      /* not remembered; still applied */
    }
    setTheme("v4");
  };
  const pick = (id: LayoutVersion) => {
    setVersion(id);
    if (id === version) return;
    if (IN_GRAPHITE.has(id)) return graphite(version);
    if (theme !== "v4" || !IN_GRAPHITE.has(version)) return;
    let was: string | null = null;
    try {
      was = localStorage.getItem(BEFORE_V4_KEY);
    } catch {
      /* storage blocked */
    }
    setTheme(THEMES.find((t) => t.id === was)?.id ?? "chart");
  };
  // Once: a browser already on V5 when it got its colours puts them on too.
  useEffect(() => {
    try {
      if (localStorage.getItem(V5_GRAPHITE_KEY)) return;
      localStorage.setItem(V5_GRAPHITE_KEY, "1");
    } catch {
      return;
    }
    if (version === "v5" && theme !== "v4") graphite(version);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const options: { id: LayoutVersion; title: string }[] = [
    { id: "v2", title: "Tabs across the top, the journal for home" },
    { id: "v3", title: "A sidebar, and a Today page for home" },
    { id: "v4", title: "The sidebar stays, in Graphite" },
    { id: "v5", title: "Graphite · trading workspace and inline trade charts" },
  ];
  if (compact || version === "v5") return <ThemePicker layouts={<>
    <DropdownMenuLabel>Layout</DropdownMenuLabel>
    {options.map(o => <DropdownMenuItem key={o.id} onSelect={() => pick(o.id)} title={o.title} data-testid={`button-layout-${o.id}`}>
      {o.id.toUpperCase()} {o.id === version && <Check className="ml-auto h-4 w-4" />}
    </DropdownMenuItem>)}
    <DropdownMenuSeparator />
    <DropdownMenuLabel>Theme</DropdownMenuLabel>
  </>} />;
  return (
    <>
    <div
      className="flex items-center rounded-lg border border-border bg-background p-0.5"
      role="group"
      aria-label="Layout"
      data-testid="layout-switch"
    >
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          onClick={() => pick(o.id)}
          aria-pressed={version === o.id}
          title={o.title}
          data-testid={`button-layout-${o.id}`}
          className={`rounded-md px-1 py-1 sm:px-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide transition-colors ${
            version === o.id
              ? "bg-secondary text-foreground ring-1 ring-inset ring-foreground/10"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {o.id}
        </button>
      ))}
    </div>
    <ThemePicker />
    </>
  );
}

/**
 * A reminder that the figures are being withheld.
 *
 * Only ever on screen when the mode is, and it earns its place twice over:
 * it stops you reading your own masked P&L as a real one, and it stops the
 * mode being left on for a week because you forgot you turned it on. One
 * click puts it back — the same click that turned it on, from wherever you
 * happen to be.
 */
function PublicChip() {
  const { isPublic, setPublic } = usePublicMode();
  if (!isPublic) return null;
  return (
    <button
      type="button"
      onClick={() => setPublic(false)}
      title="Public mode is on — amounts are withheld. Click to show them again."
      data-testid="chip-public-mode"
      className="flex shrink-0 items-center gap-1 rounded-md border border-amber-500/50 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-500 transition-colors hover:bg-amber-500/20"
    >
      <EyeOff className="h-3 w-3" />
      <span className="hidden sm:inline">Public</span>
    </button>
  );
}

/**
 * A reminder that the past is on screen.
 *
 * The chapter switch lives on the stats page and the calendar, but what it chooses follows
 * you to every page until you leave, and a journal quietly showing last
 * quarter's record as if it were this one is the exact confusion a fresh
 * start exists to end. Shown the whole time an older chapter, or all of
 * them, is on screen; one click is back to now.
 */
function ChapterChip() {
  const { spans, shown, view, setView } = useChapters();
  if (spans.length === 0 || view.kind === "current") return null;
  const label = shown ? spanLabel(shown) : "All chapters";
  return (
    <button
      type="button"
      onClick={() => setView(CURRENT)}
      title={`Showing ${label}${shown ? ` (${spanRange(shown)})` : ""}. Click to return to the current chapter.`}
      data-testid="chip-chapter"
      className="flex shrink-0 items-center gap-1 rounded-md border border-sky-500/50 bg-sky-500/10 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-sky-400 transition-colors hover:bg-sky-500/20"
    >
      <BookOpen className="h-3 w-3" />
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}

function DemoBanner() {
  return (
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-b border-border bg-muted/60 px-4 py-2 text-center text-xs text-muted-foreground" data-testid="demo-banner">
          <span><strong className="text-foreground">Demo journal</strong> · Sample trades on real prices. Changes aren’t saved.</span>
          <button type="button" className="font-semibold text-foreground underline underline-offset-4 hover:text-primary" onClick={startTour} data-testid="demo-tour">
            Tour
          </button>{" "}
          <button
            type="button"
            className="font-semibold text-foreground underline underline-offset-4 hover:text-primary"
            onClick={() => (forgetKeptQueries(), void fetch("/api/logout", { method: "POST", credentials: "include" }).then(() => window.location.assign("/")))}
            data-testid="demo-leave"
          >
            Sign in for your own
          </button>
          <Walkthrough />
        </div>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();
  // The owner's tabs are drawn only for the owner; the server refuses everyone else regardless.
  const session = useQuery<SessionResponse>({ queryKey: ["/api/session"] });
  // A demo visitor gets the screener too, to look at, and a paper account to trade.
  const nav = session.data?.admin ? [...NAV.slice(0, 4), ...ADMIN_NAV, ...NAV.slice(4)] : session.data?.demo ? [...NAV.slice(0, 4), ADMIN_NAV[0], PAPER_NAV, ...NAV.slice(4)] : NAV;
  // Seven names and the clocks do not fit in the header's width; five do on a wide screen.
  const roomy = nav.length <= NAV.length;

  const { version } = useLayout();
  if (version !== "v2")
    return (
      <ShellV3
        key={version === "v5" && session.data?.admin ? "owner-v5" : "standard"}
        docked={version === "v4" || version === "v5"}
        focus={version === "v5"}
        session={session.data}
        notices={version === "v5" && <>
          {!["/stats", "/analysis", "/dashboard"].includes(location) && <ChapterChip />}
          <PublicChip />
        </>}
        strip={
          <>
            <NyOpenChip />
            <EventsChip />
            {version === "v5" ? <FollowedChip /> : <>
              <StripFigures />
              <span className="ml-auto flex items-center gap-1.5">
                <FollowedChip />
                <ChapterChip /><PublicChip />
              </span>
            </>}
          </>
        }
        foot={
          <>
            {version !== "v5" && (
              <div className="flex items-center gap-1.5">
                <EdgeScoreChip />
                <XpChip />
              </div>
            )}
            <div className="flex items-center gap-1.5">
              {(session.data?.chat ?? session.data?.admin) && <MobileChat />}
              <LayoutSwitch />
              <AccountMenu />
            </div>
          </>
        }
      >
        {session.data?.demo && <div className="mb-5 overflow-hidden rounded-lg border-x border-t border-border"><DemoBanner /></div>}
        {session.data?.guest && <GuestBanner wallet={session.data.guest.wallet} until={session.data.guest.until} />}
        <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>
        {(session.data?.chat ?? session.data?.admin) && <ChatDock />}
        <XpToaster />
      </ShellV3>
    );

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="pt-safe px-safe sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur supports-[backdrop-filter]:bg-background/70">
        {/* On a phone or a tablet the tabs take a row of their own under the logo and the clocks: beside them there is not the room. */}
        {/* The header is as wide as the page under it, and the clocks only spell themselves out on a screen wide enough to widen it:
            written long at the page's own width, they pushed the last tabs out of sight. */}
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 sm:gap-x-3 sm:px-6 lg:min-h-14 lg:py-1.5 2xl:max-w-[1500px]">
          {/* wouter 3 renders its own <a>; wrapping another one nested two
              anchors and React warned on every page. Attributes go on the
              Link and it passes them through. */}
          <Link href="/" className="flex items-center gap-2 shrink-0" data-testid="link-home">
            <Logo className="h-6 w-6 text-primary" />
            <span className="hidden text-sm font-bold tracking-tight lg:inline">Edgeline</span>
          </Link>

          <nav className="order-last flex w-full min-w-0 items-center justify-between gap-0.5 overflow-x-auto sm:justify-start sm:gap-1 lg:order-none lg:ml-1 lg:w-auto lg:shrink-0 lg:overflow-visible">
            {nav.map(({ href, label, icon: Icon }) => {
              // /daily still resolves to the same page, so it must still
              // light the tab that replaced it.
              const active =
                location === href ||
                (href === "/" && (location === "/journal" || location.startsWith("/journal/"))) ||
                (href === "/stats" && (location === "/dashboard" || location === "/analysis")) ||
                (href === "/calendar" && location === "/daily") ||
                // A day's or a week's review is still the Review tab.
                (href === "/review" && location.startsWith("/review/")) ||
                (href === "/portfolio" && location.startsWith("/portfolio/")) ||
                (href === "/calls" && location.startsWith("/calls/"));
              return (
                <Link
                  key={href}
                  href={href}
                  data-testid={`link-${label.toLowerCase()}`}
                  title={label}
                  aria-label={label}
                  aria-current={active ? "page" : undefined}
                  className={`flex min-h-9 shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs xl:px-2.5 font-medium transition-colors whitespace-nowrap ${
                    active
                      ? "bg-secondary text-foreground ring-1 ring-inset ring-foreground/10"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {/* The open tab keeps its name from md; the others are icons with a tooltip, named only when few enough to fit. */}
                  <span className={active ? "hidden md:inline" : roomy ? "hidden sm:inline lg:hidden xl:inline" : "hidden md:inline lg:hidden"}>{label}</span>
                  {href === "/review" && <ReviewTabBadge />}
                </Link>
              );
            })}
          </nav>

          {/* Never cut off: when the tabs and the clocks do not fit on one line, the clocks take a second one. */}
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5 sm:gap-2">
            <EventsChip />
            <FollowedChip />
            <NyOpenChip />
            <ChapterChip />
            <PublicChip />
            <EdgeScoreChip />
            <XpChip />
            {(session.data?.chat ?? session.data?.admin) && <MobileChat />}
            <LayoutSwitch />
            <AccountMenu />
          </div>
        </div>
      </header>

      {session.data?.demo && <DemoBanner />}
      {session.data?.guest && <GuestBanner wallet={session.data.guest.wallet} until={session.data.guest.until} />}
      <main className="mx-auto max-w-6xl px-4 py-6 max-sm:pb-24 sm:px-6 sm:py-8">
        {/* A page that throws stops here: the header and the tabs stay, and another page is a fresh start. */}
        <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>
      </main>
      {/* The owner's chat: a window in the corner of every page. */}
      {(session.data?.chat ?? session.data?.admin) && <ChatDock />}
      <XpToaster />
    </div>
  );
}
