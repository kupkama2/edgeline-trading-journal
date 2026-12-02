import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { ArrowUpRight, PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import { store } from "@/lib/scoped-storage";
import { Logo } from "@/components/shell";
import type { SessionResponse } from "@/components/login-gate";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useMarks, useTrades } from "@/lib/data";
import { useIsMobile } from "@/hooks/use-mobile";
import { fmtR } from "@shared/metrics";
import { todayBoard } from "@shared/today";
import { activeHref, placesFor, type Place, type PlaceGroup } from "@/components/v3/nav";

/**
 * The V3 layout: a sidebar of places in four groups, one status line across
 * the top of every page, and the page beside them. Everything the old header
 * carried is still here, moved: the clocks and alerts to the status line,
 * the score, theme, layout and account to the foot of the sidebar.
 *
 * The keyboard goes everywhere the sidebar does: G then a letter, Ctrl+K to
 * jump by name, N for a new trade, ? for the list.
 */
const key = (k: string) => (k === "," ? "," : k.toUpperCase());

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded border border-border/80 px-1 font-mono text-[11px] leading-4 text-muted-foreground">{children}</kbd>;
}

/** A place in the sidebar: a full row when the sidebar is wide, an icon over a short name when it is a rail. */
function PlaceLink({ p, active, wide }: { p: Place; active: boolean; wide: boolean }) {
  const on = active ? "bg-secondary font-semibold text-foreground" : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground";
  const cls = wide ? `flex h-9 items-center gap-2 rounded-md px-2.5 text-[13px] transition-colors ${on}` : `flex h-9 items-center gap-2 rounded-md px-2.5 text-[13px] transition-colors md:h-12 md:w-[52px] md:flex-col md:justify-center md:gap-0.5 md:px-0 ${on}`;
  const inner = (
    <>
      <p.icon className="h-4 w-4 shrink-0" />
      <span className={wide ? "min-w-0 flex-1 truncate" : "min-w-0 truncate md:max-w-[50px] md:text-[11px] md:font-normal md:leading-none"}>{wide ? p.label : (p.short ?? p.label)}</span>
      {p.external && <ArrowUpRight className={`h-3 w-3 opacity-60 ${wide ? "" : "md:hidden"}`} />}
      {wide && <span className="hidden font-mono text-[11px] text-muted-foreground/80 lg:inline">G {key(p.key)}</span>}
    </>
  );
  const id = `v3-link-${p.label.toLowerCase().replace(/\s+/g, "-")}`;
  const title = `${p.label} · G ${key(p.key)}${p.external ? " (opens in a new tab)" : ""}`;
  return p.external ? (
    <a href={p.href} target="_blank" rel="noreferrer" className={cls} data-testid={id} title={title}>
      {inner}
    </a>
  ) : (
    <Link href={p.href} className={cls} aria-current={active ? "page" : undefined} data-testid={id} title={title}>
      {inner}
    </Link>
  );
}

const WIDE_KEY = "edgeline.sidebar.wide";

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
      </span>
      <span>
        <span className="text-muted-foreground">today</span> <span className={b.today.trades === 0 ? "text-muted-foreground" : b.today.r >= 0 ? "text-emerald-400" : "text-loss"}>{b.today.trades === 0 ? "no trades" : fmtR(b.today.r, 1)}</span>
      </span>
    </span>
  );
}

