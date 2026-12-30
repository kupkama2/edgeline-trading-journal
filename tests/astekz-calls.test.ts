import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ASTEKZ_SOURCE, astekzCalls, astekzWrite, type AstekzLots } from "../shared/astekz-calls";
import type { AstekzSnapshot } from "../shared/astekz";
import type { CoachTrade } from "../shared/call-sheet-view";
import { proprJudge, type ProprBook } from "../shared/propr";

const LINK = "https://example.test/portfolio";
type Held = [ticker: string, qty: number, costUsd: number, priceUsd: number];
/** A read of the page: what is held, and the cash beside it. */
const snap = (at: string, cash: number, ...held: Held[]): AstekzSnapshot => ({
  at, goalUsd: 1e6, totalUsd: 0, costUsd: 0, cashUsd: cash, cashPct: 0, progressPct: 0, pnlPct: null,
  holdings: [
    ...held.map(([ticker, qty, costUsd, priceUsd]) => ({ ticker, name: ticker, qty, costUsd, cash: false, priceUsd, priceFrom: "CoinGecko", valueUsd: qty * priceUsd, weight: 0, pnlUsd: 0, pnlPct: null })),
    { ticker: "CASH", name: "Cash", qty: cash, costUsd: cash, cash: true, priceUsd: 1, priceFrom: "Fixed cash", valueUsd: cash, weight: 0, pnlUsd: 0, pnlPct: null },
  ],
});
/** Reads in turn, each written onto a sheet as the server does it. */
function run(reads: AstekzSnapshot[], touch: (sheet: Map<string, CoachTrade>, i: number) => void = () => {}) {
  let lots: AstekzLots = { lots: [] };
  const sheet = new Map<string, CoachTrade>();
  const wrote: number[] = [];
  const asked: boolean[] = [];
  reads.forEach((next, i) => {
    const got = astekzCalls(lots, next, reads.slice(0, i), sheet, LINK);
    const { todo = [], ...rest } = got.lots;
    lots = rest;
    wrote.push(todo.length);
    asked.push(got.unsettled);
    // Each step twice, as after a restart half way.
    for (const step of [...todo, ...todo]) {
      const w = astekzWrite(step, sheet.get(step.id) ?? null);
      if (w) sheet.set(w.id, { ...(w.op === "update" ? sheet.get(w.id) : {}), ...w.data, id: w.id } as CoachTrade);
    }
    touch(sheet, i);
  });
  return { lots, sheet, wrote, asked };
}
const T = (h: number, d = 10) => new Date(Date.UTC(2026, 10, d, h)).toISOString();
const SOL: Held = ["SOL", 100, 10_000, 100];
const ID = "2026-11-10-astekz-sol-1";
/** Each state of the page read twice, an hour apart, from 01:00. */
const twice = (...states: [cash: number, ...held: Held[]][]) => states.flatMap(([cash, ...held], i) => [snap(T(2 * i + 1), cash, ...held), snap(T(2 * i + 2), cash, ...held)]);

