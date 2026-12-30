import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ASTEKZ_SOURCE, astekzCalls, type AstekzLots } from "../shared/astekz-calls";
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
  reads.forEach((next, i) => {
    const got = astekzCalls(lots, reads[i - 1] ?? null, next, reads.slice(0, i), sheet, LINK);
    lots = got.lots;
    wrote.push(got.writes.length);
    for (const w of got.writes) sheet.set(w.id, { ...(w.op === "update" ? sheet.get(w.id) : {}), ...w.data, id: w.id } as CoachTrade);
    touch(sheet, i);
  });
  return { lots, sheet, wrote };
}
const T = (h: number, d = 10) => new Date(Date.UTC(2026, 10, d, h)).toISOString();

describe("the Astekz portfolio as calls", () => {
  it("writes a buy at what was paid, with a stop worked out", () => {
    const { sheet } = run([snap(T(1), 100_000), snap(T(2), 90_000, ["SOL", 100, 10_000, 101])]);
    const t = sheet.get("2026-11-10-astekz-sol-1")!;
    expect(t).toMatchObject({ source: ASTEKZ_SOURCE, instrument: "SOL", side: "long", status: "open", entry: 100, stop: 75, stopInitial: 75, postedAt: T(2), horizon: "swing" });
    expect(t.inferred).toContain("stop");
    expect(t.inferred).not.toContain("entry");
  });

  it("waits for a second read where cash did not move, and dates the buy from the first", () => {
    const { sheet, wrote } = run([snap(T(1), 100_000), snap(T(2), 100_000, ["SOL", 100, 10_000, 100]), snap(T(3), 100_000, ["SOL", 100, 10_000, 100])]);
    expect(wrote).toEqual([0, 0, 1]);
    expect(sheet.get("2026-11-10-astekz-sol-1")!.postedAt).toBe(T(2));
  });

  it("does not sell on one read that misses a coin", () => {
    const sol: Held = ["SOL", 100, 10_000, 100];
    const { sheet, wrote } = run([snap(T(1), 100_000), snap(T(2), 90_000, sol), snap(T(3), 90_000), snap(T(4), 90_000, sol)]);
    expect(wrote).toEqual([0, 1, 0, 0]);
    expect(sheet.get("2026-11-10-astekz-sol-1")!.status).toBe("open");
  });

  it("dates what was held before this began from the day it first showed", () => {
    const old: Held = ["SOL", 100, 10_000, 100];
    const reads = [snap(T(1, 1), 100_000), snap(T(1, 2), 90_000, old), snap(T(1, 3), 90_000, old)];
    const got = astekzCalls({ lots: [] }, reads[2], snap(T(1, 4), 90_000, old), reads, new Map(), LINK);
    expect(got.writes.map((w) => w.id)).toEqual(["2026-11-02-astekz-sol-1"]);
    expect(got.writes[0].data!.postedAt).toBe(T(1, 2));
  });

  it("makes an addition a trade of its own at its own price, trims both, and closes both", () => {
    const { sheet, lots } = run([
      snap(T(1), 100_000),
      snap(T(2), 90_000, ["SOL", 100, 10_000, 100]),
      snap(T(3), 82_000, ["SOL", 200, 18_000, 80]),
      snap(T(4), 94_000, ["SOL", 100, 9_000, 120]),
      snap(T(5), 105_000),
    ]);
    const [a, b] = [sheet.get("2026-11-10-astekz-sol-1")!, sheet.get("2026-11-10-astekz-sol-2")!];
    expect(b).toMatchObject({ entry: 80, stop: 60 });
    expect(a.events).toMatchObject([{ kind: "tp", pct: 50, price: 120, at: T(4) }, { kind: "close", at: T(5) }]);
    // Half at 120 and half at the last price it was seen at, 120: +20 over a risk of 25, and +40 over 20.
    expect(a).toMatchObject({ status: "win", exit: 120, r: 0.8 });
    expect(b).toMatchObject({ status: "win", r: 2 });
    expect(lots.lots.every((l) => l.left === 0)).toBe(true);
  });

  it("writes nothing again for a trade that ended here, or was deleted, while the coin is still held", () => {
    const sol: Held = ["SOL", 100, 10_000, 100];
    const reads = [snap(T(1), 100_000), snap(T(2), 90_000, sol), snap(T(3), 90_000, sol), snap(T(4), 100_000)];
    const stopped = run(reads, (s, i) => void (i === 1 && Object.assign(s.get("2026-11-10-astekz-sol-1")!, { status: "loss", r: -1 })));
    expect(stopped.wrote).toEqual([0, 1, 0, 0]);
    expect(stopped.sheet.get("2026-11-10-astekz-sol-1")).toMatchObject({ status: "loss", r: -1 });
    expect(run(reads, (s) => s.clear()).wrote).toEqual([0, 1, 0, 0]);
  });

  it("gives a coin bought back the same day a trade of its own", () => {
    const sol: Held = ["SOL", 100, 10_000, 100];
    const { sheet } = run([snap(T(1), 100_000), snap(T(2), 90_000, sol), snap(T(3), 100_000), snap(T(4), 90_000, sol)]);
    expect(Array.from(sheet.keys())).toEqual(["2026-11-10-astekz-sol-1", "2026-11-10-astekz-sol-2"]);
    expect(sheet.get("2026-11-10-astekz-sol-2")!.status).toBe("open");
  });

  it("is a trade Propr takes at half size while price is near what was paid, and not one held for weeks", () => {
    const { sheet } = run([snap(T(1), 100_000), snap(T(2), 90_000, ["SOL", 100, 10_000, 101])]);
    const t = sheet.get("2026-11-10-astekz-sol-1")!;
    const book: ProprBook = { openRisk: 0, margin: 0, day: 0, sides: new Map() };
    const judge = (mid: number, at: string) => proprJudge(t, { coin: "SOL", szDecimals: 2, mid }, 25_000, book, Date.parse(at));
    const { ticket, why } = judge(101, T(3));
    expect(why).toBeNull();
    expect(ticket).toMatchObject({ side: "long", stop: 75, target: null, market: true });
    expect(ticket!.risk).toBeGreaterThan(48);
    expect(ticket!.risk).toBeLessThanOrEqual(50.01);
    expect(judge(110, T(3)).why).toBe("price has left the entry");
    expect(judge(101, T(3, 20)).why).toBe("seen too late");
  });
});

