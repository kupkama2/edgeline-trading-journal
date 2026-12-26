import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { REPLAY_PLAN, replayPlan } from "../shared/placement";
import { HOLD_MS, HOLD_REPLAYS, placeReplays, readReplays, replayHold, withReplays } from "../shared/trade-patch";

/**
 * A replay goes onto the list the page holds, in place of the journal being read again.
 *
 * The Stats page asks the server to replay a few trades at a time. Each answer used to end in the whole list being
 * downloaded for the one field that changed. The answer now says what was written, and these hold it to that: what
 * the server says it wrote is what the list then holds, and putting it onto a page's list gives the list a fresh read
 * would have given.
 */
describe("replays put onto a list", () => {
  const row = (id: number, replay: string | null, initialStop = 90) => ({ id, entryTime: `2026-03-0${id}`, replay, notes: `n${id}`, entryPrice: 100, initialStop, initialTarget: 130, direction: "long", exitTime: `2026-03-0${id}T12`, account: "main", pricePair: null as string | null });
  const list = [row(5, null), row(4, null), row(3, '{"v":1,"none":"2026-03-04"}'), row(2, null)];
  /** A replay made from the row as it is here. */
  const of = (t: (typeof list)[number], replay: string) => ({ id: t.id, replay, plan: replayPlan(t) });

  it("writes each replay onto its trade and leaves every other row the very object it was", () => {
    const next = withReplays(list, [of(list[1], '{"v":1,"held":2}'), of(list[2], '{"v":1,"held":-1}')]);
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
    expect(withReplays(list, [{ id: 99, replay: "{}", plan: "x" }])).toBe(list);
    expect(withReplays(list, [of(list[2], list[2].replay!)])).toBe(list);
  });

  it("leaves a row alone whose plan is no longer the one the replay was made from", () => {
    // Replayed with the stop at 90; held by the page; the stop is moved to 95 meanwhile and the server clears the replay.
    const late = of(list[1], '{"v":1,"held":2}');
    const edited = list.map((t) => (t.id === 4 ? { ...t, initialStop: 95, replay: null } : t));
    expect(withReplays(edited, [late])).toBe(edited);
    // The others in the same batch still go on.
    const next = withReplays(edited, [late, of(list[0], '{"v":1,"held":1}')]);
    expect(next[0].replay).toBe('{"v":1,"held":1}');
    expect(next[1]).toBe(edited[1]);
    // The fields by name: one dropped from the list would let an old replay onto a changed plan, and keep it on the server.
    expect([...REPLAY_PLAN].sort()).toEqual(["account", "direction", "entryPrice", "entryTime", "exitTime", "initialStop", "initialTarget", "pricePair"]);
    // Every field a replay is made from counts, and a field that is not there reads as an empty one.
    for (const k of REPLAY_PLAN) expect(replayPlan({ ...list[1], [k]: "other" })).not.toBe(late.plan);
    expect(replayPlan({ ...list[1], pricePair: undefined })).toBe(late.plan);
    expect(replayPlan({ ...list[1], notes: "a note is no part of the plan" } as any)).toBe(late.plan);
  });

  it("reads only an answer that says what was written, and from which plan", () => {
    expect(readReplays({ done: 1, pending: 0, replays: [{ id: 7, replay: "{}", plan: "[]" }] })).toEqual([{ id: 7, replay: "{}", plan: "[]" }]);
    expect(readReplays({ done: 0, pending: 0, replays: [] })).toEqual([]);
    // An older server, or anything that is not what it should be: the page reads the list instead.
    const p = "[]";
    for (const bad of [null, {}, { done: 2 }, { replays: "x" }, { replays: [{ id: "7", replay: "{}", plan: p }] }, { replays: [{ id: 7, plan: p }] }, { replays: [{ id: 7, replay: "", plan: p }] }, { replays: [null] }, { replays: [{ id: 1.5, replay: "{}", plan: p }] }, { replays: [{ id: 7, replay: "{}" }] }, { replays: [{ id: 7, replay: "{}", plan: "" }] }])
      expect(readReplays(bad)).toBeNull();
  });

  it("puts replays on the list a page holds, and reads the whole list whenever there is doubt", () => {
    const got = [of(list[1], '{"v":1,"held":2}')];
    expect(placeReplays(list, false, got)![1].replay).toBe('{"v":1,"held":2}');
    // No list yet, or one on its way that may have left the server before the replays were written.
    expect(placeReplays(undefined, false, got)).toBeNull();
    expect(placeReplays(list, true, got)).toBeNull();
    // A plan edited while the replay was held: the server has to replay it, so the list is read, not patched.
    expect(placeReplays(list.map((t) => (t.id === 4 ? { ...t, entryPrice: 101 } : t)), false, got)).toBeNull();
    // A trade the list does not hold (deleted, or paper) is no doubt at all.
    expect(placeReplays(list, false, [...got, { id: 99, replay: "{}", plan: "gone" }])![1].replay).toBe('{"v":1,"held":2}');
  });
});

