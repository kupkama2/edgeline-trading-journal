import { describe, expect, it } from "vitest";
import { exitTriggersFor, type HlOpenOrder } from "../shared/hyperliquid";

const o = (oid: number, side: "A" | "B", orderType: string, extra: Partial<HlOpenOrder> = {}): HlOpenOrder => ({
  coin: "BTC", oid, side, limitPx: null, sz: 0.1, isTrigger: true, triggerPx: 100, orderType, reduceOnly: true, isPositionTpsl: false, timestamp: oid, ...extra,
});

describe("exitTriggersFor", () => {
  const book = [
    o(1, "A", "Stop Market"),
    o(2, "B", "Stop Market"), // left by a short: not a long's stop
    o(3, "A", "Take Profit Market"),
    o(4, "A", "Stop Market", { coin: "ETH" }),
    o(5, "A", "Limit", { isTrigger: false }),
    o(6, "A", "Stop Market", { reduceOnly: false }),
  ];
  it("takes a long's sell stops only", () => {
    expect(exitTriggersFor(book, "BTC", true, "sl").map((x) => x.oid)).toEqual([1]);
  });
  it("takes a short's buy stops only", () => {
    expect(exitTriggersFor(book, "BTC", false, "sl").map((x) => x.oid)).toEqual([2]);
  });
  it("takes targets on the closing side", () => {
    expect(exitTriggersFor(book, "BTC", true, "tp").map((x) => x.oid)).toEqual([3]);
    expect(exitTriggersFor(book, "BTC", false, "tp")).toEqual([]);
  });
});
