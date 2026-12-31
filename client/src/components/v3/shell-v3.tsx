import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, GripVertical, Menu, Pencil, Pin, PinOff, Search, X } from "lucide-react";
import { Logo, Wordmark } from "@/components/logo";
import type { SessionResponse } from "@/components/login-gate";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useMarks, useTrades } from "@/lib/data";
import { fmtMoney, fmtR } from "@shared/metrics";
import { todayBoard } from "@shared/today";
import { scopedKey } from "@/lib/scoped-storage";
import { focusPins, focusPlaces, activePin, activeHref, mainPlaces, moveItem, orderedGroups, pinPlace, placesFor, readNavPrefs, writeNavPrefs, type NavPrefs, type Place, type PlaceGroup } from "@/components/v3/nav";

/**
 * The V3 layout: the three places the day is spent in across the top, one
 * status line under them, and the page below at full width. Every other
 * place is in a sidebar that comes out when the pointer reaches the left
 * edge. The score, theme, layout and account ride at the end of the top row.
 *
 * The keyboard goes everywhere the sidebar does: G then a letter, Ctrl+K to
 * jump by name, N for a new trade, [ for the sidebar, ? for the list.
 */
const key = (k: string) => (k === "," ? "," : k.toUpperCase());
const JumpPalette = lazy(() => import("@/components/v3/jump-palette"));

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded border border-border/80 px-1 font-mono text-[11px] leading-4 text-muted-foreground">{children}</kbd>;
}

/** A place in the sidebar: a full row when the sidebar is wide, an icon over a short name when it is a rail. */
function PlaceLink({ p, active, wide, hidden }: { p: Place; active: boolean; wide: boolean; hidden?: boolean }) {
  const on = active ? "bg-secondary font-semibold text-foreground ring-1 ring-inset ring-foreground/10" : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground";
  const cls = wide ? `flex h-8 items-center gap-2.5 max-md:h-10 rounded-md px-2.5 text-[13px] transition-colors ${on}` : `flex h-9 items-center gap-2 rounded-md px-2.5 text-[13px] transition-colors md:h-12 md:w-[52px] md:flex-col md:justify-center md:gap-0.5 md:px-0 ${on}`;
  const inner = (
    <>
      <p.icon className="h-4 w-4 shrink-0" />
      <span className={wide ? "min-w-0 flex-1 truncate" : "min-w-0 truncate md:max-w-[50px] md:text-[11px] md:font-normal md:leading-none"}>{wide ? p.label : (p.short ?? p.label)}</span>
      {p.external && <ArrowUpRight className={`h-3 w-3 opacity-60 ${wide ? "" : "md:hidden"}`} />}
    </>
  );
  const id = `v3-link-${p.label.toLowerCase().replace(/\s+/g, "-")}`;
  const title = `${p.label} · G ${key(p.key)}${p.external ? " (opens in a new tab)" : ""}`;
  return p.external ? (
    <a href={p.href} target="_blank" rel="noreferrer" className={cls} data-testid={id} title={title} tabIndex={hidden ? -1 : undefined}>
      {inner}
    </a>
  ) : (
    <Link href={p.href} className={cls} aria-current={active ? "page" : undefined} data-testid={id} title={title} tabIndex={hidden ? -1 : undefined}>
      {inner}
    </Link>
  );
}

/** Keep custom pins in order. A whole page of tabs fits between the edges.
 * The arrow is a tap alternative to swiping the strip. */
