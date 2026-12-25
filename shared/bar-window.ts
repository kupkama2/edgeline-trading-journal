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
/** The edges land on multiples of this many bars. */
const STEP = 25;

export function barWindow(count: number, scrollLeft: number, viewWidth: number, barWidth: number): BarWindow {
  if (!(count > 0)) return { from: 0, to: 0 };
  if (!(viewWidth > 0) || !(barWidth > 0) || !Number.isFinite(scrollLeft)) return { from: 0, to: Math.min(count, UNMEASURED) };
  // The first bar in view, to the step below it: the window moves when that does, and not between.
  const first = Math.floor(Math.max(0, scrollLeft) / barWidth / STEP) * STEP;
  const shown = Math.ceil(viewWidth / barWidth) + 1;
  // A screen's worth beyond each edge: a flick of the scrollbar, or Tab to the next bar, lands on bars already there.
  const margin = Math.max(STEP, shown);
  const from = Math.max(0, first - margin);
  const to = Math.min(count, first + STEP + shown + margin);
  // Scrolled past the end (the list got shorter under it): the last screens, not nothing.
  return from >= to ? { from: Math.max(0, count - shown - margin), to: count } : { from, to };
}
