import { forgetKeptQueries } from "@/lib/kept-queries";
import { GuestBanner } from "@/components/trial";
import { Walkthrough, startTour } from "@/components/walkthrough";
import { hexToHsl } from "@/lib/chart-theme";
import { EdgeScoreChip } from "@/components/edge-score";
import { useEffect, useState, createContext, useContext } from "react";
import { NyOpenChip } from "@/components/ny-open";
import { EventsChip } from "@/components/events-chip";
import { FollowedChip } from "@/components/followed-chip";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import {
  BarChart3,
  CalendarDays, CalendarRange,
  CandlestickChart,
  Check,
  EyeOff,
  LineChart,
  NotebookPen,
  Palette,
  Settings2, BookOpen, Radar, Wallet, PhoneCall } from "lucide-react";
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

/* --------------------------------- theme -------------------------------- */

/**
 * Themes are token sets in index.css, selected by a data-theme attribute; this
 * provider only decides which one is on. The choice persists — a trader who
 * picked Terminal yesterday should not be handed Chart every morning.
 */
export const THEMES = [
  { id: "chart", name: "Chart", dark: true, swatch: "hsl(224 100% 58%)" },
  { id: "ember", name: "Ember", dark: true, swatch: "hsl(6 85% 57%)" },
  { id: "terminal", name: "Terminal", dark: true, swatch: "hsl(145 75% 44%)" },
  { id: "midnight", name: "Midnight", dark: true, swatch: "hsl(213 95% 60%)" },
  { id: "v4", name: "V4", dark: true, swatch: "#ff9859" },
  { id: "paper", name: "Paper", dark: false, swatch: "hsl(220 12% 87%)" },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];
/** The colours worn before V4 was chosen, put back when another layout is. */
const BEFORE_V4_KEY = "edgeline.theme.beforeV4";
const V4_SPLIT_KEY = "edgeline.theme.v4split";

// v2: the chart palette became the default, so a stored "ember" from before
// it existed is not read as a choice.
const THEME_KEY = "edgeline.theme.v2";
// v2: green and red became the default again, so a gold/blue stored before is not read as a choice.
const PALETTE_KEY = "edgeline.palette.v2";

/** Money colours: gold up and blue down like the charts, or the classic green and red. */
export const PALETTES = [
  { id: "classic", name: "Green / red", up: "#10b981", down: "#ef4444" },
  { id: "chart", name: "Gold / blue", up: "#f5c542", down: "#2962ff" },
] as const;
export type PaletteId = (typeof PALETTES)[number]["id"];

/**
 * Bullish, bearish and two-sided. "match" follows the up and down colours, so a bullish call and a winning trade
 * read the same; the others are presets, and "custom" takes the reader's own two colours.
 */
export const BIAS_PRESETS = [
  { id: "match", name: "Match up / down", bull: null, bear: null },
  { id: "goldgrey", name: "Gold / grey", bull: "#f5c542", bear: "#9aa0ac" },
  { id: "tealpink", name: "Teal / pink", bull: "#26a69a", bear: "#ec407a" },
] as const;
export interface BiasChoice {
  id: "match" | "goldgrey" | "tealpink" | "custom";
  bull?: string;
  bear?: string;
}
const BIAS_KEY = "edgeline.bias";
function storedBias(): BiasChoice {
  try {
    const v = JSON.parse(localStorage.getItem(BIAS_KEY) ?? "null");
    if (v && ["match", "goldgrey", "tealpink", "custom"].includes(v.id)) return v as BiasChoice;
  } catch {
    /* default */
  }
  return { id: "match" };
}
const biasHex = (c: BiasChoice): { bull: string; bear: string } | null => {
  if (c.id === "custom") return c.bull && c.bear ? { bull: c.bull, bear: c.bear } : null;
  const p = BIAS_PRESETS.find((x) => x.id === c.id);
  return p && p.bull && p.bear ? { bull: p.bull, bear: p.bear } : null;
};

function storedPalette(): PaletteId {
  try {
    return localStorage.getItem(PALETTE_KEY) === "chart" ? "chart" : "classic";
  } catch {
    return "classic";
  }
}

/*
 * Guarded: this provider sits outside everything, so a browser that blocks
 * storage (a private window, strict site settings) threw here and took the
 * whole app down for the sake of a colour preference.
 */
function storedTheme(): ThemeId {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(THEME_KEY);
  } catch {
    raw = null;
  }
  return THEMES.some((t) => t.id === raw) ? (raw as ThemeId) : "chart";
}

const ThemeCtx = createContext<{
  theme: ThemeId;
  setTheme: (t: ThemeId) => void;
  palette: PaletteId;
  setPalette: (p: PaletteId) => void;
  bias: BiasChoice;
  setBias: (b: BiasChoice) => void;
}>({
  theme: "chart",
  setTheme: () => {},
  palette: "classic",
  setPalette: () => {},
  bias: { id: "match" },
  setBias: () => {},
});

