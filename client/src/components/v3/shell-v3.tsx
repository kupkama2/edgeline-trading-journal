import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { ArrowUpRight, Menu, Search } from "lucide-react";
import { Logo } from "@/components/shell";
import type { SessionResponse } from "@/components/login-gate";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useMarks, useTrades } from "@/lib/data";
import { fmtMoney, fmtR } from "@shared/metrics";
import { todayBoard } from "@shared/today";
import { activeHref, mainPlaces, placesFor, type Place, type PlaceGroup } from "@/components/v3/nav";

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
  const on = active ? "bg-secondary font-semibold text-foreground" : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground";
  const cls = wide ? `flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors ${on}` : `flex h-9 items-center gap-2 rounded-md px-2.5 text-[13px] transition-colors md:h-12 md:w-[52px] md:flex-col md:justify-center md:gap-0.5 md:px-0 ${on}`;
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
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        open.jump();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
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
    <span className="flex items-center gap-x-4 font-mono text-[12px]" data-testid="v3-strip-figures">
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

export function ShellV3({ session, strip, foot, children }: { session: SessionResponse | undefined; strip: React.ReactNode; foot: React.ReactNode; children: React.ReactNode }) {
  const [location, navigate] = useLocation();
  const groups = useMemo(() => placesFor(session), [session]);
  const main = useMemo(() => mainPlaces(session), [session]);
  const active = activeHref(groups, location.startsWith("/trade/") ? "/journal" : location);
  const [jump, setJump] = useState(false);
  const [help, setHelp] = useState(false);
  /*
   * The screen is taller than it is wide, so the width is the page's: the three places the day is spent in
   * sit across the top, and every other place is in a sidebar that is not there until the pointer reaches
   * the left edge (or the menu button is pressed, which also pins it).
   */
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const shown = hover || pinned;
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enter = () => {
    if (leave.current) clearTimeout(leave.current);
    setHover(true);
  };
  // A moment's grace, so a pointer that slips off the edge does not shut it.
  const out = () => {
    if (leave.current) clearTimeout(leave.current);
    leave.current = setTimeout(() => setHover(false), 250);
  };
  const open = useMemo(() => ({ jump: () => setJump(true), help: () => setHelp(true), rail: () => setPinned((x) => !x) }), []);
  useShortcuts(groups, open);
  // Going somewhere closes it.
  useEffect(() => {
    setHover(false);
    setPinned(false);
  }, [location]);
  const flat = groups.flatMap((g) => g.places);

  return (
    <div className="min-h-screen bg-background text-foreground" data-testid="shell-v3">
      <header className="sticky top-0 z-30 border-b border-border/70 bg-background/95 backdrop-blur">
        <div className="flex items-center gap-1 px-2 py-1.5 md:px-4">
          <button
            type="button"
            onClick={open.rail}
            onMouseEnter={enter}
            onMouseLeave={out}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground"
            title="All pages · ["
            aria-label="All pages"
            aria-expanded={shown}
            data-testid="v3-menu"
          >
            <Menu className="h-4 w-4" />
          </button>
          <Link href="/" className="mr-1 flex shrink-0 items-center px-1" data-testid="link-home" aria-label="Edgeline">
            <Logo className="h-6 w-6 text-primary" />
          </Link>
          <nav aria-label="Main" className="flex min-w-0 items-center gap-0.5">
            {main.map((p) => {
              const on = p.href === active || (p.href !== "/" && (active ?? "").startsWith(`${p.href}/`));
              return (
                <Link
                  key={p.href}
                  href={p.href}
                  aria-current={on ? "page" : undefined}
                  className={`flex h-9 items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors sm:px-3 ${on ? "bg-secondary font-semibold text-foreground" : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground"}`}
                  data-testid={`v3-main-${p.label.toLowerCase().replace(/\s+/g, "-")}`}
                  title={`${p.label} · G ${key(p.key)}`}
                >
                  <p.icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{p.label}</span>
                </Link>
              );
            })}
          </nav>
          <span className="ml-auto flex shrink-0 items-center gap-1.5" data-testid="v3-strip-foot">
            <button type="button" onClick={() => setJump(true)} className="hidden h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground sm:flex" title="Jump to a page · Ctrl K" aria-label="Jump to a page" data-testid="v3-jump">
              <Search className="h-4 w-4" />
            </button>
            {foot}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/50 px-3 py-1 md:px-5" data-testid="v3-strip">
          {strip}
        </div>
      </header>

      {/* The pointer at the left edge brings the sidebar out. */}
      <div className="fixed inset-y-0 left-0 z-40 hidden w-2 md:block" onMouseEnter={enter} onMouseLeave={out} aria-hidden data-testid="v3-edge" />
      {pinned && <div className="fixed inset-0 z-40 bg-black/40 md:hidden" onClick={() => setPinned(false)} aria-hidden />}
      {/* A panel that floats over the corner of the page, not a wall down its side: it fits what it holds. */}
      <aside
        onMouseEnter={enter}
        onMouseLeave={out}
        aria-hidden={!shown}
        className={`fixed left-2 top-2 z-50 flex max-h-[calc(100vh-1rem)] w-[212px] flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-popover/95 p-2 shadow-2xl shadow-black/40 backdrop-blur-md transition-[opacity,transform] duration-150 ease-out ${shown ? "translate-x-0 opacity-100" : "pointer-events-none -translate-x-3 opacity-0"}`}
        data-testid="v3-sidebar"
        data-open={shown ? "1" : "0"}
      >
        <Link href="/" className="flex shrink-0 items-center gap-2 px-2.5 pt-1.5" tabIndex={shown ? 0 : -1}>
          <Logo className="h-5 w-5 text-primary" />
          <span className="text-sm font-bold tracking-tight">Edgeline</span>
        </Link>
        <nav aria-label="All pages" className="flex flex-col">
          {groups.map((g, gi) => (
            <div key={g.name} className={`flex flex-col gap-px ${gi ? "mt-1.5 border-t border-border/60 pt-1.5" : ""}`}>
              {g.places.map((p) => (
                <PlaceLink key={p.href} p={p} active={!p.external && p.href === active} wide hidden={!shown} />
              ))}
            </div>
          ))}
        </nav>
      </aside>

      <main className="mx-auto max-w-5xl px-3 py-5 md:px-6 md:py-6">{children}</main>

      {/* The jump list and its search library load on the first Ctrl K, not with every page. */}
      {jump && (
        <Suspense fallback={null}>
          <JumpPalette groups={groups} onClose={() => setJump(false)} go={(href, external) => (external ? window.open(href, "_blank", "noreferrer") : navigate(href))} />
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
