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
