import { BarChart3, CalendarDays, CandlestickChart, CalendarRange, Droplets, Landmark, Layers, LayoutDashboard, NotebookPen, PhoneCall, Radar, Settings2, SquareTerminal, Users, Wallet, type LucideIcon } from "lucide-react";
import type { SessionResponse } from "@/components/login-gate";

/**
 * The V3 layout's places, in the groups the sidebar draws them in, each with
 * the letter that follows G to go there. One list feeds the sidebar, the
 * keyboard and the jump box, so the three can never disagree.
 */
export interface Place {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Pressed after G. */
  key: string;
  /** The name under the icon when the sidebar is a rail: one short word. */
  short?: string;
  /** Leaves the journal: opened in a tab of its own. */
  external?: boolean;
}
export interface PlaceGroup {
  name: string;
  places: Place[];
}

export function placesFor(session: SessionResponse | undefined): PlaceGroup[] {
  const admin = Boolean(session?.admin);
  const demo = Boolean(session?.demo);
  const groups: PlaceGroup[] = [
    {
      name: "Now",
      places: [
        { href: "/", label: "Today", icon: LayoutDashboard, key: "t" },
        { href: "/journal", label: "Journal", icon: NotebookPen, key: "j" },
        ...(session?.terminal ? [{ href: "/terminal", label: "Terminal", short: "Term", icon: SquareTerminal, key: "x" }] : []),
        // The paper account: pretend money on live prices, for a demo visitor to trade.
        ...(demo ? [{ href: "/paper", label: "Paper", icon: CandlestickChart, key: "p" }] : []),
      ],
    },
    {
      name: "Find",
      places: [...(admin || demo ? [{ href: "/screener", label: "Screener", short: "Screen", icon: Radar, key: "s" }] : []), { href: "/calendar", label: "Calendar", short: "Cal", icon: CalendarDays, key: "c" }],
    },
    ...(admin
      ? [
          {
            name: "Daily round",
            places: [
              { href: "/portfolio", label: "Portfolio", short: "Money", icon: Wallet, key: "m" },
              { href: "/portfolio/vaults", label: "Vaults", icon: Landmark, key: "v" },
              { href: "/portfolio/following", label: "Following", short: "Follow", icon: Users, key: "f" },
              { href: "/calls", label: "Call sheet", short: "Calls", icon: PhoneCall, key: "l" },
            ],
          },
        ]
      : []),
    {
      name: "Review",
      places: [
        { href: "/review", label: "Weekly review", short: "Review", icon: CalendarRange, key: "w" },
        { href: "/stats", label: "Stats", icon: BarChart3, key: "a" },
        { href: "/settings", label: "Settings", short: "Set up", icon: Settings2, key: "," },
      ],
    },
  ];
  return groups.filter((g) => g.places.length > 0);
}

/**
 * The places kept across the top of the page: the ones the day is spent in. The owner's are Today, the Call
 * sheet, the money and the screener; anyone else's are Today, the journal and the stats. Every place is in the
 * sidebar too. The reader can pin, unpin and reorder them (`prefs.top`), kept on this device.
 */
export function mainPlaces(session: SessionResponse | undefined, prefs: NavPrefs = {}): Place[] {
  const all = placesFor(session).flatMap((g) => g.places);
  const want = prefs.top ?? (session?.admin ? ["/", "/calls", "/portfolio", "/screener"] : ["/", "/journal", "/stats"]);
  return [...new Set(want)].map((href) => all.find((p) => p.href === href)).filter((p): p is Place => !!p);
}

/** How the reader arranged the bars: the places pinned across the top in their order, and the sidebar's order. */
export interface NavPrefs {
  top?: string[];
  order?: string[];
}

/** The sidebar's groups with the places in the reader's order; a place they never moved keeps its own spot. */
export function orderedGroups(groups: PlaceGroup[], prefs: NavPrefs = {}): PlaceGroup[] {
  const order = prefs.order;
  if (!order?.length) return groups;
  const rank = (href: string, i: number) => {
    const at = order.indexOf(href);
    return at < 0 ? order.length + i : at;
  };
  return groups.map((g) => ({ ...g, places: g.places.map((p, i) => ({ p, r: rank(p.href, i) })).sort((a, b) => a.r - b.r).map((x) => x.p) }));
}