describe("replays held by the page before they go on the list", () => {
  const answer = (ids: number[], pending: number) => ({ done: ids.length, pending, replays: ids.map((id) => ({ id, replay: `{"r":${id}}`, plan: "p" })) });
  const make = () => {
    const put: number[][] = [];
    let whole = 0;
    const clock = { t: 1_000 };
    const hold = replayHold((rs) => put.push(rs.map((r) => r.id)), () => whole++, () => clock.t);
    return { hold, put, clock, whole: () => whole };
  };

  it("holds answers while more wait, and says so for the count", () => {
    const { hold, put } = make();
    expect(hold.take(answer([1, 2, 3, 4, 5], 100))).toBe(true);
    expect(hold.take(answer([6, 7, 8, 9, 10], 95))).toBe(true);
    expect(put).toEqual([]);
    expect(hold.size).toBe(10);
    expect(hold.has(7)).toBe(true);
    expect(hold.has(11)).toBe(false);
  });

  it("puts them on together once there are enough", () => {
    const { hold, put } = make();
    let asked = 0;
    for (let i = 0; i < HOLD_REPLAYS / 5; i++) asked += hold.take(answer([1, 2, 3, 4, 5].map((n) => n + i * 5), 500)) ? 1 : 0;
    // Every one asks for more, the one that filled the hold too: the trades put on may all be outside the page's chapter.
    expect(asked).toBe(HOLD_REPLAYS / 5);
    expect(put).toHaveLength(1);
    expect(put[0]).toHaveLength(HOLD_REPLAYS);
    expect(hold.size).toBe(0);
  });

  it("puts them on once the oldest has waited long enough, counted from the first held", () => {
    const { hold, put, clock } = make();
    expect(hold.take(answer([1], 100))).toBe(true);
    clock.t += HOLD_MS - 1;
    expect(hold.take(answer([2], 99))).toBe(true);
    clock.t += 1;
    expect(hold.take(answer([3], 98))).toBe(true);
    expect(put).toEqual([[1, 2, 3]]);
    // The next hold counts its own time.
    clock.t += 5;
    expect(hold.take(answer([4], 97))).toBe(true);
  });

  it("puts them on when the server has no more to do, or did nothing", () => {
    const { hold, put } = make();
    expect(hold.take(answer([1], 1))).toBe(true);
    expect(hold.take(answer([2], 0))).toBe(false);
    expect(put).toEqual([[1, 2]]);
    expect(hold.take(answer([3], 5))).toBe(true);
    expect(hold.take({ done: 0, pending: 0, replays: [] })).toBe(false);
    expect(put).toEqual([[1, 2], [3]]);
  });

  it("puts them on when asked, as a page being left does, and only once", () => {
    const { hold, put } = make();
    hold.take(answer([1, 2], 50));
    hold.flush();
    hold.flush();
    expect(put).toEqual([[1, 2]]);
  });

  it("reads the whole list for an answer that does not say what it wrote, in place of what it held", () => {
    const { hold, put, whole } = make();
    hold.take(answer([1, 2], 50));
    expect(hold.take({ done: 5, pending: 45 })).toBe(false);
    expect(whole()).toBe(1);
    hold.flush();
    expect(put).toEqual([]);
    // A failed ask is nothing to read: what is held stays held.
    hold.take(answer([3], 50));
    expect(hold.take(null)).toBe(false);
    expect(put).toEqual([[3]]);
  });
});

