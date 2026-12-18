/**
 * The walkthrough: a short sequence of stops across the demo's pages, each
 * one a real element on the real page with a line beside it saying what it is.
 *
 * This file is the part with no page in it: the list of stops, moving between
 * them, where the line goes beside the element, and what the browser is asked
 * to remember. components/walkthrough.tsx draws it.
 */
export interface TourStep {
  id: string;
  /** The page it is on, as the router names it. "/" is the journal. */
  route: string;
  /** The element: the value of its data-tour attribute. */
  target: string;
  title: string;
  /** One sentence. */
  text: string;
}

/**
 * Only pages a demo visitor can open. To add a stop: one entry here, in the
 * order it is shown, and a data-tour attribute of the same name on the element.
 */
export const TOUR_STEPS: readonly TourStep[] = [
  { id: "figures", route: "/", target: "journal-figures", title: "The score", text: "Net R, win rate and R per trade, over the equity curve." },
  { id: "trades", route: "/", target: "journal-day", title: "Trades log themselves", text: "Fills come in from the venue and are grouped into trades, each measured in R." },
  { id: "answer", route: "/stats", target: "stats-answer", title: "The answer first", text: "What makes money, what costs it, and the trades that prove it." },
  { id: "excursion", route: "/stats", target: "stats-excursion", title: "MAE and MFE", text: "How far each trade went against you and for you before it closed." },
  { id: "management", route: "/stats", target: "stats-management", title: "Management vs none", text: "Each closed trade replayed hands-off on its plan: the gap is what your management is worth." },
  { id: "calendar", route: "/calendar", target: "calendar", title: "Calendar", text: "Every day by its result, with that day's trades and note." },
  { id: "review", route: "/review", target: "review-progress", title: "Weekly review", text: "One question per trade, and a count of what is left." },
  { id: "screener", route: "/screener", target: "screener-chart", title: "Screener", text: "Every Hyperliquid market ranked by strength against its benchmark." },
  { id: "paper", route: "/paper", target: "paper-ticket", title: "Try it", text: "A paper account on live prices: set a stop, pick your risk, place the trade." },
  // A stop for a new page goes here: { id, route, target, title, text }.
];

export type Dir = 1 | -1;

/** One stop on or back, never past either end. */
export const move = (index: number, dir: Dir, count: number): number => Math.max(0, Math.min(count - 1, index + dir));

/** Whether Next on this stop ends the walkthrough. */
export const isLast = (index: number, count: number): boolean => index >= count - 1;

/**
 * A stop whose element never appeared is passed over: the next one the same
 * way that is not known to be missing, or failing that the nearest the other
 * way. Null when there is nowhere left to stand.
 */
export function skip(index: number, dir: Dir, count: number, missing: ReadonlySet<number>): number | null {
  for (const d of [dir, -dir]) {
    for (let i = index + d; i >= 0 && i < count; i += d) if (!missing.has(i)) return i;
  }
  return null;
}

/** Where to start: the stop that was open when it was last left, or the first. */
export function resume(steps: readonly TourStep[], savedId: string | null | undefined): number {
  const i = savedId ? steps.findIndex((s) => s.id === savedId) : -1;
  return i < 0 ? 0 : i;
}

/** "3/8" */
export const countLabel = (index: number, count: number): string => `${index + 1}/${count}`;

/** Whether an address asks for the walkthrough: ?tour=1 before the hash. */
export const asksForTour = (search: string): boolean => new URLSearchParams(search).get("tour") === "1";

/** The address without the flag, so a reload does not start it again. */
export function withoutTourFlag(pathname: string, search: string, hash: string): string {
  const q = new URLSearchParams(search);
  q.delete("tour");
  const rest = q.toString();
  return `${pathname}${rest ? `?${rest}` : ""}${hash}`;
}

/* ------------------------------ geometry ------------------------------- */

export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}
export interface Size {
  width: number;
  height: number;
}

/** The lit area: the element's box with a little air, cut to what is on screen. */
export function cutout(rect: Box, view: Size, pad = 6): Box {
  const top = Math.max(0, rect.top - pad);
  const left = Math.max(0, rect.left - pad);
  const bottom = Math.min(view.height, rect.top + rect.height + pad);
  const right = Math.min(view.width, rect.left + rect.width + pad);
  return { top, left, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/**
 * Where the caption goes: under the lit area when it fits, over it when that
 * fits, and otherwise inside its lower edge (an element taller than the
 * screen leaves no room outside). Always wholly on screen.
 */
export function placeCaption(hole: Box, card: Size, view: Size, gap = 10, margin = 8): { top: number; left: number; side: "below" | "above" | "inside" } {
  const below = hole.top + hole.height + gap;
  const above = hole.top - gap - card.height;
  const side = below + card.height + margin <= view.height ? "below" : above >= margin ? "above" : "inside";
  const top = side === "below" ? below : side === "above" ? above : view.height - card.height - margin;
  const left = Math.max(margin, Math.min(hole.left, view.width - card.width - margin));
  return { top: Math.max(margin, top), left, side };
}

/* ------------------------------- memory -------------------------------- */

const SEEN_KEY = "edgeline.tour.seen";
const AT_KEY = "edgeline.tour.at";
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** What the browser remembers of the walkthrough. A browser that keeps nothing still gets one: it only forgets. */
export function tourMemory(store: () => Store | null | undefined) {
  const read = (k: string): string | null => {
    try {
      return store()?.getItem(k) ?? null;
    } catch {
      return null;
    }
  };
  const write = (k: string, v: string | null) => {
    try {
      if (v == null) store()?.removeItem(k);
      else store()?.setItem(k, v);
    } catch {
      /* not remembered */
    }
  };
  return {
    seen: () => read(SEEN_KEY) === "1",
    /** Closed or finished: it does not open on its own again. */
    markSeen: () => write(SEEN_KEY, "1"),
    at: () => read(AT_KEY),
    setAt: (id: string | null) => write(AT_KEY, id),
  };
}
