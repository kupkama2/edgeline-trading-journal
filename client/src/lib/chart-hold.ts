/** A chart's line while it is held: the scale under it stands still, and it is let go at the price it showed. */

/**
 * The scale's fit, kept as it was while a line is held. The lines are part of what the scale fits, so without this the
 * held one stretches the scale, the same pixel then means a farther price, and that stretches it again.
 */
export function stillWhileHeld<T>(fit: (base: () => T | null) => T | null, held: () => boolean): (base: () => T | null) => T | null {
  let last: T | null = null;
  return (base) => {
    if (!held() || !last) last = fit(base);
    return last;
  };
}

/** What a line let go is set to: the last price it showed, never one read again. Null when it was only clicked. */
export const priceLetGo = (drag: { moved: boolean; price?: number } | null): number | null => (drag?.moved ? drag.price ?? null : null);

/** The pointer's height kept on the price pane, so a held line is never set to a price nobody can see. */
export const insidePane = (y: number, height: number): number => (height > 0 ? Math.min(Math.max(y, 0), height - 1) : y);

/** Whether a line stands where the owner let it go, as near as the venue's rounding of the price leaves it. */
export const putThere = (price: number, letGo: number | null): boolean => letGo != null && Math.abs(price - letGo) <= Math.abs(letGo) * 1e-4;
