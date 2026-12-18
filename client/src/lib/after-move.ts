/**
 * Work that waits for the chart to stop moving. While it is panned or zoomed only the candles need each frame;
 * what dresses them (fib styling, the visible-range profile, axis labels) is done once, when the move has paused.
 */
export function afterMove(run: () => void, ms = 120) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = 0;
  return {
    /** The chart moved: run once it has been still for `ms`. */
    moved() {
      last = Date.now();
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        run();
      }, ms);
    },
    /** Whether a move is still under way (its run is yet to come). */
    moving: () => timer != null && Date.now() - last < ms * 2,
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

/*
 * One clock for "a chart is being moved right now" (dragged, wheeled, pinched), touched by every chart on the page.
 * While it runs, what is not the move itself waits: live ticks are held (lib/terminal.ts) so a frame is spent on the
 * candles under the hand and nothing else.
 */
let movedAt = 0;
export const chartMoved = () => {
  movedAt = performance.now();
};
export const chartMoving = (within = 180) => performance.now() - movedAt < within;

/**
 * At most once a frame, however often it is asked for: a fast mouse reports a move many times between two frames,
 * and what is drawn over the chart is only seen once in each.
 */
export function oncePerFrame(run: () => void) {
  let raf = 0;
  return {
    ask() {
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          run();
        });
    },
    stop() {
      cancelAnimationFrame(raf);
      raf = 0;
    },
  };
}
