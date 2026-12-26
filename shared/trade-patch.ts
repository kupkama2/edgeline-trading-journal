/**
 * One trade put into the journal's list, in place of reading the list again.
 *
 * The server says which trade a change was about (server/events.ts). The
 * page asks for that one row and this puts it where it belongs: over the
 * row it replaces, or in at its place by entry time when it is new or its
 * entry moved, or out when it is gone. The list is the journal's, newest
 * entry first, and holds no paper trades, so a row that is paper is treated
 * as gone: the journal never had it.
 *
 * Pure, and it never guesses: what it cannot place it is not asked to. The
 * caller reads the whole list instead whenever the row could not be fetched
 * or the list moved underneath it.
 */
import { replayPlan } from "./placement";

export interface Listed {
  id: number;
  entryTime: string;
  paper?: boolean | null;
}

/** The list with one trade replaced, inserted or removed. `row` null means the trade is gone. */
export function patchTradeList<T extends Listed>(list: T[], id: number, row: T | null): T[] {
  const at = list.findIndex((t) => t.id === id);
  if (!row || row.paper) return at < 0 ? list : [...list.slice(0, at), ...list.slice(at + 1)];
  // Same place when the entry has not moved: the common case, a stop moved or a fill added.
  if (at >= 0 && list[at].entryTime === row.entryTime) return [...list.slice(0, at), row, ...list.slice(at + 1)];
  const rest = at < 0 ? list : [...list.slice(0, at), ...list.slice(at + 1)];
  // Newest entry first; ahead of any it ties with, as the newest row written.
  let i = 0;
  while (i < rest.length && rest[i].entryTime > row.entryTime) i++;
  return [...rest.slice(0, i), row, ...rest.slice(i)];
}

/** One replay a sweep wrote: the trade, what is now on it, and the plan it was worked out from (shared/placement.ts replayPlan). */
export interface Replayed {
  id: number;
  replay: string;
  plan: string;
}

type Row = { id: number; replay?: string | null } & Parameters<typeof replayPlan>[0];

/**
 * The list with the server's replays written onto the trades they are of (server/placement.ts): the one field the
 * replay changes, so the page need not read a trade again, let alone the journal. The rows keep their places. A trade
 * the list does not hold is left out, and a list nothing was written to is returned as it came.
 *
 * A replay goes only onto a row that still has the plan it was made from. A page may hold replays for a while before
 * putting them on; a stop moved meanwhile has cleared the replay on the server, and the old one must not come back
 * over the new row.
 */
export function withReplays<T extends Row>(list: T[], replays: Replayed[]): T[] {
  const by = new Map(replays.map((r) => [r.id, r]));
  let changed = false;
  const next = list.map((t) => {
    const r = by.get(t.id);
    if (!r || t.replay === r.replay || replayPlan(t) !== r.plan) return t;
    changed = true;
    return { ...t, replay: r.replay };
  });
  return changed ? next : list;
}

/**
 * What a page does with replays it has in hand: the list to show in place of the one it holds, or null when the
 * whole list is to be read instead, as every replay used to end in. Null whenever there is doubt: no list yet; one
 * being read right now, which may have left the server before the replays were written; or a trade whose plan is no
 * longer the one its replay was made from, which the server will have to replay again.
 */
export function placeReplays<T extends Row>(list: T[] | undefined, reading: boolean, replays: Replayed[]): T[] | null {
  if (!list || reading) return null;
  const by = new Map(replays.map((r) => [r.id, r.plan]));
  if (list.some((t) => by.has(t.id) && by.get(t.id) !== replayPlan(t))) return null;
  return withReplays(list, replays);
}

/** What a sweep's answer carried as replays, or null when it carried none that can be used (an older server, a broken answer). */
export function readReplays(answer: unknown): Replayed[] | null {
  const xs = (answer as { replays?: unknown } | null)?.replays;
  if (!Array.isArray(xs)) return null;
  const ok = xs.every((x) => x && typeof x.id === "number" && Number.isInteger(x.id) && x.id > 0 && typeof x.replay === "string" && x.replay.length > 0 && typeof x.plan === "string" && x.plan.length > 0);
  return ok ? (xs as Replayed[]) : null;
}

