import { describe, expect, it } from "vitest";
import { patchTradeList, readTradesWord } from "../shared/trade-patch";

/**
 * One trade put into the journal's list instead of the list being read
 * again. The list is newest entry first and holds no paper trades; what is
 * checked is that a row lands where a fresh read of the list would have it.
 */
const row = (id: number, entryTime: string, extra: Record<string, unknown> = {}) => ({ id, entryTime, paper: false, ...extra });
const list = [row(3, "2026-11-03T10:00:00.000Z"), row(2, "2026-11-02T10:00:00.000Z"), row(1, "2026-11-01T10:00:00.000Z")];
const ids = (xs: { id: number }[]) => xs.map((x) => x.id);

describe("one trade into the list", () => {
  it("replaces a row in place when its entry has not moved, and leaves the list it was given alone", () => {
    const next = patchTradeList(list, 2, row(2, "2026-11-02T10:00:00.000Z", { exitPrice: 5 }));
    expect(ids(next)).toEqual([3, 2, 1]);
    expect((next[1] as any).exitPrice).toBe(5);
    expect(next).not.toBe(list);
    expect((list[1] as any).exitPrice).toBeUndefined();
  });

  it("puts a new trade in at its place by entry time: first, in the middle, last", () => {
    expect(ids(patchTradeList(list, 9, row(9, "2026-11-04T00:00:00.000Z")))).toEqual([9, 3, 2, 1]);
    expect(ids(patchTradeList(list, 9, row(9, "2026-11-02T12:00:00.000Z")))).toEqual([3, 9, 2, 1]);
    expect(ids(patchTradeList(list, 9, row(9, "2026-10-01T00:00:00.000Z")))).toEqual([3, 2, 1, 9]);
    expect(ids(patchTradeList([], 9, row(9, "2026-10-01T00:00:00.000Z")))).toEqual([9]);
  });

  it("moves a trade whose entry time changed, without leaving the old row behind", () => {
    const next = patchTradeList(list, 1, row(1, "2026-11-05T10:00:00.000Z"));
    expect(ids(next)).toEqual([1, 3, 2]);
  });

  it("takes a trade out when it is gone, and does nothing when it was never there", () => {
    expect(ids(patchTradeList(list, 2, null))).toEqual([3, 1]);
    expect(patchTradeList(list, 42, null)).toBe(list);
  });

  it("treats a paper trade as not in the journal: out if it was there, never in", () => {
    expect(ids(patchTradeList(list, 2, row(2, "2026-11-02T10:00:00.000Z", { paper: true })))).toEqual([3, 1]);
    expect(patchTradeList(list, 9, row(9, "2026-11-04T00:00:00.000Z", { paper: true }))).toBe(list);
  });

  it("agrees with sorting the whole list again, for any order of changes", () => {
    let mine = list.slice();
    const truth = new Map(list.map((t) => [t.id, t]));
    const steps: [number, string | null][] = [[5, "2026-11-02T10:00:00.500Z"], [2, null], [1, "2026-11-09T00:00:00.000Z"], [7, "2026-10-20T00:00:00.000Z"], [5, "2026-10-25T00:00:00.000Z"], [3, null], [7, null]];
    for (const [id, when] of steps) {
      const next = when ? row(id, when) : null;
      mine = patchTradeList(mine, id, next);
      if (next) truth.set(id, next);
      else truth.delete(id);
      const sorted = Array.from(truth.values()).sort((a, b) => (a.entryTime < b.entryTime ? 1 : a.entryTime > b.entryTime ? -1 : 0));
      expect(ids(mine)).toEqual(ids(sorted));
    }
  });
});

describe("what a trades word carries", () => {
  it("names the trades to read again and the ones gone", () => {
    expect(readTradesWord('{"at":1,"ids":[4,5],"gone":[6]}')).toEqual({ ids: [4, 5], gone: [6] });
    expect(readTradesWord('{"at":1,"ids":[],"gone":[6]}')).toEqual({ ids: [], gone: [6] });
  });

  it("is read as 'the whole list' when it names none, or is anything but what was expected", () => {
    expect(readTradesWord('{"at":1}')).toBeNull();
    expect(readTradesWord("")).toBeNull();
    expect(readTradesWord(null)).toBeNull();
    expect(readTradesWord("not json")).toBeNull();
    expect(readTradesWord('{"ids":[1],"gone":"x"}')).toBeNull();
    expect(readTradesWord('{"ids":[1.5],"gone":[]}')).toBeNull();
    expect(readTradesWord('{"ids":["1"],"gone":[]}')).toBeNull();
    expect(readTradesWord('{"ids":[-1],"gone":[]}')).toBeNull();
  });
});

describe("what the server says about a burst of writes", () => {
  /** A tab's stream, collecting the data of each "trades" word. */
  const tab = () => {
    const words: any[] = [];
    const res: any = {
      status: () => res,
      setHeader: () => {},
      flushHeaders: () => {},
      on: () => {},
      end: () => {},
      write: (chunk: string) => {
        const m = /^event: trades\ndata: (.*)\n\n$/.exec(chunk);
        if (m) words.push(JSON.parse(m[1]));
        return true;
      },
    };
    return { res, words };
  };
  const settle = () => new Promise((r) => setTimeout(r, 550));

  it("names every trade the burst touched once, with the deleted ones apart", async () => {
    const { subscribe, notify } = await import("../server/events");
    const t = tab();
    subscribe(9001, t.res);
    notify(9001, "trades", { id: 5 });
    notify(9001, "trades", { id: 6 });
    notify(9001, "trades", { id: 5 });
    notify(9001, "trades", { id: 7, gone: true });
    await settle();
    expect(t.words).toHaveLength(1);
    expect(t.words[0].ids.sort()).toEqual([5, 6]);
    expect(t.words[0].gone).toEqual([7]);
  });

  it("a trade written and then deleted in one burst is gone; deleted and then written again is there", async () => {
    const { subscribe, notify } = await import("../server/events");
    const t = tab();
    subscribe(9002, t.res);
    notify(9002, "trades", { id: 5 });
    notify(9002, "trades", { id: 5, gone: true });
    notify(9002, "trades", { id: 8, gone: true });
    notify(9002, "trades", { id: 8 });
    await settle();
    expect(t.words[0]).toMatchObject({ ids: [8], gone: [5] });
  });

  it("names none when any write in the burst could not, or when the burst is too wide", async () => {
    const { subscribe, notify, MAX_NAMED } = await import("../server/events");
    const a = tab();
    subscribe(9003, a.res);
    notify(9003, "trades", { id: 5 });
    notify(9003, "trades");
    notify(9003, "trades", { id: 6 });
    await settle();
    expect(a.words).toHaveLength(1);
    expect(a.words[0].ids).toBeUndefined();
    expect(readTradesWord(JSON.stringify(a.words[0]))).toBeNull();

    const b = tab();
    subscribe(9004, b.res);
    for (let id = 1; id <= MAX_NAMED + 1; id++) notify(9004, "trades", { id });
    await settle();
    expect(b.words[0].ids).toBeUndefined();

    // A word that opens with no name stays nameless whatever follows.
    const c = tab();
    subscribe(9005, c.res);
    notify(9005, "trades");
    notify(9005, "trades", { id: 6 });
    await settle();
    expect(c.words[0].ids).toBeUndefined();
  });
});
