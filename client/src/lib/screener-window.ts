/**
 * Which rows of a long table are worth drawing: the ones on screen and a
 * margin each side. The screener's table is some 530 rows of 19 cells, and
 * drawing all of them made every sort, filter and keystroke in the search
 * lay out twenty thousand elements.
 */

/** Tables this short are drawn whole, exactly as before. */
export const WINDOW_OVER = 80;
/** Rows drawn beyond each edge of the screen, so a scroll or a Tab lands on rows already there. */
export const OVERSCAN = 20;
/** The window moves in steps this big: a scroll redraws once per step, not once per row. */
const STEP = 10;

export interface RowWindow {
  from: number;
  to: number;
  /** One row's height as measured on the page; unset until it has been. */
  rowH?: number;
}

/**
 * The rows to draw. `top` is where the first row would start, in pixels from
 * the top of the screen (negative once scrolled past), `viewH` the screen's
 * height and `rowH` one row's.
 */
export function rowWindow(count: number, rowH: number, top: number, viewH: number): RowWindow {
  if (count <= WINDOW_OVER || !(rowH > 0)) return { from: 0, to: count };
  const first = Math.floor(-top / rowH);
  const last = Math.ceil((viewH - top) / rowH);
  const from = Math.max(0, Math.min(count, Math.floor((first - OVERSCAN) / STEP) * STEP));
  const to = Math.max(from, Math.min(count, Math.ceil((last + OVERSCAN) / STEP) * STEP));
  // Scrolled far past either end (the table off screen): the nearest rows, never none.
  if (to === from) return from === 0 ? { from: 0, to: Math.min(count, STEP) } : { from: Math.max(0, count - STEP), to: count };
  return { from, to };
}

/**
 * For each column, the index of the row whose cell is widest, by `widths`
 * (a row's cell widths, in characters). Those rows are drawn out of sight so
 * the columns keep the width the whole table would give them, whichever rows
 * are on screen. `keep` is how many of a column's widest to take (one unless
 * said): for a column in a font whose letters differ in width, where the
 * count of characters is only near the truth.
 */
export function widestRows<T>(rows: T[], widths: (row: T) => number[], keep: number[] = []): number[] {
  // Per column, its widest so far, widest first: [width, row].
  const best: [number, number][][] = [];
  rows.forEach((r, i) => {
    widths(r).forEach((w, c) => {
      const top = (best[c] ??= []);
      const k = keep[c] ?? 1;
      if (top.length >= k && w <= top[top.length - 1][0]) return;
      top.push([w, i]);
      // Stable: of two as wide, the earlier row stays ahead.
      top.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
      if (top.length > k) top.pop();
    });
  });
  return Array.from(new Set(best.flatMap((top) => top.map(([, i]) => i)))).sort((a, b) => a - b);
}
