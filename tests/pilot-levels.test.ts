import { describe, expect, it } from "vitest";
import { confirmation, inSession, runLevel, sameOrder, type PilotLevel } from "../shared/pilot-levels";
import { type PilotBar } from "../shared/pilot";

// A made-up coach and prices; 15:00 UTC on a March Monday is inside New York's regular hours.
const T0 = Date.parse("2026-03-02T15:00:00Z") / 1000;
const bar = (i: number, o: number, h: number, l: number, c: number): PilotBar => ({ t: T0 + i * 300, o, h, l, c });
const level = (x: Partial<PilotLevel> = {}): PilotLevel => ({ source: "coach-a", instrument: "NQ", price: 100, date: "2026-03-02", at: T0, box: false, ...x });
const NOW = (T0 + 7200) * 1000;

describe("the session", () => {
  it("is New York's regular hours on a weekday", () => {
    expect(inSession(T0)).toBe(true);
    expect(inSession(Date.parse("2026-03-02T08:00:00Z") / 1000)).toBe(false);
    expect(inSession(Date.parse("2026-03-07T15:00:00Z") / 1000)).toBe(false);
  });
});

describe("the confirmation candle", () => {
  // Down into 100 from above, then a green candle that takes the last low and closes in its top quarter.
  const arrive = [bar(0, 106, 107, 104, 105), bar(1, 105, 105.5, 99.5, 100.5), bar(2, 100.5, 104, 99, 103.5)];
  it("is a sweep of the last low that closes high, back above the level", () => {
    expect(confirmation(level(), arrive, T0)).toEqual({ idx: 2, side: "long", kind: "COT" });
  });
  it("is not a candle that stays inside the last one, nor one that closes under the level", () => {
    expect(confirmation(level(), [arrive[0], arrive[1], bar(2, 100.5, 101, 100, 100.8)], T0)).toBeNull();
    expect(confirmation(level(), [arrive[0], arrive[1], bar(2, 99.6, 99.9, 98, 99.8)], T0)).toBeNull();
  });
  it("is read at the first touch only", () => {
    const late = [...arrive.slice(0, 2), bar(2, 100.5, 101, 100.2, 100.4), bar(3, 100.4, 101.5, 100.3, 100.3), bar(4, 100.3, 104, 99, 103.5)];
    expect(confirmation(level(), late, T0)).toBeNull();
  });
});

describe("confirm: the pullback after the candle", () => {
  const turn = [bar(0, 106, 107, 104, 105), bar(1, 105, 105.5, 99.5, 100.5), bar(2, 100.5, 104, 99, 103.5)];
  it("waits for the next candle, enters at half the confirming one, stops under the turn", () => {
    const p = runLevel("confirm", level(), [...turn, bar(3, 103.5, 104, 101, 103)], T0, NOW)!;
    expect(p).toMatchObject({ state: "open", side: "long", entry: 101.5, stop0: 98.75, strategy: "confirm", tier: 2 });
    expect(p.risk).toBeCloseTo(50);
    expect(p.qty * (101.5 - 98.75)).toBeCloseTo(50);
  });
  it("is missed when the next candle does not come back", () => {
    const p = runLevel("confirm", level(), [...turn, bar(3, 103.5, 106, 103, 105), bar(4, 105, 106, 104, 105)], T0, NOW)!;
    expect(p).toMatchObject({ state: "done", how: "missed", realised: 0 });
  });
  it("trails behind the last three candles from +1R and is taken out in profit", () => {
    const bars = [...turn, bar(3, 103.5, 104, 101, 103), bar(4, 103, 106, 103, 105.5), bar(5, 105.5, 108, 105, 107.5), bar(6, 107.5, 109, 107, 108.5), bar(7, 108.5, 108.6, 102, 102.5)];
    const p = runLevel("confirm", level(), bars, T0, NOW)!;
    expect(p.how).toBe("stop");
    // Behind bars 4 to 6: the low of 103, less a tick.
    expect(p.exit).toBe(102.75);
    expect(p.r).toBeGreaterThan(0);
  });
  it("risks what its coach's trades are given, and works out the same trade again from the size it has", () => {
    const bars = [...turn, bar(3, 103.5, 104, 101, 103), bar(4, 103, 106, 103, 105.5)];
    const usual = runLevel("confirm", level(), bars, T0, NOW)!;
    const p = runLevel("confirm", level(), bars, T0, NOW, 250)!;
    expect(p.risk).toBeCloseTo(250);
    expect(p.qty).toBeCloseTo(usual.qty * 5);
    expect(runLevel("confirm", level(), bars, T0, NOW, p.risk)!.qty).toBeCloseTo(p.qty, 9);
  });
  it("gives the same answer however often it is read", () => {
    const bars = [...turn, bar(3, 103.5, 104, 101, 103), bar(4, 103, 106, 103, 105.5)];
    expect(runLevel("confirm", level(), bars, T0, NOW)).toEqual(runLevel("confirm", level(), bars, T0, NOW));
  });
});

