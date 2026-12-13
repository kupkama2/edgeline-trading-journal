import { describe, expect, it } from "vitest";
import { hlPendingEntries, type HlOpenOrder } from "@shared/hyperliquid";

const order = (o: Partial<HlOpenOrder>): HlOpenOrder => ({ coin: "ZZZ", oid: 1, side: "A", limitPx: 110, sz: 2, isTrigger: false, triggerPx: null, orderType: "Limit", reduceOnly: false, isPositionTpsl: false, timestamp: 1, ...o });

describe("resting orders on a coin where a position is held", () => {
  const held = [{ coin: "ZZZ", szi: 1 }];
  it("lists one placed with its own stop and target as a trade of its own", () => {
    const kids = [order({ oid: 2, side: "B", isTrigger: true, triggerPx: 115, orderType: "Stop Market", reduceOnly: true }), order({ oid: 3, side: "B", isTrigger: true, triggerPx: 100, orderType: "Take Profit Market", reduceOnly: true })];
    const [e] = hlPendingEntries([order({ children: kids })], held);
    expect(e).toMatchObject({ side: "short", price: 110, stop: 115, targets: [100] });
  });
  it("leaves out a bare order, which only adds to or closes the position", () => {
    expect(hlPendingEntries([order({})], held)).toEqual([]);
  });
});

describe("a position's stops", () => {
  it("keeps the whole-position stop as the master and a share's stop as a partial", async () => {
    const { splitStops } = await import("@shared/hyperliquid");
    const stop = (oid: number, px: number, sz: number) => order({ oid, side: "A", isTrigger: true, triggerPx: px, orderType: "Stop Market", reduceOnly: true, sz });
    const { master, partials } = splitStops([stop(1, 90, 2), stop(2, 104, 1), stop(3, 101, 0.5)], "ZZZ", true, 2);
    expect(master.map((o) => o.oid)).toEqual([1]);
    // Nearest the price first: the tightest share's stop leads.
    expect(partials.map((o) => o.oid)).toEqual([2, 3]);
  });
});
