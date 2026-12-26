import { expect, it } from "vitest";
import { inspectSwing, pivots, structureRead } from "../shared/terminal-inspection";
import { openBasis, stopTitle } from "../client/src/lib/stop-title";

const bars = (values: number[]) => values.map((c,t) => ({t,c,o:c,h:c,l:c}));
const sample = bars([10,9,8,7,6,5,6,7,8,11,13,15,12,10,9,8,6,5,7,8,9,10,11,12,11,10,9,8,7,6]);

it("uses the last confirmed opposing leg without letting the live candle confirm a new pivot", () => {
  expect(pivots(sample.slice(0,-1)).at(-1)?.t).toBe(17);
  const long = inspectSwing(sample,[],"long",11.3)!;
  expect([long.start.t,long.end.t]).toEqual([11,17]);
  expect(long.lines.slice(0,6).map(l => l.price)).toEqual([8.82,11.18,11.6,12.275,12.57,12.86].map(x => expect.closeTo(x)));
  expect(long.cue).toBe("Entry inside resistance");
  expect(long.lines.every(l => !l.title && l.src === "inspection")).toBe(true);
  const short = inspectSwing(sample,[],"short")!;
  expect([short.start.t,short.end.t]).toEqual([17,23]);
  expect(inspectSwing(sample.slice(0,6),[])).toBeNull();
  expect(structureRead(sample)).toContain("LH");
});

it("checks actual zone intersection and excludes earlier coach calls", () => {
  const level = {...inspectSwing(sample,[])!.lines[0], price:11, priceHigh:11.5, src:"desk"};
  const swing = inspectSwing(sample,[level,{...level,earlier:true,src:"old"}],"long")!;
  expect(swing.zones.map(z => z.names)).toEqual([["desk"],[]]);
});

it("requires a lower timeframe close beyond the 200 before confirming a reclaim", () => {
  const day = bars([...Array(120).fill(10),12,2]);
  expect(structureRead(day,bars([...Array(200).fill(10),9,15]))).toContain("pending");
  expect(structureRead(day,bars([...Array(200).fill(10),11,9]))).toContain("confirmed");
});

it("estimates remaining gross P&L with the original stop and omits unavailable risk", () => {
  const basis = {long:true,entry:100,stop:95,size:2};
  expect(stopTitle(105,basis)).toContain("+1.0R");
  expect(stopTitle(105,{...basis,long:false})).toContain("−1.0R");
  expect(stopTitle(100,basis)).toContain("+0.0R");
  expect(stopTitle(100,{...basis,stop:null})).not.toContain("R");
  expect(stopTitle(100)).toBe("SL");
  expect(stopTitle(105,basis,true)).toBe("SL · +1.0R");
});

it("counts an open trade from its average entry and what is left, and a waiting one not at all", () => {
  const t = { status: "open", direction: "long", entryPrice: 100, initialStop: 90, size: 1, sizeUnit: "base", pointValue: null,
    fills: [{ kind: "add", price: 110, size: 1, time: "2026-01-01T00:00Z" }] } as any;
  expect(openBasis(t)).toMatchObject({ entry: 105, size: 2, stop: 90, long: true });
  // Moving a waiting stop on Hyperliquid re-sizes the order to the same risk.
  expect(openBasis({ ...t, status: "pending" })).toBeUndefined();
});
