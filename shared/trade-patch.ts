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

/**
 * The list with the server's replays written onto the trades they are of (server/placement.ts): the one field the
 * replay changes, so the page need not read a trade again, let alone the journal. The rows keep their places. A trade
 * the list does not hold is left out, and a list nothing was written to is returned as it came.
 */
export function withReplays<T extends { id: number; replay?: string | null }>(list: T[], replays: { id: number; replay: string }[]): T[] {
  const by = new Map(replays.map((r) => [r.id, r.replay]));
  let changed = false;
  const next = list.map((t) => {
    const replay = by.get(t.id);
    if (replay === undefined || t.replay === replay) return t;
    changed = true;
    return { ...t, replay };
  });
  return changed ? next : list;
}

/** What a sweep's answer carried as replays, or null when it carried none that can be used (an older server, a broken answer). */
export function readReplays(answer: unknown): { id: number; replay: string }[] | null {
  const xs = (answer as { replays?: unknown } | null)?.replays;
  if (!Array.isArray(xs)) return null;
  const ok = xs.every((x) => x && typeof x.id === "number" && Number.isInteger(x.id) && x.id > 0 && typeof x.replay === "string" && x.replay.length > 0);
  return ok ? (xs as { id: number; replay: string }[]) : null;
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
