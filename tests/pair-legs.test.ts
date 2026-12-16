import { describe, expect, it } from "vitest";
import { pairLegs, parseUserFills } from "@shared/hyperliquid";

const fill = (coin: string, side: "B" | "A", time: number, startPosition: number, builderFee?: string) => ({ coin, px: "10", sz: "1", side, time, startPosition: String(startPosition), dir: "", closedPnl: "0", fee: "0", tid: time, oid: time, ...(builderFee ? { builderFee } : {}) });

describe("pairLegs", () => {
  it("calls a long and a short opened together through a builder a pair", () => {
    const fills = parseUserFills([fill("AAA", "B", 1_000, 0, "0.01"), fill("BBB", "A", 31_000, 0, "0.01")]);
    expect(Array.from(pairLegs([{ coin: "AAA", szi: 1 }, { coin: "BBB", szi: -1 }], fills)).sort()).toEqual(["AAA", "BBB"]);
  });
  it("does not for the same side, a late second leg, or an order placed without a builder", () => {
    const held = [{ coin: "AAA", szi: 1 }, { coin: "BBB", szi: -1 }];
    expect(pairLegs([{ coin: "AAA", szi: 1 }, { coin: "BBB", szi: 1 }], parseUserFills([fill("AAA", "B", 1_000, 0, "0.01"), fill("BBB", "B", 2_000, 0, "0.01")])).size).toBe(0);
    expect(pairLegs(held, parseUserFills([fill("AAA", "B", 1_000, 0, "0.01"), fill("BBB", "A", 500_000, 0, "0.01")])).size).toBe(0);
    expect(pairLegs(held, parseUserFills([fill("AAA", "B", 1_000, 0, "0.01"), fill("BBB", "A", 2_000, 0)])).size).toBe(0);
  });
  it("reads the fill that began the position held now, not an older one", () => {
    const fills = parseUserFills([fill("AAA", "B", 1_000, 0, "0.01"), fill("BBB", "A", 2_000, 0, "0.01"), fill("AAA", "A", 3_000, 1), fill("AAA", "B", 900_000, 0)]);
    expect(pairLegs([{ coin: "AAA", szi: 1 }, { coin: "BBB", szi: -1 }], fills).size).toBe(0);
  });
});

import { pairGroups } from "@shared/hyperliquid";

describe("pairGroups", () => {
  const fill = (coin: string, time: number, viaBuilder = false) => ({ coin, time, startPosition: 0, viaBuilder }) as any;
  const leg = (coin: string, szi: number, bare = true, cross: boolean | undefined = true) => ({ coin, szi, bare, cross });

  it("takes a long against a basket of shorts, opened one after another without stops, as one pair", () => {
    const held = [leg("AAA", 5), leg("BBB", -1), leg("CCC", -2), leg("DDD", -3)];
    const fills = [fill("AAA", 1_000), fill("BBB", 61_000), fill("CCC", 121_000), fill("DDD", 500_000)];
    const g = pairGroups(held, fills);
    expect(Array.from(g.keys()).sort()).toEqual(["AAA", "BBB", "CCC", "DDD"]);
    expect(new Set(g.values())).toEqual(new Set(["pair:1000"]));
  });
  it("does not take two bare positions by hand, a leg with a stop, or an isolated leg for a pair", () => {
    expect(pairGroups([leg("AAA", 5), leg("BBB", -1)], [fill("AAA", 1_000), fill("BBB", 2_000)]).size).toBe(0);
    expect(pairGroups([leg("AAA", 5), leg("BBB", -1, false), leg("CCC", -1)], [fill("AAA", 1_000), fill("BBB", 2_000), fill("CCC", 3_000)]).size).toBe(0);
    expect(pairGroups([leg("AAA", 5), leg("BBB", -1, true, false), leg("CCC", -1)], [fill("AAA", 1_000), fill("BBB", 2_000), fill("CCC", 3_000)]).size).toBe(0);
  });
  it("lets a leg on a builder's own book be isolated", () => {
    const g = pairGroups([leg("dex:AAA", 5, true, false), leg("BBB", -1), leg("CCC", -1)], [fill("dex:AAA", 1_000), fill("BBB", 2_000), fill("CCC", 3_000)]);
    expect(g.size).toBe(3);
  });
  it("takes a bare long opened the day before a basket of shorts as its hedge, a short with a stop in the basket included", () => {
    const h = 3600_000;
    const g = pairGroups(
      [leg("dex:AAA", 5, true, false), leg("BBB", -1, false), leg("CCC", -1), leg("DDD", -1), leg("EEE", -1)],
      [fill("dex:AAA", 1_000), fill("BBB", 12 * h), fill("CCC", 12 * h), fill("DDD", 12 * h), fill("EEE", 12 * h)],
    );
    expect(g.size).toBe(5);
    expect(new Set(g.values()).size).toBe(1);
  });
  it("leaves a long opened more than a day before the basket, or one with a stop, on its own", () => {
    const h = 3600_000;
    const shorts = [leg("CCC", -1), leg("DDD", -1), leg("EEE", -1)];
    const at = [fill("CCC", 30 * h), fill("DDD", 30 * h), fill("EEE", 30 * h)];
    expect(pairGroups([leg("AAA", 5), ...shorts], [fill("AAA", 1_000), ...at]).has("AAA")).toBe(false);
    expect(pairGroups([leg("AAA", 5, false), ...shorts], [fill("AAA", 20 * h), ...at]).size).toBe(0);
  });
  it("keeps two legs placed through another interface, and splits baskets opened far apart", () => {
    expect(pairGroups([leg("AAA", 5, false), leg("BBB", -1, false)], [fill("AAA", 1_000, true), fill("BBB", 30_000, true)]).size).toBe(2);
    const g = pairGroups([leg("AAA", 5), leg("BBB", -1), leg("CCC", -1), leg("DDD", 2), leg("EEE", -1), leg("FFF", -1)], [fill("AAA", 0), fill("BBB", 1_000), fill("CCC", 2_000), fill("DDD", 5_000_000), fill("EEE", 5_001_000), fill("FFF", 5_002_000)]);
    expect(g.get("AAA")).toBe("pair:0");
    expect(g.get("DDD")).toBe("pair:5000000");
  });
});