describe.skipIf(!process.env.DATABASE_URL)("on the Call Sheet", () => {
  const clear = async () => {
    const { callSheetStore, initSchema } = await import("../server/storage");
    await initSchema();
    for (const r of await callSheetStore.list("trades")) await callSheetStore.remove("trades", r.id);
    for (const id of ["astekzLots", "sources"]) await callSheetStore.remove("meta", id);
  };
  beforeEach(clear);
  afterEach(clear);
  const sol: Held = ["SOL", 100, 10_000, 100];
  const body = (s: AstekzSnapshot) => ({ body: JSON.stringify(s) });

  it("saves the trade, his name beside the coaches', and the record, once", async () => {
    const { callSheetStore } = await import("../server/storage");
    const { followAstekz } = await import("../server/astekz");
    await callSheetStore.set("meta", "sources", JSON.stringify({ sources: { a: { name: "A coach" } } }), T(0));
    const [before, bought] = [snap(T(1), 100_000), snap(T(2), 90_000, sol)];
    expect(await followAstekz(bought, [body(before)])).toBe(1);
    expect(await followAstekz(snap(T(3), 90_000, sol), [body(bought)])).toBe(0);
    expect((await callSheetStore.list("trades")).map((r) => r.id)).toEqual(["2026-11-10-astekz-sol-1"]);
    expect(Object.keys(JSON.parse((await callSheetStore.get("meta", "sources", true))!.body).sources)).toEqual(["a", ASTEKZ_SOURCE]);
    expect(await followAstekz(snap(T(4), 100_500), [body(snap(T(3), 90_000, sol))])).toBe(1);
    expect(JSON.parse((await callSheetStore.get("trades", "2026-11-10-astekz-sol-1", true))!.body)).toMatchObject({ status: "closed", exit: 100, resolvedBy: "portfolio" });
  });

  it("begins nothing anew when its record is gone but its trades are there", async () => {
    const { callSheetStore } = await import("../server/storage");
    const { followAstekz } = await import("../server/astekz");
    await followAstekz(snap(T(2), 90_000, sol), [body(snap(T(1), 100_000))]);
    await callSheetStore.remove("meta", "astekzLots");
    await expect(followAstekz(snap(T(3), 90_000, sol), [body(snap(T(2), 90_000, sol))])).rejects.toThrow(/could not be read/);
  });
});