describe("the Astekz portfolio as calls", () => {
  it("writes a buy at what was paid once a second read shows it, dated from the first, with a stop worked out", () => {
    const { sheet, wrote, asked } = run(twice([100_000], [90_000, ["SOL", 100, 10_000, 101]]));
    expect(wrote).toEqual([0, 0, 0, 1]);
    expect(asked).toEqual([false, false, true, false]);
    const t = sheet.get(ID)!;
    expect(t).toMatchObject({ source: ASTEKZ_SOURCE, instrument: "SOL", side: "long", status: "open", entry: 100, stop: 75, stopInitial: 75, postedAt: T(3), horizon: "swing" });
    expect(t.inferred).toContain("stop");
    expect(t.inferred).not.toContain("entry");
  });

  it("does nothing on one read that misses a coin, nor on one old copy of the page after a sale", () => {
    const missed = run([...twice([100_000], [90_000, SOL]), snap(T(5), 90_000), snap(T(6), 90_000, SOL), snap(T(7), 90_000, SOL)]);
    expect(missed.wrote).toEqual([0, 0, 0, 1, 0, 0, 0]);
    expect(missed.sheet.get(ID)!.status).toBe("open");
    const stale = run([...twice([100_000], [90_000, SOL], [100_000]), snap(T(7), 90_000, SOL), snap(T(8), 100_000)]);
    expect(stale.wrote).toEqual([0, 0, 0, 1, 0, 1, 0, 0]);
    expect(stale.sheet.size).toBe(1);
  });

  it("takes two reads within minutes for one look at the page", () => {
    const { wrote, asked } = run([snap(T(1), 100_000), snap(T(2), 90_000, SOL), snap("2026-11-10T02:00:20.000Z", 90_000, SOL), snap("2026-11-10T02:10:00.000Z", 90_000, SOL)]);
    expect(wrote).toEqual([0, 0, 0, 1]);
    expect(asked).toEqual([false, true, true, false]);
  });

  it("dates what was held before this began from the day it first showed", () => {
    const reads = [snap(T(1, 1), 100_000), snap(T(1, 2), 90_000, SOL), snap(T(1, 3), 90_000, SOL)];
    const { todo } = astekzCalls({ lots: [] }, snap(T(1, 4), 90_000, SOL), reads, new Map(), LINK).lots;
    expect(todo).toMatchObject([{ id: "2026-11-02-astekz-sol-1", set: { postedAt: T(1, 2) } }]);
  });

  it("dates a holding that was cut or added to before this began from its first day, not from that change", () => {
    for (const later of [["SOL", 50, 5_000, 100], ["SOL", 150, 15_000, 100]] as Held[]) {
      const reads = [snap(T(1, 1), 100_000), snap(T(1, 2), 90_000, SOL), snap(T(1, 12), 90_000, later)];
      expect(astekzCalls({ lots: [] }, snap(T(1, 13), 90_000, later), reads, new Map(), LINK).lots.todo).toMatchObject([{ set: { postedAt: T(1, 2) } }]);
    }
  });

  it("makes no trade of a small addition, and still sells the right share after it", () => {
    const { sheet, wrote } = run(twice([100_000], [90_000, SOL], [89_500, ["SOL", 105, 10_500, 100]], [94_750, ["SOL", 52.5, 5_250, 100]]));
    expect(wrote).toEqual([0, 0, 0, 1, 0, 0, 0, 1]);
    expect(sheet.get(ID)!.events).toMatchObject([{ kind: "tp", pct: 50 }]);
  });

  it("makes an addition a trade of its own at its own price, trims both, and closes both", () => {
    const { sheet, lots } = run(twice([100_000], [90_000, SOL], [82_000, ["SOL", 200, 18_000, 80]], [94_000, ["SOL", 100, 9_000, 120]], [105_000]));
    const [a, b] = [sheet.get(ID)!, sheet.get("2026-11-10-astekz-sol-2")!];
    expect(b).toMatchObject({ entry: 80, stop: 60 });
    expect(a.events).toMatchObject([{ kind: "tp", pct: 50, price: 120, at: T(8) }, { kind: "close", at: T(10) }]);
    // All of it at 120, the last price it was seen at: +20 over a risk of 25, and +40 over 20.
    expect(a).toMatchObject({ status: "win", exit: 120, r: 0.8 });
    expect(b).toMatchObject({ status: "win", r: 2 });
    expect(lots.lots.every((l) => l.left === 0)).toBe(true);
  });

  it("counts every part sold as a share of the whole buy", () => {
    const { sheet } = run(twice([100_000], [90_000, SOL], [95_000, ["SOL", 50, 5_000, 100]], [97_500, ["SOL", 25, 2_500, 100]]));
    expect((sheet.get(ID)!.events as { pct: number }[]).map((e) => e.pct)).toEqual([50, 25]);
  });

  it("prices an addition by the market where the page's cost did not shrink with a sale", () => {
    const { sheet } = run(twice([100_000], [90_000, SOL], [92_000, ["SOL", 80, 10_000, 100]], [84_000, ["SOL", 160, 20_000, 100]]));
    expect(sheet.get("2026-11-10-astekz-sol-2")).toMatchObject({ entry: 100, stop: 75, inferred: ["stop", "openedAt", "entry"] });
    // And by the page where it did: 80 more for 7,600.
    const shrunk = run(twice([100_000], [90_000, SOL], [92_000, ["SOL", 80, 8_000, 100]], [84_400, ["SOL", 160, 15_600, 97]]));
    expect(shrunk.sheet.get("2026-11-10-astekz-sol-2")).toMatchObject({ entry: 95 });
  });

  it("takes a coin in two rows, or spelt another way, for the one holding", () => {
    const { wrote } = run(twice([100_000], [90_000, SOL], [90_000, ["Sol", 40, 4_000, 100], ["SOL", 60, 6_000, 100]]));
    expect(wrote).toEqual([0, 0, 0, 1, 0, 0]);
  });

  it("writes nothing again for a trade that ended here, or was deleted, while the coin is still held", () => {
    const reads = twice([100_000], [90_000, SOL], [90_000, SOL], [100_000]);
    const stopped = run(reads, (s, i) => void (i === 3 && Object.assign(s.get(ID)!, { status: "loss", r: -1 })));
    expect(stopped.wrote).toEqual([0, 0, 0, 1, 0, 0, 0, 0]);
    expect(stopped.sheet.get(ID)).toMatchObject({ status: "loss", r: -1 });
    expect(run(reads, (s) => s.clear()).wrote).toEqual([0, 0, 0, 1, 0, 0, 0, 0]);
  });

  it("gives a coin bought back the same day a trade of its own", () => {
    const { sheet } = run(twice([100_000], [90_000, SOL], [100_000], [90_000, SOL]));
    expect(Array.from(sheet.keys())).toEqual([ID, "2026-11-10-astekz-sol-2"]);
    expect(sheet.get("2026-11-10-astekz-sol-2")!.status).toBe("open");
  });

  /** As the server keeps them: of each day only its last read. */
  const daily = (reads: AstekzSnapshot[]) => {
    let lots: AstekzLots = { lots: [] };
    const sheet = new Map<string, CoachTrade>();
    reads.forEach((next, i) => {
      const days = new Map(reads.slice(0, i).map((s) => [s.at.slice(0, 10), s]));
      const { todo = [], ...rest } = astekzCalls(lots, next, Array.from(days.values()), sheet, LINK).lots;
      lots = rest;
      for (const step of todo) {
        const w = astekzWrite(step, sheet.get(step.id) ?? null);
        if (w) sheet.set(w.id, { ...(w.op === "update" ? sheet.get(w.id) : {}), ...w.data, id: w.id } as CoachTrade);
      }
    });
    return Array.from(sheet.values());
  };

  it("dates a coin sold and bought back, or cut and added to again, within one day from the second buy", () => {
    const held = [snap(T(1, 1), 100_000), snap(T(1, 2), 90_000, SOL), snap(T(1, 3), 90_000, SOL), snap(T(1, 9), 90_000, SOL)];
    const back = [snap(T(15), 90_000, SOL), snap(T(16), 90_000, SOL)];
    expect(daily([...held, snap(T(5), 100_000), snap(T(6), 100_000), ...back]).map((t) => t.postedAt)).toEqual([T(1, 2), T(15)]);
    const half: Held = ["SOL", 50, 5_000, 100];
    expect(daily([...held, snap(T(5), 95_000, half), snap(T(6), 95_000, half), ...back]).map((t) => t.postedAt)).toEqual([T(1, 2), T(15)]);
  });

  it("closes a sold coin at the price it was last seen at that day, not the day before's", () => {
    const at = (h: number, d: number, priceUsd: number) => snap(T(h, d), 90_000, ["SOL", 100, 10_000, priceUsd]);
    const [t] = daily([snap(T(1, 1), 100_000), at(1, 2, 100), at(2, 2, 104), at(1, 3, 80), at(9, 3, 62), snap(T(10, 3), 96_200), snap(T(11, 3), 96_200)]);
    expect(t).toMatchObject({ status: "loss", exit: 62, r: -1.52 });
    const [day] = daily([snap(T(1, 1), 100_000), at(1, 2, 100), at(2, 2, 130), snap(T(3, 2), 113_000), snap(T(4, 2), 113_000)]);
    expect(day).toMatchObject({ status: "win", exit: 130, r: 1.2 });
  });

  it("adds small additions up until they are a trade, and sells the right share of each", () => {
    const at = (qty: number): [number, Held] => [200_000 - qty * 100, ["SOL", qty, qty * 100, 100]];
    const { sheet, lots, wrote } = run(twice([200_000], at(100), at(106), at(112), at(56), [200_000]));
    expect(wrote).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 2]);
    expect(lots.lots.map((l) => Math.round(l.qty))).toEqual([100, 12]);
    expect(Array.from(sheet.values()).map((t) => (t.events as { kind: string; pct?: number }[]).map((e) => e.pct ?? e.kind))).toEqual([[50, "close"], [50, "close"]]);
    // A part sold between two of them: 106 halved is 53, of which 50 is the first trade's.
    const cut = run(twice([200_000], at(100), at(106), at(53), at(58)));
    expect(cut.lots.lots.map((l) => [Math.round(l.qty), Math.round(l.left)])).toEqual([[100, 50], [8, 8]]);
  });

  it("is a trade Propr takes at half size while price is near what was paid, and not one held for weeks", () => {
    const t = run(twice([100_000], [90_000, ["SOL", 100, 10_000, 101]])).sheet.get(ID)!;
    const book: ProprBook = { openRisk: 0, margin: 0, day: 0, sides: new Map() };
    const judge = (mid: number, at: string) => proprJudge(t, { coin: "SOL", szDecimals: 2, mid }, 25_000, book, Date.parse(at));
    const { ticket, why } = judge(101, T(4));
    expect(why).toBeNull();
    expect(ticket).toMatchObject({ side: "long", stop: 75, target: null, market: true });
    expect(ticket!.risk).toBeGreaterThan(48);
    expect(ticket!.risk).toBeLessThanOrEqual(50.01);
    expect(judge(110, T(4)).why).toBe("price has left the entry");
    expect(judge(101, T(4, 20)).why).toBe("seen too late");
  });
});