function PhonePins({ pins, current }: { pins: Place[]; current: string | null }) {
  const rail = useRef<HTMLElement>(null);
  const [back, setBack] = useState(false);
  useEffect(() => {
    const nav = rail.current;
    if (!nav) return;
    const edge = () => setBack(nav.scrollLeft + nav.clientWidth >= nav.scrollWidth - 1);
    const reveal = () => {
      const pin = nav.querySelector<HTMLElement>('[aria-current="page"]');
      if (pin && (pin.offsetLeft < nav.scrollLeft || pin.offsetLeft + pin.offsetWidth > nav.scrollLeft + nav.clientWidth)) {
        nav.scrollLeft = pin.offsetLeft - (nav.clientWidth - pin.offsetWidth) / 2;
      }
      edge();
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    nav.addEventListener("scroll", edge, { passive: true });
    reveal();
    return () => { observer.disconnect(); nav.removeEventListener("scroll", edge); };
  }, [pins, current]);
  return (
    <div className="phone-pins flex border-t border-border lg:hidden">
      <nav aria-label="Trading" data-phone-pins ref={rail} className="page-links relative flex min-w-0 flex-1 snap-x snap-mandatory overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {pins.map(p => (
          <Link key={p.href} href={p.href} aria-label={p.label} aria-current={current === p.href ? "page" : undefined}
            className="flex shrink-0 grow snap-start items-center justify-center whitespace-nowrap font-medium text-muted-foreground hover:text-foreground">
            {p.href === "/terminal" ? p.label : p.short ?? p.label}
          </Link>
        ))}
      </nav>
      <button type="button" className="grid w-9 shrink-0 place-items-center border-l border-border text-muted-foreground hover:text-foreground"
        aria-label={back ? "First pinned pages" : "More pinned pages"}
        onClick={() => {
          const nav = rail.current;
          if (nav) nav.scrollTo({ left: back ? 0 : nav.scrollLeft + nav.clientWidth });
        }}>
        {back ? <ChevronLeft size={16}/> : <ChevronRight size={16}/>}
      </button>
    </div>
  );
}

/** Where the keyboard is being typed into something: no shortcut may fire. */
function typing(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable || Boolean(el.closest?.('[role="dialog"],[role="menu"],[role="listbox"],[cmdk-root]'));
}

