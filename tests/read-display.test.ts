import { expect, it } from "vitest";
import { fibLane, primaryFib } from "../client/src/lib/fib-labels";
import { tileText, uniqueTracks } from "../client/src/components/market-read";

it("keeps the two entry labels and reveals all six on inspection without changing price", () => {
  const levels = [0.382, 0.618, 0.66, 0.7275, 0.757, 0.786];
  expect(levels.filter(primaryFib)).toEqual([0.618, 0.786]);
  const resting: number[][] = [];
  expect(fibLane(resting, 100, 300, false, true)).toBe(0);
  expect(fibLane(resting, 110, 300, false, true)).toBe(1);
  expect(fibLane(resting, 105, 300, false, false)).toBeNull();
  expect(fibLane(resting, 140, 300, false, false)).toBe(0);
  const lit: number[][] = [];
  expect(levels.map(c => fibLane(lit, c * 20, 300, true, primaryFib(c)))).toEqual([0,1,2,3,4,5]);
  expect(fibLane(lit, 10, 30, true, false)).toBeNull();
});
it("keeps the direction score available on a ranging tile", () => {
  const read = { reg: -1 as const, score: 61, rpos: 0.92 };
  expect(tileText(read)).toBe("↔ high");
  expect(tileText(read, true)).toBe("↔ +61");
  expect(tileText({...read, rpos: 0.12})).toBe("↔ low");
  expect(tileText({...read, rpos: 0.45})).toBe("↔ mid");
});
it("hover wins over a faded copy without hiding a different timeframe", () => {
  const ma = { ms: 3600000, label: "MA200", points: [], dotted: true };
  const daily = { ...ma, ms: 86400000 };
  expect(uniqueTracks({ curves: [{...ma, fade: 0.2}, daily, ma], lines: [], band: null }).curves).toEqual([ma, daily]);
});