describe.skipIf(!process.env.DATABASE_URL)("on the Call Sheet", () => {
  const sheet = async () => (await import("../server/storage")).callSheetStore;
  const clear = async () => {
    await (await import("../server/storage")).initSchema();
    const store = await sheet();
    for (const r of await store.list("trades")) await store.remove("trades", r.id);
    for (const id of ["astekzLots", "sources"]) await store.remove("meta", id);
  };
  beforeEach(async () => {
    await clear();
    await (await sheet()).set("trades", "a-1", JSON.stringify({ source: "a", instrument: "BTC", status: "win" }), T(0));
  });
  afterEach(clear);
  const doc = async (c: string, id: string) => JSON.parse((await (await sheet()).get(c, id, true))!.body);
  /** One read after others, as the hourly read does it. */
  const follow = async (reads: AstekzSnapshot[]) => (await import("../server/astekz")).followAstekz(reads[reads.length - 1], reads.slice(0, -1).map((s) => ({ body: JSON.stringify(s) })));
  const reads = twice([100_000], [90_000, SOL], [95_000, ["SOL", 50, 5_000, 100]], [100_000]);
  const upTo = async (n: number, from = 1) => {
    for (let i = from; i <= n; i++) await follow(reads.slice(0, i));
  };

  it("saves the trade, the name beside the coaches', and the record, once", async () => {
    await (await sheet()).set("meta", "sources", JSON.stringify({ sources: { a: { name: "A coach" } } }), T(0));
    await upTo(4);
    expect(await follow([...reads.slice(0, 4), snap(T(5), 90_000, SOL)])).toBe(false);
    expect((await (await sheet()).list("trades")).map((r) => r.id)).toEqual([ID, "a-1"]);
    expect(Object.keys((await doc("meta", "sources")).sources)).toEqual(["a", ASTEKZ_SOURCE]);
    await upTo(8, 5);
    const t = await doc("trades", ID);
    expect(t).toMatchObject({ status: "closed", exit: 100, resolvedBy: "portfolio" });
    expect(t.events.map((e: { kind: string }) => e.kind)).toEqual(["tp", "close"]);
    expect((await doc("meta", "astekzLots")).todo).toBeUndefined();
  });

  it("cut short after any save, does the same steps at the next read and no others", async () => {
    const store = await sheet();
    const set = store.set;
    const fail = (n: number) => {
      store.set = async (c: string, ...rest: [string, string, string]) => {
        if (c === "trades" && n-- <= 0) throw new Error("dropped");
        return set.call(store, c, ...rest);
      };
    };
    try {
      await upTo(3);
      fail(0);
      await expect(follow(reads.slice(0, 4))).rejects.toThrow("dropped");
      store.set = set;
      await follow([...reads.slice(0, 4), snap(T(5), 90_000, SOL)]);
      expect(await doc("trades", ID)).toMatchObject({ status: "open", postedAt: T(3) });

      // The part sold is on the trade, but the record could not be cleared.
      await follow(reads.slice(0, 5));
      const setAt = store.setAt;
      let calls = 0;
      store.setAt = async (...a) => {
        if (++calls === 2) throw new Error("dropped");
        return setAt.apply(store, a);
      };
      await expect(follow(reads.slice(0, 6))).rejects.toThrow("dropped");
      store.setAt = setAt;
      await follow([...reads.slice(0, 6), snap(T(7), 95_000, ["SOL", 50, 5_000, 100])]);
      expect((await doc("trades", ID)).events).toMatchObject([{ kind: "tp", pct: 50, at: T(6) }]);
    } finally {
      store.set = set;
    }
  });

  it("does not take a trade that could not be read for a deleted one", async () => {
    const store = await sheet();
    const get = store.get;
    await upTo(5);
    store.get = async (c: string, ...rest: [string, boolean?]) => (c === "trades" ? null : get.call(store, c, ...rest));
    try {
      await expect(follow(reads.slice(0, 6))).rejects.toThrow(/could not be read/);
    } finally {
      store.get = get;
    }
    await follow([...reads.slice(0, 6), snap(T(7), 95_000, ["SOL", 50, 5_000, 100])]);
    expect((await doc("trades", ID)).events).toMatchObject([{ kind: "tp", pct: 50 }]);
  });

  it("leaves a trade whole when the reads just before the write come back empty", async () => {
    const store = await sheet();
    const get = store.get;
    await upTo(5);
    let n = 0;
    store.get = async (c: string, ...rest: [string, boolean?]) => (c === "trades" && ++n > 1 ? null : get.call(store, c, ...rest));
    try {
      await expect(follow(reads.slice(0, 6))).rejects.toThrow(/could not be read/);
    } finally {
      store.get = get;
    }
    await follow([...reads.slice(0, 6), snap(T(7), 95_000, ["SOL", 50, 5_000, 100])]);
    expect(await doc("trades", ID)).toMatchObject({ source: ASTEKZ_SOURCE, status: "open", stop: 75, events: [{ kind: "tp", pct: 50 }] });
  });

  it("lets one of two servers write a change", async () => {
    await upTo(5);
    const other = [...reads.slice(0, 5), snap("2026-11-10T06:00:07.000Z", 95_000, ["SOL", 50, 5_000, 100])];
    await Promise.all([follow(reads.slice(0, 6)), follow(other), follow(reads.slice(0, 6))]);
    await follow([...reads.slice(0, 6), snap(T(7), 95_000, ["SOL", 50, 5_000, 100])]);
    expect((await doc("trades", ID)).events).toHaveLength(1);
  });

  it("begins nothing anew when its record is gone but its trades are there, nor on an empty sheet", async () => {
    const store = await sheet();
    await upTo(4);
    await store.remove("meta", "astekzLots");
    await expect(follow(reads.slice(0, 4))).rejects.toThrow(/could not be read/);
    for (const r of await store.list("trades")) await store.remove("trades", r.id);
    expect(await follow(reads.slice(0, 4))).toBe(false);
    expect(await store.get("meta", "astekzLots", true)).toBeNull();
  });
});
