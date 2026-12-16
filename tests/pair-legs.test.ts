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
