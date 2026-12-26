/**
 * Collects items that arrive faster than the screen is drawn and hands them over together, once per frame.
 *
 * `schedule` asks for the next frame and returns how to call that off. Every item reaches `apply`, in the
 * order it was added, exactly once: at the frame, or sooner on `flush()`. `cancel()` drops what is waiting.
 */
export function frameBatch<T>(apply: (items: T[]) => void, schedule: (run: () => void) => () => void = nextFrame) {
  let waiting: T[] = [];
  let unschedule: (() => void) | null = null;
  const flush = () => {
    unschedule?.();
    unschedule = null;
    if (!waiting.length) return;
    const items = waiting;
    waiting = [];
    apply(items);
  };
  return {
    add(item: T) {
      waiting.push(item);
      unschedule ??= schedule(flush);
    },
    flush,
    cancel() {
      unschedule?.();
      unschedule = null;
      waiting = [];
    },
  };
}

/**
 * The next animation frame, or a quarter of a second, whichever comes first: a tab in the background gets no
 * animation frames, and what was added there must still arrive.
 */
export function nextFrame(run: () => void): () => void {
  let done = false;
  const once = () => {
    if (done) return;
    stop();
    run();
  };
  const frame = requestAnimationFrame(once);
  const timer = setTimeout(once, 250);
  const stop = () => {
    done = true;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
  return stop;
}