export function ShellV3({ session, strip, foot, children }: { session: SessionResponse | undefined; strip: React.ReactNode; foot: React.ReactNode; children: React.ReactNode }) {
  const [location, navigate] = useLocation();
  const groups = useMemo(() => placesFor(session), [session]);
  const active = activeHref(groups, location.startsWith("/trade/") ? "/journal" : location);
  const [jump, setJump] = useState(false);
  const [help, setHelp] = useState(false);
  /*
   * A rail by default: on a screen turned on its side every pixel of width is the page's, and the
   * places are few enough to be known by their icon and a short name. The wide sidebar, with full
   * names and each shortcut, is one key or one click away and remembered.
   */
  const [wide, setWide] = useState(() => store.get(WIDE_KEY) === "1");
  const open = useMemo(
    () => ({
      jump: () => setJump(true),
      help: () => setHelp(true),
      rail: () =>
        setWide((w) => {
          store.set(WIDE_KEY, w ? "0" : "1");
          return !w;
        }),
    }),
    [],
  );
  useShortcuts(groups, open);
  const flat = groups.flatMap((g) => g.places);
  // Mounted once, in the one place there is room for it: the chips in it keep alerts and toasts of their own.
  const phone = useIsMobile();

  return (
    <div className="min-h-screen bg-background text-foreground md:flex" data-testid="shell-v3">
      {/* A phone has no room for a sidebar: the places become one row that scrolls. */}
      <aside className={`sticky top-0 z-40 flex shrink-0 gap-1 overflow-x-auto border-b border-border/70 bg-background/95 px-2 py-1.5 backdrop-blur md:h-screen md:flex-col md:gap-4 md:overflow-y-auto md:overflow-x-visible md:border-b-0 md:border-r md:py-4 ${wide ? "md:w-[196px] md:px-2.5" : "md:w-16 md:items-center md:px-1.5"}`} data-wide={wide ? "1" : "0"}>
        <Link href="/" className="flex shrink-0 items-center gap-2 px-1.5" data-testid="link-home">
          <Logo className="h-6 w-6 text-primary" />
          {wide && <span className="hidden text-sm font-bold tracking-tight md:inline">Edgeline</span>}
        </Link>
        <button
          type="button"
          onClick={() => setJump(true)}
          className={`hidden h-9 items-center gap-2 rounded-md border border-border/70 text-xs text-muted-foreground transition-colors hover:text-foreground md:flex ${wide ? "px-2.5" : "w-[52px] justify-center"}`}
          title="Jump to a page · Ctrl K"
          aria-label="Jump to a page"
          data-testid="v3-jump"
        >
          <Search className="h-3.5 w-3.5" />
          {wide && <span className="flex-1 text-left">Jump to…</span>}
          {wide && <Kbd>Ctrl K</Kbd>}
        </button>
        <nav aria-label="Main" className="flex shrink-0 gap-1 md:flex-col md:gap-4">
          {groups.map((g, gi) => (
            <div key={g.name} className="flex gap-1 md:flex-col md:gap-0.5">
              {wide ? <p className="hidden px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground md:block">{g.name}</p> : gi > 0 && <span className="mx-auto hidden h-px w-8 bg-border/70 md:block" aria-hidden />}
              {g.places.map((p) => (
                <PlaceLink key={p.href} p={p} active={!p.external && p.href === active} wide={wide} />
              ))}
            </div>
          ))}
        </nav>
        <div className={`hidden flex-col gap-2 border-t border-border/70 pt-3 md:mt-auto md:flex ${wide ? "" : "items-center"}`} data-testid="v3-foot">
          {/* The score, theme and account need a sidebar's width: with the rail they ride on the status line instead. */}
          {!phone && wide && foot}
          <button
            type="button"
            onClick={open.rail}
            className={`flex h-9 items-center gap-2 rounded-md text-xs text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground ${wide ? "px-2.5" : "w-[52px] justify-center"}`}
            title={wide ? "Shrink the sidebar to a rail · [" : "Widen the sidebar · ["}
            aria-label={wide ? "Shrink the sidebar to a rail" : "Widen the sidebar"}
            aria-pressed={wide}
            data-testid="v3-rail-toggle"
          >
            {wide ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}
            {wide && <span>Shrink to a rail</span>}
          </button>
          {wide && (
            <button type="button" onClick={() => setHelp(true)} className="px-2.5 text-left font-mono text-[11px] text-muted-foreground hover:text-foreground" data-testid="v3-help">
              ? keyboard shortcuts
            </button>
          )}
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <div className="sticky top-[45px] z-30 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border/70 bg-background/90 px-3 py-1.5 backdrop-blur md:top-0 md:px-6" data-testid="v3-strip">
          {strip}
          {/* On a phone the sidebar's foot has nowhere to be: it rides at the end of the status line. */}
          {(phone || !wide) && (
            <span className="flex items-center gap-1.5" data-testid="v3-strip-foot">
              {foot}
            </span>
          )}
        </div>
        <main className="mx-auto max-w-5xl px-3 py-5 md:px-6 md:py-6">{children}</main>
      </div>

      <CommandDialog open={jump} onOpenChange={setJump}>
        <CommandInput placeholder="Jump to a page…" data-testid="v3-jump-input" />
        <CommandList>
          <CommandEmpty>No page by that name.</CommandEmpty>
          {groups.map((g) => (
            <CommandGroup key={g.name} heading={g.name}>
              {g.places.map((p) => (
                <CommandItem
                  key={p.href}
                  value={p.label}
                  onSelect={() => {
                    setJump(false);
                    if (p.external) window.open(p.href, "_blank", "noreferrer");
                    else navigate(p.href);
                  }}
                >
                  <p.icon className="mr-2 h-4 w-4" />
                  {p.label}
                  <span className="ml-auto font-mono text-[11px] text-muted-foreground">G {key(p.key)}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
          <CommandGroup heading="Do">
            <CommandItem
              value="New trade"
              onSelect={() => {
                setJump(false);
                navigate("/trade/new");
              }}
            >
              New trade
              <span className="ml-auto font-mono text-[11px] text-muted-foreground">N</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandDialog>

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
              Widen or shrink the sidebar <Kbd>[</Kbd>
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
