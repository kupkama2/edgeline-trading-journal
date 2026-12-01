import { describe, expect, it } from "vitest";
import { astekzUpdates, howText, moveEvents, positionMoves, sigilUpdates, type MoveUpdate } from "../shared/position-moves";

const u = (date: string, x: Partial<MoveUpdate>): MoveUpdate => ({ date, opened: [], closed: [], resized: [], ...x });
const pos = (key: string, amount: number, valueUsd: number | null = null) => ({ key, name: key, symbol: key, amount, valueUsd });
const size = (key: string, from: number, to: number) => ({ key, name: key, symbol: key, from, to, valueUsd: null });

describe("what a followed portfolio is doing with each position", () => {
  const updates = [
    u("2026-11-01", { opened: [pos("AAA", 100, 500)] }),
    u("2026-11-03", { resized: [size("AAA", 100, 150), size("BBB", 1000, 800)] }),
    // A quiet update for AAA in between does not end its run.
    u("2026-11-05", { resized: [size("BBB", 800, 400)] }),
    u("2026-11-08", { resized: [size("AAA", 150, 180)], closed: [pos("BBB", 400, 90)] }),
    u("2026-11-09", { closed: [pos("CCC", 7, 30)] }),
  ];
  const by = new Map(positionMoves(updates).map((p) => [p.key, p]));

  it("a position opened and added to is being built, from nothing", () => {
    const a = by.get("AAA")!;
    expect(a).toMatchObject({ state: "building", fresh: true, held: 180, runFrom: 0, runPct: null, firstDate: "2026-11-01", lastDate: "2026-11-08" });
    expect(a.run.map((s) => s.kind)).toEqual(["open", "add", "add"]);
    expect(howText(a)).toBe("Opened, then added 2 times over 7 days: +50.0%, +20.0%");
  });

  it("one cut twice and then closed was left in three steps, all of it gone", () => {
    const b = by.get("BBB")!;
    expect(b).toMatchObject({ state: "closed", held: 0, runFrom: 1000, runPct: 100, valueUsd: 90 });
    expect(howText(b)).toBe("Left in 3 steps over 5 days: −20.0%, −50.0%, closed");
  });

  it("one closed outright says so", () => {
    expect(howText(by.get("CCC")!)).toBe("Closed in one go");
  });

  it("a step the other way starts a new run: trimmed after building is exiting, by the share cut", () => {
    const [p] = positionMoves([u("2026-11-01", { opened: [pos("X", 10)] }), u("2026-11-02", { resized: [size("X", 10, 20)] }), u("2026-11-03", { resized: [size("X", 20, 15)] })]);
    expect(p).toMatchObject({ state: "exiting", fresh: false, runFrom: 20, held: 15 });
    expect(p.runPct).toBeCloseTo(25, 6);
    expect(p.steps).toHaveLength(3);
    expect(howText(p)).toBe("Cut once: −25.0%");
  });

  it("the most recently touched come first", () => {
    expect(positionMoves(updates).map((p) => p.key)).toEqual(["CCC", "BBB", "AAA"]);
  });

  it("the events are the opens and closes, newest first, with ids that do not change between reads", () => {
    const ev = moveEvents("sigil", updates);
    expect(ev.map((e) => e.id)).toEqual(["sigil:2026-11-09:closed:CCC", "sigil:2026-11-08:closed:BBB", "sigil:2026-11-01:opened:AAA"]);
    expect(moveEvents("sigil", updates.slice().reverse()).map((e) => e.id)).toEqual(ev.map((e) => e.id));
  });
});

describe("the two sources", () => {
  it("Sigil: added, removed and resized by amount; a baseline and dust are not moves", () => {
    const change = (date: string, status: "ok" | "baseline", x: object) => ({ date, status, portfolioValueUsd: 0, positionCount: 0, added: [], removed: [], resized: [], dust: [], source: "t", ...x }) as any;
    const ups = sigilUpdates([
      change("2026-11-02", "ok", { added: [{ name: "Silencio", symbol: "SLC", amount: 5, totalUsd: 81 }], dust: [{ name: "Tiny", symbol: "TNY", direction: "in" }], resized: [{ name: "Pearl", symbol: "PEARL", from: 10, to: 12, pct: 20, totalUsd: 40 }] }),
      change("2026-11-01", "baseline", { added: [{ name: "Old", symbol: "OLD", amount: 1, totalUsd: 1 }] }),
    ]);
    expect(ups).toHaveLength(1);
    expect(ups[0].opened).toEqual([{ key: "Silencio|SLC", name: "Silencio", symbol: "SLC", amount: 5, valueUsd: 81 }]);
    expect(moveEvents("sigil", ups).map((e) => e.symbol)).toEqual(["SLC"]);
    expect(positionMoves(ups).map((p) => [p.symbol, p.state])).toEqual([
      ["SLC", "building"],
      ["PEARL", "building"],
    ]);
  });

  it("Astekz: bought and sold by ticker", () => {
    const ups = astekzUpdates([{ date: "2026-11-03", since: "2026-11-02", bought: [{ ticker: "HYPE", name: "Hyperliquid", qty: 10, valueUsd: 330 }], sold: [{ ticker: "BTC", name: "Bitcoin", qty: 0.1, valueUsd: 6000 }], resized: [{ ticker: "PEARL", name: "Pearl", from: 100, to: 60, pct: -40 }], cashDelta: 0 }]);
    expect(moveEvents("astekz", ups).map((e) => `${e.kind} ${e.symbol}`)).toEqual(["closed BTC", "opened HYPE"]);
    expect(positionMoves(ups).find((p) => p.symbol === "PEARL")).toMatchObject({ state: "exiting", runPct: 40 });
  });
});