function useShortcuts(groups: PlaceGroup[], open: { jump: () => void; help: () => void; rail: () => void }) {
  const [, navigate] = useLocation();
  const armed = useRef(0);
  useEffect(() => {
    const go = (p: Place) => (p.external ? window.open(p.href, "_blank", "noreferrer") : navigate(p.href));
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat || typing(e)) {
        armed.current = 0;
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        open.jump();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      // G arms the next key for a second and a half.
      if (Date.now() - armed.current < 1500) {
        armed.current = 0;
        for (const g of groups) {
          const p = g.places.find((x) => x.key === k);
          if (p) {
            e.preventDefault();
            go(p);
            return;
          }
        }
        return;
      }
      if (k === "g") armed.current = Date.now();
      else if (k === "n") {
        e.preventDefault();
        navigate("/trade/new");
      } else if (e.key === "?") {
        e.preventDefault();
        open.help();
      } else if (e.key === "[") {
        e.preventDefault();
        open.rail();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [groups, navigate, open]);
}

/** The two figures the status line adds to the clocks: what is at risk now, and what today has made. */
export function StripFigures() {
  const { data: trades } = useTrades();
  const anyOpen = (trades ?? []).some((t) => t.status === "open" && !t.contract?.trim());
  const { data: marks } = useMarks(anyOpen);
  const b = useMemo(() => (trades ? todayBoard(trades, marks) : null), [trades, marks]);
  if (!b) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-4 font-mono text-[12px]" data-testid="v3-strip-figures">
      <span>
        <span className="text-muted-foreground">risk on</span> {b.open.length ? `${b.atRiskR.toFixed(1)}R` : "none"}
        {b.unpriced > 0 && <span className="text-amber-500"> +{b.unpriced} no stop</span>}
        {b.waiting.trades > 0 && (
          <span className="text-muted-foreground" title={`${b.waiting.trades} waiting for a fill: ${b.waiting.r.toFixed(1)}R more if all fill`}>
            {" "}
            +{b.waiting.r.toFixed(1)}R waiting
          </span>
        )}
      </span>
      <span>
        <span className="text-muted-foreground">today</span> <span className={b.today.trades === 0 ? "text-muted-foreground" : b.today.r >= 0 ? "text-gain" : "text-loss"}>{b.today.trades === 0 ? "no trades" : `${fmtR(b.today.r, 1)} ${fmtMoney(b.today.usd)}`}</span>
      </span>
    </span>
  );
}

/** Whether the window is wide enough for a sidebar that stays. */
function useWide(): boolean {
  const [wide, setWide] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches);
  useEffect(() => {
    const m = window.matchMedia("(min-width: 1024px)");
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

/**
 * `docked` is the V4 arrangement: on a wide window the sidebar stays down the left with its groups named,
 * and the top bar says where you are instead of listing places. On a narrow one it is V3.
 */
export function ShellV3({ session, strip, foot, docked = false, focus = false, notices, children }: { session: SessionResponse | undefined; strip: React.ReactNode; foot: React.ReactNode; docked?: boolean; focus?: boolean; notices?: React.ReactNode; children: React.ReactNode }) {
  const [location, navigate] = useLocation();
  const trading = focus && !!session?.admin;
  const terminal = trading && (location === "/terminal" || location === "/continuations" || location.startsWith("/terminal/"));
  const navKey = trading ? scopedKey("edgeline.nav.v5") : undefined;
  const [fixed, setFixed] = useState(() => {
    try { return !!navKey && localStorage.getItem(navKey + ".fixed") === "1"; } catch { return false; }
  });
  const wide = useWide();
  const dock = wide && docked && (!trading || fixed);
  // How the reader arranged the two bars, kept on this device; edit mode is where they change it.
  const [prefs, setPrefs] = useState<NavPrefs>(() => readNavPrefs(navKey));
  const [editing, setEditing] = useState(false);
  const save = (p: NavPrefs) => {
    setPrefs(p);
    writeNavPrefs(p, navKey);
  };
  const groups = useMemo(() => orderedGroups(trading ? focusPlaces(session) : placesFor(session), prefs), [session, prefs, trading]);
  const main = useMemo(() => trading ? focusPins(groups, prefs) : mainPlaces(session, prefs), [trading, groups, session, prefs]);
  const topHrefs = main.map((p) => p.href);
  const setTop = (top: string[]) => save({ ...prefs, top });
  /** A sidebar place moved within its group, by a step or onto another place's spot. */
  const moveSide = (href: string, to: (i: number, n: number) => number) => {
    const g = groups.find((x) => x.places.some((p) => p.href === href));
    if (!g) return;
    const i = g.places.findIndex((p) => p.href === href);
    const next = moveItem(g.places.map((p) => p.href), i, to(i, g.places.length));
    save({ ...prefs, order: groups.flatMap((x) => (x === g ? next : x.places.map((p) => p.href))) });
  };
  const drag = useRef<{ from: "top" | "side"; href: string } | null>(null);
  const dropOnTop = (at: number) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.from === "top") setTop(moveItem(topHrefs, topHrefs.indexOf(d.href), at > topHrefs.indexOf(d.href) ? at - 1 : at));
    else setTop(pinPlace(topHrefs, d.href, true, at));
  };
  const dropOnSide = (target: string) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.from !== "side" || d.href === target) return;
    const g = groups.find((x) => x.places.some((p) => p.href === target));
    if (!g?.places.some((p) => p.href === d.href)) return;
    moveSide(d.href, () => g.places.findIndex((p) => p.href === target));
  };
  const current = terminal ? "/terminal" : location.startsWith("/trade/") ? "/journal" : location;
  const active = trading && (location === "/calls" || location.startsWith("/calls/"))
    ? location === "/calls" ? "/calls/pilot" : activeHref(groups, location) ?? "/calls/desk"
    : activeHref(groups, current);
  const currentPin = activePin(main, active);
  const header = useRef<HTMLElement>(null);
  // Reveal the current destination in a scrollable strip without scrolling the page.
  useEffect(() => {
    header.current?.querySelectorAll<HTMLElement>("nav:not([data-phone-pins]) [aria-current=page]").forEach(link => {
      const strip = link.closest("nav");
      if (!strip || strip.clientWidth === 0 || strip.scrollWidth <= strip.clientWidth) return;
      const item = link.getBoundingClientRect();
      const bounds = strip.getBoundingClientRect();
      if (item.left < bounds.left) strip.scrollLeft += item.left - bounds.left;
      if (item.right > bounds.right) strip.scrollLeft += item.right - bounds.right;
    });
  }, [currentPin, main, wide, dock]);
  const [jump, setJump] = useState(false);
  const [help, setHelp] = useState(false);
  /*
   * The screen is taller than it is wide, so the width is the page's: the three places the day is spent in
   * sit across the top, and every other place is in a sidebar that is not there until the pointer reaches
   * the left edge (or the menu button is pressed, which also pins it).
   */
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const shown = hover || pinned || editing || dock;
  const trigger = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enter = () => {
    if (leave.current) clearTimeout(leave.current);
    if (!dock && window.matchMedia("(hover: hover)").matches) setHover(true);
  };
  // A moment's grace, so a pointer that slips off the edge does not shut it.
  const out = () => {
    if (leave.current) clearTimeout(leave.current);
    leave.current = setTimeout(() => setHover(false), 250);
  };
  const closeRail = () => {
    setHover(false);
    setPinned(false);
    setEditing(false);
  };
  const open = useMemo(() => ({
    jump: () => setJump(true), help: () => setHelp(true),
    rail: () => {
      if (dock) return;
      if (pinned || editing) {
        closeRail();
        trigger.current?.focus();
      } else setPinned(true);
    },
  }), [dock, pinned, editing]);
  useEffect(() => {
    if (!pinned || dock) return;
    const nav = sidebar.current;
    (nav?.querySelector<HTMLElement>('[aria-current="page"]') ?? nav?.querySelector("nav a"))?.focus();
  }, [pinned, dock]);
  useEffect(() => {
    if (!shown || (dock && !editing)) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || typing(e)) return;
      e.preventDefault();
      closeRail();
      if (!dock) trigger.current?.focus({ preventScroll: true });
    };
    const outside = (e: Event) => {
      if (editing || !(e.target instanceof Node) || sidebar.current?.contains(e.target) || trigger.current?.contains(e.target)) return;
      closeRail();
    };
    document.addEventListener("keydown", escape);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("keydown", escape);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [shown, dock, editing]);
  useEffect(() => () => { if (leave.current) clearTimeout(leave.current); }, []);
  useShortcuts(groups, open);
  // Going somewhere closes it.
  useEffect(closeRail, [location, dock]);
  // On a phone the places run off the side: the one you are on is brought into view.
  const flat = groups.flatMap((g) => g.places);

  return (
    <div className={`min-h-screen bg-background text-foreground ${dock ? "pl-[218px]" : ""}`} data-layout={focus ? "focus" : undefined} data-testid="shell-v3" data-docked={dock ? "1" : undefined}>
      <header ref={header} className="masthead pt-safe px-safe sticky top-0 z-30 border-b border-border bg-background">
        <div className={`flex items-center gap-1 px-2 py-1.5 md:px-4 ${focus ? "max-sm:flex-wrap max-sm:gap-x-0.5 max-sm:py-1 max-sm:px-1" : "max-lg:flex-wrap"}`}>
          {focus ? (
            <>
              {!dock && (
                <button type="button" ref={trigger} aria-controls="page-sidebar" onClick={open.rail} aria-label="All pages" aria-expanded={shown} className="rounded-md p-2 hover:bg-secondary">
                  <Menu className="h-4 w-4" />
                </button>
              )}
              {!dock && (
                <Link href="/" aria-label="Edgeline home" className="flex shrink-0 items-center gap-2 sm:mr-2">
                  <Logo className="size-[22px] text-primary" />
                  <Wordmark className="hidden w-[82px] min-[1160px]:block" />
                </Link>
              )}
              {trading && (
                <nav aria-label="Trading" className="page-links hidden min-w-0 items-center gap-1 overflow-x-auto lg:flex [&>a]:shrink-0 max-2xl:[&_svg]:hidden">
                  {main.map((p) => <PlaceLink key={p.href} p={p} wide active={currentPin === p.href} />)}
                </nav>
              )}
              <button type="button" onClick={() => setJump(true)} aria-label={trading ? "Search markets, trades, coaches and pages" : "Find a page"} title="Search · ⌘K / Ctrl K" className={`flex min-w-0 items-center gap-2 rounded-md p-2 text-sm text-muted-foreground hover:bg-secondary hover:text-foreground ${trading ? "lg:ml-auto" : "sm:w-56 sm:border sm:border-border sm:bg-card"}`}>
                <Search className="h-4 w-4 shrink-0" />
                {!trading && <span className="hidden sm:inline">Find a page</span>}
                {!trading && <span className="ml-auto hidden sm:inline"><Kbd>Ctrl K</Kbd></span>}
              </button>
            </>
          ) : dock ? (
            <p className="flex min-w-0 items-center gap-1.5 px-2 text-[13px]" data-testid="v4-crumb">
              <span className="text-muted-foreground">Edgeline</span>
              <span className="text-muted-foreground/60">/</span>
              <span className="truncate font-semibold">{flat.find((p) => p.href === active)?.label ?? ""}</span>
            </p>
          ) : (
            <>
          <button
            type="button"
            ref={trigger} aria-controls="page-sidebar" onClick={open.rail}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground"
            title="All pages · ["
            aria-label="All pages"
            aria-expanded={shown}
            data-testid="v3-menu"
          >
            <Menu className="h-4 w-4" />
          </button>
          <Link href="/" className="mr-1 flex shrink-0 items-center px-1" data-testid="link-home" aria-label="Edgeline">
            <Logo className="size-[22px] text-primary" />
            <Wordmark className="ml-2 mr-2 hidden w-[82px] lg:block" />
          </Link>
          <nav aria-label="Main" className={`page-links flex min-w-0 items-center gap-0.5 empty:hidden max-lg:order-last max-lg:w-full max-lg:border-t max-lg:border-border/60 max-lg:pt-1 ${editing ? "flex-wrap rounded-md outline-dashed outline-1 outline-border" : "overflow-x-auto"}`} onDragOver={editing ? (e) => e.preventDefault() : undefined} onDrop={editing ? () => dropOnTop(topHrefs.length) : undefined} data-testid="v3-main">
            {editing &&
              main.map((p, i) => (
                <span
                  key={p.href}
                  draggable
                  onDragStart={() => (drag.current = { from: "top", href: p.href })}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.stopPropagation();
                    dropOnTop(i);
                  }}
                  className="flex h-9 cursor-grab items-center gap-1 rounded-md bg-secondary/60 px-1.5 text-[13px]"
                  data-testid={`v3-edit-top-${p.href}`}
                >
                  <GripVertical className="h-3.5 w-3.5 text-muted-foreground" />
                  <p.icon className="hidden h-4 w-4 shrink-0 sm:block" />
                  <span className="min-[370px]:hidden">{p.short ?? p.label}</span>
                  <span className="hidden min-[370px]:inline">{p.label}</span>
                  <button type="button" disabled={i === 0} onClick={() => setTop(moveItem(topHrefs, i, i - 1))} className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30" aria-label={`Move ${p.label} left`}>
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" disabled={i === main.length - 1} onClick={() => setTop(moveItem(topHrefs, i, i + 1))} className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30" aria-label={`Move ${p.label} right`}>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" onClick={() => setTop(pinPlace(topHrefs, p.href, false))} className="rounded p-0.5 text-muted-foreground hover:text-foreground" aria-label={`Take ${p.label} off the top bar`} data-testid={`v3-unpin-${p.href}`}>
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
            {editing && !main.length && <span className="px-2 text-xs text-muted-foreground">Pin pages here from the side menu</span>}
            {!editing && main.map((p) => {
              const on = p.href === currentPin;
              return (
                <Link
                  key={p.href}
                  href={p.href}
                  aria-current={on ? "page" : undefined}
                  aria-label={p.label}
                  className={`flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-[13px] transition-colors max-lg:grow sm:px-3 ${on ? "bg-secondary font-semibold text-foreground ring-1 ring-inset ring-foreground/10" : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground"}`}
                  data-testid={`v3-main-${p.label.toLowerCase().replace(/\s+/g, "-")}`}
                  title={`${p.label} · G ${key(p.key)}`}
                >
                  <p.icon className="hidden h-4 w-4 shrink-0 sm:block" />
                  <span className="min-[370px]:hidden">{p.short ?? p.label}</span>
                  <span className="hidden min-[370px]:inline">{p.label}</span>
                </Link>
              );
            })}
          </nav>
            </>
          )}
          {editing && !dock && !focus && (
            <button type="button" onClick={() => setEditing(false)} className="ml-2 shrink-0 rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground" data-testid="v3-edit-done">
              Done
            </button>
          )}
          {/* Wrap the status controls only when event and portfolio alerts need the extra width. */}
          {focus && (
            <span className={`ml-auto flex flex-wrap items-center justify-center gap-1.5 max-sm:gap-1 sm:shrink-0 ${trading ? "lg:ml-0" : ""}`} data-testid="v3-strip">
              {strip}
            </span>
          )}
          <span className={`flex shrink-0 items-center gap-1.5 max-[360px]:gap-0 ${focus ? "max-sm:ml-auto max-sm:[&>div]:gap-0" : "ml-auto"}`} data-testid="v3-strip-foot">
            {!focus && (
            <button type="button" onClick={() => setJump(true)} className="flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground" title="Search · ⌘K / Ctrl K" aria-label="Search" data-testid="v3-jump">
              <Search className="h-4 w-4" />
            </button>
            )}
            {foot}
          </span>
        </div>
        {trading && !wide && main.length > 0 && <PhonePins pins={main} current={currentPin}/>}
        {notices && <div className="flex flex-wrap gap-2 px-4 pb-2 empty:hidden">{notices}</div>}
        {!focus && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/50 px-3 py-1 md:px-5" data-testid="v3-strip">
            {strip}
          </div>
        )}
      </header>

      {/* The pointer at the left edge brings the sidebar out. */}
      <div className={`fixed bottom-0 left-0 top-12 z-40 hidden w-2 ${dock ? "" : "md:block"}`} onMouseEnter={enter} onMouseLeave={out} aria-hidden data-testid="v3-edge" />
      {pinned && <div className="fixed inset-0 z-[58] bg-black/40 md:hidden" onClick={() => setPinned(false)} aria-hidden />}
      {/* A panel that floats over the corner of the page, not a wall down its side: it fits what it holds. */}
      <aside
        id="page-sidebar"
        ref={sidebar}
        onClick={(event) => {
          if (!dock && (event.target as Element).closest("a")) closeRail();
        }}
        onMouseEnter={enter}
        onMouseLeave={out}
        aria-hidden={!shown}
        className={dock ? "fixed inset-y-0 left-0 z-30 flex w-[218px] flex-col gap-3 overflow-y-auto border-r border-border bg-card/60 p-2.5" : `fixed left-2 ${editing ? "top-24 max-h-[calc(100dvh-6.5rem)]" : "top-2 max-h-[calc(100dvh-1rem)]"} z-[60] flex w-[min(17rem,92vw)] flex-col gap-3 overflow-y-auto overscroll-contain md:w-[224px] rounded-xl border border-border bg-popover/95 p-2 shadow-2xl shadow-black/40 backdrop-blur-md transition-[opacity,transform] duration-150 ease-out ${shown ? "translate-x-0 opacity-100" : "pointer-events-none -translate-x-3 opacity-0"}`}
        data-testid="v3-sidebar"
        data-open={shown ? "1" : "0"}
      >
        <div className="flex shrink-0 items-center justify-between">
        <Link href="/" aria-label="Edgeline home" className="flex items-center gap-2 px-2.5 pt-1.5" tabIndex={shown ? 0 : -1}>
          <Logo className="h-7 w-7 text-primary" />
          <Wordmark className="w-[94px]" />
        </Link>
        {!dock && <button type="button" aria-label="Close sidebar" tabIndex={shown ? 0 : -1}
          className="grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
          onClick={() => { closeRail(); trigger.current?.focus(); }}><X size={16} /></button>}
        </div>
        {trading && wide && (
          <button type="button" tabIndex={shown ? 0 : -1} className="flex items-center gap-2 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-secondary" aria-pressed={fixed}
            onClick={() => {
              setFixed(!fixed);
              setPinned(false);
              setHover(false);
              try { localStorage.setItem(navKey + ".fixed", fixed ? "0" : "1"); } catch { /* session only */ }
            }}>
            <Pin className="h-3.5 w-3.5" />{fixed ? "Auto-hide sidebar" : "Keep sidebar open"}
          </button>
        )}
        {trading && editing && (
          <section aria-label="Pinned pages" className="border-b border-border pb-2">
            <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">Top bar</p>
            {main.map((p, i) => (
              <div key={p.href} className="flex items-center gap-1 px-2 py-1 text-xs">
                <span className="flex-1 truncate">{p.label}</span>
                <button disabled={!i} aria-label={`Move ${p.label} left`} onClick={() => setTop(moveItem(topHrefs, i, i - 1))} className="rounded p-1 hover:bg-secondary disabled:opacity-30"><ChevronLeft size={14} /></button>
                <button disabled={i === main.length - 1} aria-label={`Move ${p.label} right`} onClick={() => setTop(moveItem(topHrefs, i, i + 1))} className="rounded p-1 hover:bg-secondary disabled:opacity-30"><ChevronRight size={14} /></button>
                <button aria-label={`Unpin ${p.label}`} onClick={() => setTop(pinPlace(topHrefs, p.href, false))} className="rounded p-1 hover:bg-secondary"><X size={14} /></button>
              </div>
            ))}
          </section>
        )}
        <nav aria-label="All pages" className="flex flex-col">
          {groups.map((g, gi) => (
            <div key={g.name} className={`flex flex-col gap-px ${dock ? "mt-3" : gi ? "mt-1.5 border-t border-border/60 pt-1.5" : ""}`}>
              {(dock || focus) && <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground/70">{g.name}</p>}
              {g.places.map((p, i) =>
                editing ? (
                  <div
                    key={p.href}
                    draggable
                    onDragStart={() => (drag.current = { from: "side", href: p.href })}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => dropOnSide(p.href)}
                    className="flex h-8 cursor-grab items-center gap-1.5 rounded-md px-1.5 text-[13px] hover:bg-secondary/50"
                    data-testid={`v3-edit-side-${p.href}`}
                  >
                    <GripVertical className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <p.icon className="h-4 w-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{p.label}</span>
                    <button type="button" disabled={i === 0} onClick={() => moveSide(p.href, (x) => x - 1)} className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30" aria-label={`Move ${p.label} up`}>
                      <ChevronUp className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" disabled={i === g.places.length - 1} onClick={() => moveSide(p.href, (x) => x + 1)} className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30" aria-label={`Move ${p.label} down`}>
                      <ChevronDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      hidden={dock && !trading}
                      aria-label={`Pin ${p.label} to top bar`}
                      onClick={() => setTop(pinPlace(topHrefs, p.href, !topHrefs.includes(p.href)))}
                      aria-pressed={topHrefs.includes(p.href)}
                      className={`rounded p-0.5 hover:text-foreground ${topHrefs.includes(p.href) ? "text-primary" : "text-muted-foreground"}`}
                      title={topHrefs.includes(p.href) ? "On the top bar: click to take it off" : "Pin to the top bar"}
                      data-testid={`v3-pin-${p.href}`}
                    >
                      {topHrefs.includes(p.href) ? <Pin className="h-3.5 w-3.5" /> : <PinOff className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                ) : (
                  <PlaceLink key={p.href} p={p} active={!p.external && p.href === active} wide hidden={!shown} />
                ),
              )}
            </div>
          ))}
        </nav>
        <div className="sticky bottom-0 mt-auto flex items-center gap-1 border-t border-border/60 bg-card px-1 py-1.5">
          {editing ? (
            <>
              <button type="button" onClick={() => setEditing(false)} className="rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground" tabIndex={shown ? 0 : -1}>
                Done
              </button>
              <button type="button" onClick={() => save({})} className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-secondary/50 hover:text-foreground" tabIndex={shown ? 0 : -1} data-testid="v3-edit-reset">
                Reset
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setEditing(true)} className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-secondary/50 hover:text-foreground" tabIndex={shown ? 0 : -1} data-testid="v3-edit">
              <Pencil className="h-3 w-3" /> {trading ? "Reorder and pin" : dock || focus ? "Reorder" : "Edit bars"}
            </button>
          )}
        </div>
      </aside>

      <main className={terminal ? "p-2 max-sm:pb-24 md:px-4" : `mx-auto ${focus ? "max-w-[1240px] max-md:pt-3" : dock ? "max-w-6xl" : "max-w-5xl"} px-3 py-5 max-sm:pb-24 md:px-6 md:py-6`}>{children}</main>

      {/* The jump list and its search library load on the first Ctrl K, not with every page. */}
      {jump && (
        <Suspense fallback={null}>
          <JumpPalette trading={!!session?.admin} groups={groups} onClose={() => setJump(false)} go={(href, external) => (external ? window.open(href, "_blank", "noreferrer") : navigate(href))} />
        </Suspense>
      )}

      <Dialog open={help} onOpenChange={setHelp}>
        <DialogContent className="max-w-md" data-testid="v3-shortcuts">
          <DialogHeader>
            <DialogTitle>Keyboard shortcuts</DialogTitle>
          </DialogHeader>
          <ul className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
            <li className="flex items-center justify-between gap-2">
              Jump to a page <Kbd>Ctrl K</Kbd>
            </li>
            <li className="flex items-center justify-between gap-2">
              New trade <Kbd>N</Kbd>
            </li>
            {flat.map((p) => (
              <li key={p.href} className="flex items-center justify-between gap-2">
                {p.label} <Kbd>G {key(p.key)}</Kbd>
              </li>
            ))}
            <li className="flex items-center justify-between gap-2">
              All pages <Kbd>[</Kbd>
            </li>
            <li className="flex items-center justify-between gap-2">
              This list <Kbd>?</Kbd>
            </li>
          </ul>
          <p className="text-xs text-muted-foreground">Shortcuts wait while you are typing in a field.</p>
        </DialogContent>
      </Dialog>
    </div>
  );
}
