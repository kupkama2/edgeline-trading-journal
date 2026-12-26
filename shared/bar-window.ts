/**
 * Which bars of a long, sideways-scrolling strip to draw: the ones in view and a screen's worth to each side.
 *
 * The edges move in steps, not with every pixel scrolled, so scrolling redraws a few times a screen rather than on
 * every frame. Before the strip has been measured (no width yet) it is the first bars, enough for any screen.
 */
export interface BarWindow {
  /** The first bar drawn. */
  from: number;
  /** One past the last bar drawn. */
  to: number;
}

/** Bars drawn before anything is measured: a wide screen of ten-pixel bars, and the margin. */
const UNMEASURED = 400;
/** The edges land on multiples of this many bars, and the bars are drawn in groups of it. */
export const STEP = 25;

export function barWindow(count: number, scrollLeft: number, viewWidth: number, barWidth: number): BarWindow {
  if (!(count > 0)) return { from: 0, to: 0 };
  if (!(viewWidth > 0) || !(barWidth > 0) || !Number.isFinite(scrollLeft)) return { from: 0, to: Math.min(count, UNMEASURED) };
  // The first bar in view, to the step below it: the window moves when that does, and not between.
  const first = Math.floor(Math.max(0, scrollLeft) / barWidth / STEP) * STEP;
  const shown = Math.ceil(viewWidth / barWidth) + 1;
  // A screen's worth beyond each edge: a flick of the scrollbar, or Tab to the next bar, lands on bars already there.
  const margin = Math.max(STEP, shown);
  // Whole groups, so a move of the window fills one group and empties another.
  const from = Math.max(0, Math.floor((first - margin) / STEP) * STEP);
  const to = Math.min(count, Math.ceil((first + STEP + shown + margin) / STEP) * STEP);
  // Scrolled past the end (the list got shorter under it): the last screens, not nothing.
  return from >= to ? { from: Math.max(0, count - shown - margin), to: count } : { from, to };
}

/**
 * The bars to draw, by their place in the strip, in order: the window, the bar that has keyboard focus with the one
 * before and after it, and the first and the last bar of all.
 *
 * A bar that has focus must not be taken away when it scrolls out of view, or focus falls to the page and the ring
 * and Enter are lost. Its neighbours are there so Tab and Shift+Tab step to the next trade, and the two ends so
 * Tab into the chart starts at the first trade and Shift+Tab at the last, as when every bar was drawn.
 */
export function barsDrawn(count: number, win: BarWindow, focus: number | null): number[] {
  if (!(count > 0)) return [];
  const from = Math.max(0, Math.min(win.from, count));
  const to = Math.max(from, Math.min(win.to, count));
  const extra = [0, count - 1];
  if (focus != null && Number.isInteger(focus) && focus >= 0 && focus < count) extra.push(focus - 1, focus, focus + 1);
  const outside = [...new Set(extra)].filter((i) => i >= 0 && i < count && (i < from || i >= to)).sort((a, b) => a - b);
  const drawn: number[] = outside.filter((i) => i < from);
  for (let i = from; i < to; i++) drawn.push(i);
  for (const i of outside) if (i >= to) drawn.push(i);
  return drawn;
}

/** The same bars, in fixed groups of STEP by their place in the strip: every group of the strip, most of them empty. */
export function barsInGroups(count: number, win: BarWindow, focus: number | null): number[][] {
  const groups: number[][] = Array.from({ length: Math.ceil(Math.max(0, count) / STEP) }, () => []);
  for (const i of barsDrawn(count, win, focus)) groups[Math.floor(i / STEP)].push(i);
  return groups;
}
