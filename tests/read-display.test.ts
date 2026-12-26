import { expect, it } from "vitest";
import { fibGhost, fibLevels, fibLit, quietFib, FIB_MAIN } from "../client/src/components/chart-drawings";
import { tileText, uniqueTracks } from "../client/src/components/market-read";

it("hides standard pocket captions without changing any levels or overriding custom prices", () => {
  for (const rgb of ["255,152,0", "76,141,255"]) {
    const levels = fibLevels(rgb);
    const style = { levels, horzLabelsAlign: "right" };
    expect(quietFib(style)).toBe(true);
    expect(levels.filter(l => l.visible && l.width === 1).map(l => l.coeff)).toEqual(FIB_MAIN);
    expect(quietFib({ ...style, showPrices: true })).toBe(false);
    expect(quietFib({ ...style, levels: levels.filter(l => l.coeff !== 0.757) })).toBe(false);
  }
});
it("leaves the hidden captions out of what a copied fib would keep", () => {
  const style = { levels: fibLevels("255,152,0"), horzLabelsAlign: "right" };
  for (const dressed of [fibLit(style), fibGhost(style)]) expect(dressed).not.toHaveProperty("showCoeffs");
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
