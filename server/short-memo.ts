/**
 * An answer kept for a few seconds and shared by everyone who asks in that
 * time: several tabs polling the same thing cost one read, and callers who
 * arrive while a read is under way wait for it instead of starting their own.
 *
 * `forget` is for the moment the answer is known to have changed. A read that
 * was already under way then is still handed to whoever was waiting on it,
 * but it is not kept and nobody new joins it: it may have been taken before
 * the change.
 */
export interface ShortMemo<T> {
  /** `ttlMs` here is for an answer that keeps longer or shorter than the memo's own. */
  get(key: string, read: () => Promise<T>, ttlMs?: number): Promise<T>;
  forget(key: string): void;
  size(): number;
}

export function shortMemo<T>(opts: { ttlMs: number; max: number; now?: () => number }): ShortMemo<T> {
  const now = opts.now ?? Date.now;
  const kept = new Map<string, { until: number; value: T }>();
  const inFlight = new Map<string, Promise<T>>();
  return {
    get(key, read, ttlMs = opts.ttlMs) {
      const hit = kept.get(key);
      if (hit && now() < hit.until) return Promise.resolve(hit.value);
      const waiting = inFlight.get(key);
      if (waiting) return waiting;
      const p: Promise<T> = (async () => read())()
        .then((value) => {
          // Forgotten (or replaced) while it was being read: answered, not kept.
          if (inFlight.get(key) !== p) return value;
          kept.delete(key);
          kept.set(key, { until: now() + ttlMs, value });
          while (kept.size > opts.max) {
            const oldest = kept.keys().next().value;
            if (oldest == null) break;
            kept.delete(oldest);
          }
          return value;
        })
        .finally(() => {
          if (inFlight.get(key) === p) inFlight.delete(key);
        });
      inFlight.set(key, p);
      return p;
    },
    forget(key) {
      kept.delete(key);
      inFlight.delete(key);
    },
    size: () => kept.size,
  };
}