/** Replays held before they are put on the list: this many, or this long, whichever comes first. */
export const HOLD_REPLAYS = 40;
export const HOLD_MS = 20_000;

/**
 * The replays a page holds between a sweep's answers and its list (client/src/components/placement-card.tsx).
 *
 * Put on the list after every answer, a journal with thousands to replay had every card on the page worked out again
 * every few seconds. So they are held, and put on together: once there are HOLD_REPLAYS of them, or the oldest has
 * waited HOLD_MS, or the server has no more to do, or the page asks (it is being left). `put` takes them to the
 * list; `readWhole` reads the list again, for an answer that does not say what it wrote.
 *
 * Others replay the same trades: the server's own clock (server/chart-warm.ts) and a second tab. What they wrote is in
 * no answer to this page. So when the server says nothing is left and the page still counts trades waiting, the whole
 * list is read, once for each such trade: one that still waits after that read is not read for again.
 */
export function replayHold(put: (replays: Replayed[]) => void, readWhole: () => void, now: () => number = Date.now) {
  let held: Replayed[] = [];
  let since = 0;
  /** The trades the page still counts as waiting, and those the whole list has already been read for. */
  let waiting: number[] = [];
  const readFor = new Set<number>();
  /** Waiting on the page, not held, and not yet read for: replayed by somebody else, or not at all. */
  const unknown = () => {
    const have = new Set(held.map((r) => r.id));
    return waiting.filter((id) => !have.has(id) && !readFor.has(id));
  };
  const flush = () => {
    const got = held;
    held = [];
    if (got.length) put(got);
  };
  return {
    /** The trades the page shows, each time they change. One seen with its replay on may be read for again, should it lose it. */
    list(rows: { id: number; replay?: string | null }[]): void {
      waiting = rows.filter((t) => !t.replay).map((t) => t.id);
      for (const t of rows) if (t.replay) readFor.delete(t.id);
    },
    /**
     * A sweep's answer. True when the next few are to be asked for whether or not the page's list changed: more is left
     * to do, though what was just put on may all belong to trades the page does not show.
     */
    take(answer: unknown): boolean {
      const a = answer as { done?: number; pending?: number } | null;
      if (!a?.done) {
        const missed = a?.done === 0 && a.pending === 0 ? unknown() : [];
        if (!missed.length) return flush(), false;
        for (const id of missed) readFor.add(id);
        // It brings what is held too.
        held = [];
        readWhole();
        return false;
      }
      const replays = readReplays(a);
      if (!replays) {
        // The whole read that follows was asked for after everything held was written: it brings those too.
        held = [];
        readWhole();
        return false;
      }
      if (!held.length) since = now();
      held.push(...replays);
      const left = (a.pending ?? 0) > 0;
      if (left && held.length < HOLD_REPLAYS && now() - since < HOLD_MS) return true;
      const more = left || unknown().length > 0;
      flush();
      return more;
    },
    flush,
    /** Whether a trade's replay is held: done on the server, not yet on the list. */
    has: (id: number) => held.some((r) => r.id === id),
    get size() {
      return held.length;
    },
  };
}

/** What a "trades" word carried: the trades to read again and the ones gone, or null when it named none and the list is to be read whole. */
export function readTradesWord(data: string | null | undefined): { ids: number[]; gone: number[] } | null {
  try {
    const j = JSON.parse(data ?? "") as { ids?: unknown; gone?: unknown };
    if (!Array.isArray(j.ids) || !Array.isArray(j.gone)) return null;
    const whole = (xs: unknown[]) => xs.every((x) => typeof x === "number" && Number.isInteger(x) && x > 0);
    if (!whole(j.ids) || !whole(j.gone)) return null;
    return { ids: j.ids as number[], gone: j.gone as number[] };
  } catch {
    return null;
  }
}
