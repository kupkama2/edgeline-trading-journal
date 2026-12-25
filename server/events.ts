/**
 * The page told when the record changes, so nobody refreshes by hand.
 *
 * Every write to a person's trades — the form, the tracker, the terminal,
 * the sync — says so here, and every tab that person has open hears it
 * over one long-lived response (server-sent events) and asks for the
 * trades again. Nothing is pushed but the fact of a change: the page reads
 * the data the way it always has. Several writes in a burst are one word.
 *
 * A change to the trades says WHICH trade where the writer knows, so a tab
 * can ask for that one row instead of the whole journal: a tracker moving
 * a stop used to make every open tab download every trade there is. A
 * burst names every trade it touched; a write that cannot name one (an
 * import, a backfill), or a burst too wide to be worth it, names none, and
 * a word with no names means "read it all", as it always did.
 *
 * A tab that loses the connection comes back on its own: the browser does
 * that for a dropped one, the page for a refused one (client/src/lib/event-line.ts).
 * A heartbeat keeps proxies from closing a quiet one.
 */
import type { Response } from "express";

export type ChangeKind = "trades" | "settings" | "screener" | "sigil" | "callsheet" | "callsheetprices";

const listeners = new Map<number, Set<Response>>();
/** Which trade a "trades" word is about: changed, or gone. */
export interface TradeChange {
  id: number;
  gone?: boolean;
}
interface Burst {
  timer: NodeJS.Timeout;
  /** Trades written in the burst, and the ones of them deleted. Null once any write could not name its trade. */
  ids: Set<number> | null;
  gone: Set<number>;
}
const pending = new Map<string, Burst>();
/** Past this many trades in one burst a tab is better off reading the list once. */
export const MAX_NAMED = 12;
const COALESCE_MS = 400;
const HEARTBEAT_MS = 25_000;
/** The most streams one account holds at a time. */
export const MAX_STREAMS = 12;

/** Whether this account holds all the streams it may. */
export const streamsFull = (userId: number): boolean => listening(userId) >= MAX_STREAMS;

/** One tab's stream, kept until it closes. */
export function subscribe(userId: number, res: Response): void {
  /*
   * A person has a handful of tabs. Past that the new stream is declined,
   * with the answer that tells an EventSource to stop asking. Ending the
   * oldest instead made a carousel: it reconnected three seconds later and
   * pushed out the next, and each tab missed whatever was said in its gap.
   */
  if (streamsFull(userId)) {
    res.status(204).end();
    return;
  }
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream");
  // no-transform: the compression layer must leave this alone, or events would sit in its buffer.
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  res.write(`retry: 3000\nevent: hello\ndata: {}\n\n`);
  let set = listeners.get(userId);
  if (!set) listeners.set(userId, (set = new Set()));
  set.add(res);
  const beat = setInterval(() => {
    try {
      res.write(": beat\n\n");
    } catch {
      /* closing */
    }
  }, HEARTBEAT_MS);
  beat.unref?.();
  const drop = () => {
    clearInterval(beat);
    set!.delete(res);
    if (set!.size === 0) listeners.delete(userId);
  };
  res.on("close", drop);
  res.on("error", drop);
}

/** The record changed for this person: every open tab is told, once per burst. */
export function notify(userId: number, kind: ChangeKind, trade?: TradeChange, extra?: () => Record<string, unknown>): void {
  if (!listeners.has(userId)) return;
  const key = `${userId}:${kind}`;
  const open = pending.get(key);
  if (open) {
    // Later writes in the burst add their trade, or take the names away if they have none.
    if (!trade) open.ids = null;
    else if (open.ids) {
      open.ids.add(trade.id);
      if (trade.gone) open.gone.add(trade.id);
      else open.gone.delete(trade.id);
    }
    return;
  }
  const burst: Burst = {
    ids: trade ? new Set([trade.id]) : null,
    gone: new Set(trade?.gone ? [trade.id] : []),
    timer: setTimeout(() => {
      pending.delete(key);
      const set = listeners.get(userId);
      if (!set) return;
      const named = kind === "trades" && burst.ids && burst.ids.size <= MAX_NAMED;
      const data = { ...(named ? { at: Date.now(), ids: Array.from(burst.ids!).filter((id) => !burst.gone.has(id)), gone: Array.from(burst.gone) } : { at: Date.now() }), ...(extra?.() ?? {}) };
      for (const res of Array.from(set)) {
        try {
          res.write(`event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`);
        } catch {
          set.delete(res);
        }
      }
    }, COALESCE_MS),
  };
  burst.timer.unref?.();
  pending.set(key, burst);
}

/** The same word to every tab of every person: the screener's run landed. */
export function notifyAll(kind: ChangeKind, extra?: () => Record<string, unknown>): void {
  for (const userId of Array.from(listeners.keys())) notify(userId, kind, undefined, extra);
}

/** Everyone with a tab open now: who the server's own clocks have a reason to work for. */
export function listeningUsers(): number[] {
  return Array.from(listeners.keys());
}

/** How many tabs are listening, for tests and the status line. */
export function listening(userId: number): number {
  return listeners.get(userId)?.size ?? 0;
}