describe("limit: a resting order at the box", () => {
  const box = level({ price: 98, priceHigh: 100, box: true });
  const before = Array.from({ length: 6 }, (_, k) => bar(k - 6, 106, 107, 105, 106));
  it("buys the top of a box under price, stop behind it by the bars' own range", () => {
    const p = runLevel("limit", box, [...before, bar(0, 106, 106, 103, 104), bar(1, 104, 104, 99.5, 100.5)], T0, NOW)!;
    // Six bars of range 2: the stop is 3 under the box.
    expect(p).toMatchObject({ state: "open", side: "long", entry: 100, stop0: 95, strategy: "limit" });
  });
  it("sells the bottom of a box over price", () => {
    const up = Array.from({ length: 6 }, (_, k) => bar(k - 6, 92, 93, 91, 92));
    const p = runLevel("limit", box, [...up, bar(0, 92, 95, 92, 94), bar(1, 94, 98.5, 94, 97)], T0, NOW)!;
    expect(p).toMatchObject({ side: "short", entry: 98, stop0: 103 });
  });
  it("is stopped for -1R when the box gives way", () => {
    const p = runLevel("limit", box, [...before, bar(0, 106, 106, 103, 104), bar(1, 104, 104, 99.5, 100.5), bar(2, 100.5, 101, 94, 94.5)], T0, NOW)!;
    expect(p).toMatchObject({ how: "stop", r: -1, realised: -50 });
  });
  it("leaves a bare level and a box price is already inside alone", () => {
    expect(runLevel("limit", level(), [...before, bar(0, 106, 106, 103, 104)], T0, NOW)).toBeNull();
    expect(runLevel("limit", box, [...before, bar(0, 99, 99.5, 98.5, 99)], T0, NOW)).toBeNull();
  });
  it("expires unfilled after a day", () => {
    const p = runLevel("limit", box, [...before, bar(0, 106, 106, 103, 104)], T0, (T0 + 25 * 3600) * 1000)!;
    expect(p).toMatchObject({ state: "done", how: "expired" });
  });
});

describe("one order, not several", () => {
  const turn = [bar(0, 106, 107, 104, 105), bar(1, 105, 105.5, 99.5, 100.5), bar(2, 100.5, 104, 99, 103.5), bar(3, 103.5, 104, 101, 103)];
  it("takes two levels that turn on the same candle once", () => {
    const a = runLevel("confirm", level(), turn, T0, NOW)!;
    const b = runLevel("confirm", level({ price: 100.25 }), turn, T0, NOW)!;
    expect(b.entry).toBe(a.entry);
    expect(sameOrder(b, [a])).toBe(true);
    expect(sameOrder(a, [a])).toBe(false);
  });
  it("lets a level posted again the next day be worked once the last order ended unfilled", () => {
    const box = level({ price: 98, priceHigh: 100, box: true });
    const quiet = [bar(0, 106, 107, 105, 106), bar(1, 106, 107, 105, 106)];
    const first = runLevel("limit", box, quiet, T0, NOW)!;
    const next = { ...first, id: "next", seenAt: T0 + 300 };
    expect(sameOrder(next, [first])).toBe(true);
    expect(sameOrder(next, [{ ...first, state: "done", how: "expired", closedAt: T0 + 600 }])).toBe(false);
    expect(sameOrder(next, [{ ...first, state: "done", how: "stop", filledAt: T0, closedAt: T0 + 600 }])).toBe(true);
  });
  it("does not trade a level price opened past the stop of", () => {
    const box = level({ price: 98, priceHigh: 100, box: true });
    const before = Array.from({ length: 6 }, (_, k) => bar(k - 6, 106, 107, 105, 106));
    expect(runLevel("limit", box, [...before, bar(0, 106, 106, 103, 104), bar(1, 90, 97, 89, 96)], T0, NOW)).toMatchObject({ how: "missed", realised: 0 });
  });
});
