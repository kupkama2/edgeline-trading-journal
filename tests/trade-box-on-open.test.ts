import { expect, it } from "vitest";
import { TradeBoxShade } from "../client/src/components/trade-box-shade";

it("knows a point on an open position from empty chart", () => {
  const shade = new TradeBoxShade();
  // One pixel a unit of price, upside down as on a chart.
  shade.attached({ series: { priceToCoordinate: (p: number) => 1000 - p }, chart: {}, requestUpdate() {} } as any);
  const box = { side: "long" as const, entry: 500, stop: 400, target: 800 };
  shade.set([{ ...box, open: { size: 1, partials: [{ price: 700, pct: 50 }] } }], () => 0, () => 560);
  for (const price of [500, 530, 560, 400, 405, 800, 700]) expect(shade.onOpen(1000 - price), String(price)).toBe(true);
  for (const price of [450, 620, 750, 900]) expect(shade.onOpen(1000 - price), String(price)).toBe(false);
  // One that only waits is found by its box.
  shade.set([box], () => 0, () => 560);
  expect(shade.onOpen(500)).toBe(false);
});