/** A list with one item moved from one spot to another. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const out = list.slice();
  if (from < 0 || from >= out.length) return out;
  const [x] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(out.length, to)), 0, x);
  return out;
}

/** The top row with a place pinned (added at the end, or at a spot) or unpinned. */
export function pinPlace(top: readonly string[], href: string, on: boolean, at?: number): string[] {
  const rest = top.filter((h) => h !== href);
  if (!on) return rest;
  const out = rest.slice();
  out.splice(at == null ? out.length : Math.max(0, Math.min(out.length, at)), 0, href);
  return out;
}

const NAV_KEY = "edgeline.nav";
export function readNavPrefs(key = NAV_KEY): NavPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "{}");
    return { top: Array.isArray(v.top) ? v.top.filter((x: unknown) => typeof x === "string") : undefined, order: Array.isArray(v.order) ? v.order.filter((x: unknown) => typeof x === "string") : undefined };
  } catch {
    return {};
  }
}
export function writeNavPrefs(p: NavPrefs, key = NAV_KEY): void {
  try {
    localStorage.setItem(key, JSON.stringify(p));
  } catch {
    /* a private window: the arrangement lasts this visit */
  }
}

/** Which place a location belongs to: the longest address that starts it. */
export function activeHref(groups: PlaceGroup[], location: string): string | null {
  if (location === "/continuations") location = "/terminal";
  if (location === "/today" && !groups.some(g => g.places.some(p => p.href === "/today"))) location = "/";
  let best: string | null = null;
  for (const g of groups)
    for (const p of g.places) {
      if (p.external) continue;
      const hit = p.href === "/" ? location === "/" : location === p.href || location.startsWith(`${p.href}/`);
      if (hit && (best == null || p.href.length > best.length)) best = p.href;
    }
  // The old addresses of pages that moved.
  if (!best && (location === "/daily" || location.startsWith("/daily/"))) return "/calendar";
  if (!best && (location === "/dashboard" || location === "/analysis")) return "/stats";
  return best;
}

/** V5 gives the owner one row for charting, discovery and tracking. */
export function focusPlaces(session: SessionResponse | undefined): PlaceGroup[] {
  const groups = placesFor(session);
  if (!session?.admin) return groups;
  const all = groups.flatMap((g) => g.places);
  const primary = all.filter((p) => ["/terminal", "/screener", "/calls"].includes(p.href));
  return [
    {
      name: "Trading",
      places: [
        { href: "/", label: "Home", icon: LayoutDashboard, key: "h" },
        ...primary.map((p) => p.href === "/calls" ? { ...p, href: "/calls/desk" } : p),
        { href: "/calls/accounts", label: "Accounts", short: "Accts", icon: Layers, key: "o" },
        { href: "/calls/pilot", label: "Pilot", icon: CandlestickChart, key: "p" },
        { href: "/calls/propr", label: "Propr", icon: BarChart3, key: "r" },
        { href: "/calls/hyperliquid", label: "Hyperliquid", icon: Droplets, key: "y" },
      ],
    },
    ...groups.map((g) => ({
      ...g,
      places: g.places.filter((p) => !primary.includes(p)).map((p) =>
        p.href === "/" ? { ...p, href: "/today" } : p),
    })).filter((g) => g.places.length),
  ];
}

export function focusPins(groups: PlaceGroup[], prefs: NavPrefs): Place[] {
  const available = groups.flatMap((g) => g.places);
  if (!prefs.top) return groups[0]?.places ?? [];
  return [...new Set(prefs.top)].flatMap((href) => available.filter((p) => p.href === href));
}

/** Only one pin is current, even when both a section and one of its pages are pinned. */
export function activePin(pins: Place[], active: string | null): string | null {
  if (!active) return null;
  return pins.filter(p => p.href === active || (p.href !== "/" && active.startsWith(p.href + "/")))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href ?? null;
}