/** A server with trades to replay, and pages that ask it the way the Placement card does, to the end. */
describe("replays written by somebody else", () => {
  const server = (ids: number[], cannot: number[] = []) => {
    const db = new Map([...ids, ...cannot].map((id) => [id, null as string | null]));
    const sweep = (max: number) => {
      const due = Array.from(db.keys()).filter((id) => !db.get(id) && !cannot.includes(id));
      const now = due.slice(0, max);
      for (const id of now) db.set(id, `{"r":${id}}`);
      return { done: now.length, pending: due.length - now.length, replays: now.map((id) => ({ id, replay: `{"r":${id}}`, plan: "p" })) };
    };
    return { db, sweep, rows: () => Array.from(db, ([id, replay]) => ({ id, replay })) };
  };
  const page = (s: ReturnType<typeof server>, shows: (id: number) => boolean = () => true) => {
    let rows = s.rows();
    const count = { whole: 0, asks: 0 };
    const seen = () => rows.filter((t) => shows(t.id));
    const list = (next: typeof rows) => {
      rows = next;
      hold.list(seen());
    };
    const hold = replayHold(
      (rs) => list(rows.map((t) => ({ ...t, replay: rs.find((r) => r.id === t.id)?.replay ?? t.replay }))),
      () => {
        count.whole++;
        list(s.rows());
      },
      () => 0,
    );
    hold.list(seen());
    const waiting = () => seen().filter((t) => !t.replay).length;
    /** One ask; whether the page would ask again: told to, or its count moved. */
    const ask = () => {
      const before = waiting();
      if (!before) return false;
      count.asks++;
      return hold.take(s.sweep(5)) || waiting() !== before;
    };
    const run = (between: () => void = () => {}) => {
      for (let i = 0; ask(); i++) {
        if (i > 1000) throw new Error("the page never stops asking");
        between();
      }
    };
    return { hold, ask, run, waiting, count, list: () => list(s.rows()) };
  };
  const ids = (n: number, from = 1) => Array.from({ length: n }, (_, i) => i + from);

  it("reads the list once at the end when the server swept some between two asks", () => {
    const s = server(ids(60));
    const p = page(s);
    p.run(() => s.sweep(2));
    expect(p.waiting()).toBe(0);
    expect(p.count.whole).toBe(1);
  });

  it("reads it once when the server had done them all before the first ask", () => {
    const s = server(ids(3));
    const p = page(s);
    s.sweep(3);
    p.run();
    expect(p.waiting()).toBe(0);
    expect(p.count).toEqual({ whole: 1, asks: 1 });
  });

  it("brings two tabs to the end, each reading at most once", () => {
    const s = server(ids(120));
    const a = page(s);
    const b = page(s);
    for (let on = true, i = 0; on; i++) {
      if (i > 1000) throw new Error("never ends");
      const x = a.ask();
      on = b.ask() || x;
    }
    expect([a.waiting(), b.waiting()]).toEqual([0, 0]);
    expect([a.count.whole, b.count.whole]).toEqual([1, 1]);
  });

  it("reads nothing when nobody else swept", () => {
    for (const n of [1, 3, 5, 40, 63]) {
      const p = page(server(ids(n)));
      p.run();
      expect(p.waiting()).toBe(0);
      expect(p.count).toEqual({ whole: 0, asks: Math.ceil(n / 5) });
    }
  });

  it("does not read again for a trade the server will not replay, on this visit or the next", () => {
    const s = server(ids(3), [90, 91]);
    const p = page(s);
    p.run();
    expect(p.waiting()).toBe(2);
    expect(p.count.whole).toBe(1);
    p.hold.list([]);
    for (let i = 0; i < 5; i++) {
      p.list();
      p.run();
    }
    expect(p.count.whole).toBe(1);
    // One more trade swept by somebody else is read for, once.
    s.db.set(7, null);
    p.list();
    s.sweep(5);
    p.run();
    expect(p.waiting()).toBe(2);
    expect(p.count.whole).toBe(2);
  });

  it("reads again for a trade that had its replay and lost it", () => {
    const s = server(ids(1));
    const p = page(s);
    for (let i = 1; i <= 2; i++) {
      s.sweep(1);
      p.run();
      expect(p.waiting()).toBe(0);
      expect(p.count.whole).toBe(i);
      s.db.set(1, null);
      p.list();
    }
  });

  it("goes on when what was put on the list is all outside the chapter on show", () => {
    // The sweep starts with the newest; the page shows only the last 5 of 100.
    const p = page(server(ids(100)), (id) => id > 95);
    p.run();
    expect(p.waiting()).toBe(0);
    expect(p.count.whole).toBe(0);
  });

  it("leaves the list alone for a failed ask, or one the server had more to do after", () => {
    const p = page(server(ids(3)));
    for (const a of [null, {}, { done: 0, pending: 4, replays: [] }]) expect(p.hold.take(a)).toBe(false);
    expect(p.count.whole).toBe(0);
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
    // Each says which plan it was made from: the one the row has.
    for (const r of first.replays) expect(r.plan).toBe(replayPlan(page.find((t) => t.id === r.id)!));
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

  it("gives an account its own replays alone, however many accounts sweep at once", async () => {
    const { accounts, storageFor } = await import("../server/storage");
    const { replaySweep } = await import("../server/placement");
    const ids: Record<number, number[]> = {};
    const users: number[] = [];
    for (const who of ["a", "b", "c"]) {
      const id = (await accounts.create({ googleSub: `replay-${who}-${stamp}`, email: `replay-${who}-${stamp}@x.test` })).id;
      users.push(id);
      ids[id] = [];
      for (let i = 0; i < 3; i++) ids[id].push((await storageFor(id).createTrade({ ...closed, entryTime: `2026-09-0${i + 1}T09:30:00.000Z`, exitTime: `2026-09-0${i + 1}T11:30:00.000Z` } as any, [])).id);
    }
    // All at once, and the first account twice, as its page and the background sweep would.
    const [a, b, c, again] = await Promise.all([replaySweep(users[0], 5), replaySweep(users[1], 5), replaySweep(users[2], 5), replaySweep(users[0], 5)]);
    const got = [a, b, c];
    for (let i = 0; i < users.length; i++) {
      expect(got[i].done).toBe(3);
      expect(got[i].replays.map((r) => r.id).sort((x, y) => x - y)).toEqual(ids[users[i]]);
      // And what it says is what is on that account's own rows.
      const rows = await storageFor(users[i]).listTrades();
      for (const r of got[i].replays) expect(rows.find((t) => t.id === r.id)?.replay).toBe(r.replay);
    }
    // The same account asking while its sweep runs shares that sweep's answer: its own.
    expect(again).toBe(a);
    // A sweep that began while another account's ran: its own trades, done, not the other's answer.
    const first = replaySweep(users[0], 5);
    const late = await replaySweep(users[1], 5);
    expect(late).toEqual({ done: 0, pending: 0, replays: [] });
    expect(await first).toEqual({ done: 0, pending: 0, replays: [] });
  });
});
