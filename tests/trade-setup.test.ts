import { describe, expect, it } from "vitest";
import { validSetup } from "../client/src/lib/trade-setup";
import { swapOldPositionColours } from "../client/src/lib/position-colours";

describe("a trade handed to the order ticket", () => {
  it("is taken when the stop is on the losing side, and loses a target that is behind the entry", () => {
    expect(validSetup({ coin: "BTC", side: "long", entry: 100, stop: 95, target: 110, from: "drawn" })).toMatchObject({ entry: 100, stop: 95, target: 110 });
    expect(validSetup({ coin: "BTC", side: "short", entry: 100, stop: 105, target: 104, from: "ai" })?.target).toBeNull();
    expect(validSetup({ coin: "BTC", side: "long", entry: 100, stop: 95, target: null, from: "chat" })?.target).toBeNull();
  });
  it("is refused with the stop on the wrong side, a missing price or no market", () => {
    expect(validSetup({ coin: "BTC", side: "long", entry: 100, stop: 105, target: 110, from: "drawn" })).toBeNull();
    expect(validSetup({ coin: "BTC", side: "short", entry: 100, stop: 95, target: 90, from: "drawn" })).toBeNull();
    expect(validSetup({ coin: "BTC", side: "long", entry: NaN, stop: 95, target: null, from: "drawn" })).toBeNull();
    expect(validSetup({ coin: "", side: "long", entry: 100, stop: 95, target: null, from: "drawn" })).toBeNull();
  });
});

describe("positions drawn in the old colours", () => {
  const grey = "#636363";
  const blue = "#0C3299";
  const d = (kind: string, targetColor: string, stopColor: string, extra: object = {}) => ({ id: "a", kind, points: [], style: { targetColor, stopColor, ...extra } });
  const swap = (list: unknown[]) => JSON.parse(swapOldPositionColours(JSON.stringify(list)));
  it("take the new ones: the target grey and the stop blue, long or short", () => {
    const out = swap([d("long-position", blue, grey), d("short-position", blue, grey)]);
    expect(out[0].style).toMatchObject({ targetColor: grey, stopColor: blue });
    expect(out[1].style).toMatchObject({ targetColor: grey, stopColor: blue });
  });
  it("are left alone when already new, recoloured, templated, or not a position, and a second pass changes nothing", () => {
    const list = [d("long-position", grey, blue), d("short-position", grey, blue), d("long-position", "#ff0000", grey), d("short-position", blue, grey, { edgelineTemplate: "Mine" }), d("rectangle", blue, grey)];
    expect(swap(list)).toEqual(list);
    const once = swapOldPositionColours(JSON.stringify([d("long-position", blue, grey)]));
    expect(swapOldPositionColours(once)).toBe(once);
    expect(swapOldPositionColours("not json")).toBe("not json");
  });
  it("lets a pegged entry come without a stop, which is then his to set", () => {
    expect(validSetup({ coin: "BTC", side: "long", entry: 100, stop: 0, target: null, from: "chat", peg: "fib:7:0.66" })).toMatchObject({ entry: 100, stop: 0, peg: "fib:7:0.66" });
    expect(validSetup({ coin: "BTC", side: "long", entry: 100, stop: 0, target: null, from: "chat" })).toBeNull();
  });
});
