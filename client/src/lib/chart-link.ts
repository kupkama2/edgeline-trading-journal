/**
 * Charts linked as on TradingView: the time under the pointer on one chart is shown on the others of its group.
 * The charts can be of different markets and timeframes, so each shows the bar that holds that time.
 */

export type LinkMember = { show: (time: number | null) => void };

const groups = new Map<string, Set<LinkMember>>();

/** Join a group; the returned function leaves it. */
export function joinLink(group: string, m: LinkMember): () => void {
  let set = groups.get(group);
  if (!set) groups.set(group, (set = new Set()));
  set.add(m);
  return () => {
    set!.delete(m);
    if (!set!.size) groups.delete(group);
  };
}

/** The pointer on `from` is at `time` (seconds), or left it (null): every other chart of the group follows. */
export function sendLink(group: string, from: LinkMember, time: number | null): void {
  const set = groups.get(group);
  if (!set) return;
  for (const m of Array.from(set)) if (m !== from) m.show(time);
}

/**
 * The bar that holds `time`: the last one that opened at or before it, in bars sorted by time. -1 before the
 * first, and also past the last by more than one bar (the chart has nothing there).
 */
export function barAt(times: readonly number[], time: number): number {
  const n = times.length;
  if (!n || time < times[0]) return -1;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= time) lo = mid;
    else hi = mid - 1;
  }
  if (lo === n - 1 && n >= 2 && time - times[n - 1] > times[n - 1] - times[n - 2]) return -1;
  return lo;
}
