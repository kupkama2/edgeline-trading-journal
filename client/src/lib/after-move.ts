/**
 * Work that waits for the chart to stop moving. While it is panned or zoomed only the candles need each frame;
 * what dresses them (fib styling, the visible-range profile, axis labels) is done once, when the move has paused.
 */
export function afterMove(run: () => void, ms = 120) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let idle = 0;
  let last = 0;
  const idleRun = () => {
    idle = 0;
    // A wheel turned again while this waited: the hand is still on the chart, so the frame stays with the candles.
    if (chartMoving(ms)) return arm();
    run();
  };
  const fire = () => {
    timer = null;
    if (chartMoving(ms)) return arm();
    // Done in a gap between frames, so a move that starts again at once is not held up by it.
    if (typeof requestIdleCallback === "function") idle = requestIdleCallback(idleRun, { timeout: 250 });
    else run();
  };
  function arm() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(fire, ms);
  }
  return {
    /** The chart moved: run once it has been still for `ms`. */
    moved() {
      last = Date.now();
      if (idle) {
        cancelIdleCallback(idle);
        idle = 0;
      }
      arm();
    },
    /** Whether a move is still under way (its run is yet to come). */
    moving: () => (timer != null || idle !== 0) && Date.now() - last < ms * 2,
    stop() {
      if (timer) clearTimeout(timer);
      if (idle) cancelIdleCallback(idle);
      timer = null;
      idle = 0;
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