export const useTheme = () => useContext(ThemeCtx);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = useState<ThemeId>(storedTheme);
  const [palette, setPalette] = useState<PaletteId>(storedPalette);
  const [bias, setBias] = useState<BiasChoice>(storedBias);

  useEffect(() => {
    const root = document.documentElement;
    const def = THEMES.find((t) => t.id === theme)!;
    // One beat of cross-fade around the swap, then remove it — a permanent
    // global transition would make every hover feel gluey.
    root.classList.add("theme-anim");
    root.classList.toggle("dark", def.dark);
    root.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* not remembered; still applied */
    }
    const t = setTimeout(() => root.classList.remove("theme-anim"), 300);
    return () => clearTimeout(t);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.palette = palette;
    try {
      localStorage.setItem(PALETTE_KEY, palette);
    } catch {
      /* not remembered; still applied */
    }
  }, [palette]);

  // Bullish and bearish: set on the page as the two tokens everything reads; none set follows up and down.
  useEffect(() => {
    const root = document.documentElement;
    const hex = biasHex(bias);
    const bull = hex && hexToHsl(hex.bull);
    const bear = hex && hexToHsl(hex.bear);
    if (bull && bear) {
      root.style.setProperty("--bull", bull);
      root.style.setProperty("--bear", bear);
    } else {
      root.style.removeProperty("--bull");
      root.style.removeProperty("--bear");
    }
    try {
      localStorage.setItem(BIAS_KEY, JSON.stringify(bias));
    } catch {
      /* not remembered; still applied */
    }
  }, [bias]);

  return (
    <ThemeCtx.Provider value={{ theme, setTheme, palette, setPalette, bias, setBias }}>{children}</ThemeCtx.Provider>
  );
}

/* --------------------------------- logo --------------------------------- */

export function Logo({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-label="Edgeline logo"
      role="img"
      className={className}
    >
      <rect
        x="1"
        y="1"
        width="30"
        height="30"
        rx="8"
        stroke="currentColor"
        strokeOpacity="0.25"
        strokeWidth="1.5"
      />
      <path
        d="M6 23 L13 14 L18 19 L26 8"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="26" cy="8" r="2.6" fill="currentColor" />
    </svg>
  );
}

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

function ThemePicker() {
  const { theme, setTheme, palette, setPalette, bias, setBias } = useTheme();
  const custom = bias.id === "custom" ? bias : { id: "custom" as const, bull: "#22c55e", bear: "#ef4444" };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Choose theme"
          data-testid="button-theme"
        >
          <Palette className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[9rem]">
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

/**
 * Which design the journal wears, in the one place that is on every page.
 *
 * Two words, no menu: a preference you are meant to flip back and forth while
 * you decide which one you actually read is a preference that has to cost one
 * click, not three. It sits beside the theme because it is the same kind of
 * choice — how the record looks, never what it says.
 */
function LayoutSwitch({ always = false }: { always?: boolean }) {
  const { version, setVersion } = useLayout();
  const { theme, setTheme } = useTheme();
  // V4 is a look as much as an arrangement: choosing it puts its colours on too, and leaving it gives the
  // layout before it the colours it had (the V4 colours belong to V4 alone).
  const pick = (id: LayoutVersion) => {
    setVersion(id);
    try {
      if (id === "v4") {
        if (theme !== "v4") localStorage.setItem(BEFORE_V4_KEY, theme);
        setTheme("v4");
      } else if (theme === "v4") {
        const was = localStorage.getItem(BEFORE_V4_KEY);
        setTheme(THEMES.some((t) => t.id === was && t.id !== "v4") ? (was as ThemeId) : "chart");
      }
    } catch {
      setTheme(id === "v4" ? "v4" : "chart");
    }
  };
  // Once: the V4 colours used to stay on after going back to another layout. That layout gets its own back.
  useEffect(() => {
    try {
      if (localStorage.getItem(V4_SPLIT_KEY)) return;
      localStorage.setItem(V4_SPLIT_KEY, "1");
      if (theme === "v4" && version !== "v4") {
        const was = localStorage.getItem(BEFORE_V4_KEY);
        setTheme(THEMES.some((t) => t.id === was && t.id !== "v4") ? (was as ThemeId) : "chart");
      }
    } catch {
      /* storage blocked: nothing to put right */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const options: { id: LayoutVersion; title: string }[] = [
    { id: "v2", title: "Tabs across the top, the journal for home" },
    { id: "v3", title: "A sidebar, and a Today page for home" },
    { id: "v4", title: "The sidebar stays, in the V4 colours" },
  ];
  return (
    <div
      className={`${always ? "flex" : "hidden sm:flex"} items-center rounded-md border border-border/70 p-0.5`}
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
          className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide transition-colors ${
            version === o.id
              ? "bg-secondary text-foreground"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {o.id}
        </button>
      ))}
    </div>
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
        <div className="border-b border-sky-500/30 bg-sky-500/10 px-4 py-1.5 text-center text-[12px] text-sky-300" data-testid="demo-banner">
          You are looking at a demo journal: sample trades on real prices. Nothing you change is saved.{" "}
          <button type="button" className="font-semibold underline underline-offset-2 hover:text-sky-200" onClick={startTour} data-testid="demo-tour">
            Tour
          </button>{" "}
          <button
            type="button"
            className="font-semibold underline underline-offset-2 hover:text-sky-200"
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
        docked={version === "v4"}
        session={session.data}
        strip={
          <>
            <NyOpenChip />
            <EventsChip />
            <StripFigures />
            <span className="ml-auto flex items-center gap-1.5">
              <FollowedChip />
              <ChapterChip />
              <PublicChip />
            </span>
          </>
        }
        foot={
          <>
            <div className="flex items-center gap-1.5">
              <EdgeScoreChip />
              <XpChip />
            </div>
            <div className="flex items-center gap-1.5">
              <LayoutSwitch always />
              <ThemePicker />
              <AccountMenu />
            </div>
          </>
        }
      >
        {session.data?.demo && <DemoBanner />}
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
                  className={`flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs xl:px-2.5 font-medium transition-colors whitespace-nowrap ${
                    active
                      ? "bg-secondary text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {/* The open tab keeps its name from md; the others are icons with a tooltip, named only when few enough to fit. */}
                  <span className={active ? "hidden md:inline" : roomy ? "hidden xl:inline" : "hidden"}>{label}</span>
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
            <LayoutSwitch />
            <ThemePicker />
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
