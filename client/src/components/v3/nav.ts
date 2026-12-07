import { BarChart3, CalendarDays, CalendarRange, Landmark, LayoutDashboard, NotebookPen, PhoneCall, Radar, Settings2, SquareTerminal, Users, Wallet, type LucideIcon } from "lucide-react";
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
 * The places kept across the top of the page: the three the day is spent in. The owner's are Today, the Call
 * sheet and the money; anyone else's are Today, the journal and the stats. Every other place is in the sidebar.
 */
export function mainPlaces(session: SessionResponse | undefined): Place[] {
  const all = placesFor(session).flatMap((g) => g.places);
  const want = session?.admin ? ["/", "/calls", "/portfolio"] : ["/", "/journal", "/stats"];
  return want.map((href) => all.find((p) => p.href === href)).filter((p): p is Place => !!p);
}

/** Which place a location belongs to: the longest address that starts it. */
export function activeHref(groups: PlaceGroup[], location: string): string | null {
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
