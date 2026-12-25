import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readReplays, withReplays } from "../shared/trade-patch";

/**
 * A replay goes onto the list the page holds, in place of the journal being read again.
 *
 * The Stats page asks the server to replay a few trades at a time. Each answer used to end in the whole list being
 * downloaded for the one field that changed. The answer now says what was written, and these hold it to that: what
 * the server says it wrote is what the list then holds, and putting it onto a page's list gives the list a fresh read
 * would have given.
 */
describe("replays put onto a list", () => {
  const list = [
    { id: 5, entryTime: "2026-03-05", replay: null as string | null, notes: "e" },
    { id: 4, entryTime: "2026-03-04", replay: null as string | null, notes: "d" },
    { id: 3, entryTime: "2026-03-03", replay: '{"v":1,"none":"2026-03-04"}' as string | null, notes: "c" },
    { id: 2, entryTime: "2026-03-02", replay: null as string | null, notes: "b" },
  ];

  it("writes each replay onto its trade and leaves every other row the very object it was", () => {
    const next = withReplays(list, [
      { id: 4, replay: '{"v":1,"held":2}' },
      { id: 3, replay: '{"v":1,"held":-1}' },
    ]);
    expect(next.map((t) => t.id)).toEqual([5, 4, 3, 2]);
    expect(next[1]).toEqual({ ...list[1], replay: '{"v":1,"held":2}' });
    expect(next[2]).toEqual({ ...list[2], replay: '{"v":1,"held":-1}' });
    expect(next[0]).toBe(list[0]);
    expect(next[3]).toBe(list[3]);
    // The list it was given is not written to: a page may still be drawing from it.
    expect(list[1].replay).toBeNull();
  });

  it("returns the same list when nothing on it changes, so a page does not work everything out again", () => {
    expect(withReplays(list, [])).toBe(list);
    expect(withReplays(list, [{ id: 99, replay: "{}" }])).toBe(list);
    expect(withReplays(list, [{ id: 3, replay: list[2].replay! }])).toBe(list);
  });

  it("reads only an answer that says what was written", () => {
    expect(readReplays({ done: 1, pending: 0, replays: [{ id: 7, replay: "{}" }] })).toEqual([{ id: 7, replay: "{}" }]);
    expect(readReplays({ done: 0, pending: 0, replays: [] })).toEqual([]);
    // An older server, or anything that is not what it should be: the page reads the list instead.
    for (const bad of [null, {}, { done: 2 }, { replays: "x" }, { replays: [{ id: "7", replay: "{}" }] }, { replays: [{ id: 7 }] }, { replays: [{ id: 7, replay: "" }] }, { replays: [null] }, { replays: [{ id: 1.5, replay: "{}" }] }])
      expect(readReplays(bad)).toBeNull();
  });
});

const DB = process.env.DATABASE_URL;

describe.skipIf(!DB)("the sweep says what it wrote", () => {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  let userId = 0;
  const closed = {
    // A market no venue has: the sweep marks it as having no bars, without the network.
    symbol: "ZZNOBARS",
    direction: "long" as const,
    size: 1,
    sizeUnit: "base" as const,
    pointValue: 1,
    entryPrice: 100,
    initialStop: 90,
    initialTarget: 130,
    exitPrice: 110,
    status: "closed" as const,
  };

  beforeAll(async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("no network in this test")));
    const { initSchema, accounts, storageFor } = await import("../server/storage");
    await initSchema();
    userId = (await accounts.create({ googleSub: `replay-${stamp}`, email: `replay-${stamp}@x.test` })).id;
    const store = storageFor(userId);
    for (let i = 0; i < 7; i++) await store.createTrade({ ...closed, entryTime: `2026-08-0${i + 1}T09:30:00.000Z`, exitTime: `2026-08-0${i + 1}T11:30:00.000Z` } as any, []);
    // One the sweep leaves alone: still open.
    await store.createTrade({ ...closed, exitPrice: null, status: "open", entryTime: "2026-08-09T09:30:00.000Z" } as any, []);
  });
  afterAll(() => vi.unstubAllGlobals());

  it("answers with each trade it replayed and the replay now on it; a page's list with those put on equals a fresh read", async () => {
    const { storageFor } = await import("../server/storage");
    const { replaySweep } = await import("../server/placement");
    const store = storageFor(userId);
    let page = await store.listTrades();
    expect(page.filter((t) => t.replay).length).toBe(0);

    const first = await replaySweep(userId, 5);
    expect(first.done).toBe(5);
    expect(first.pending).toBe(2);
    expect(first.replays).toHaveLength(5);
    expect(readReplays(first)).toEqual(first.replays);
    page = withReplays(page, first.replays);
    expect(page).toEqual(await store.listTrades());
    // Newest first, as the sweep goes: the five newest closed trades, and not the open one.
    expect(page.filter((t) => t.replay).map((t) => t.entryTime.slice(0, 10))).toEqual(["2026-08-07", "2026-08-06", "2026-08-05", "2026-08-04", "2026-08-03"]);

    const second = await replaySweep(userId, 5);
    expect(second.done).toBe(2);
    expect(second.pending).toBe(0);
    page = withReplays(page, second.replays);
    expect(page).toEqual(await store.listTrades());

    // Nothing left: nothing done, nothing to put on.
    expect(await replaySweep(userId, 5)).toEqual({ done: 0, pending: 0, replays: [] });
  });
});
