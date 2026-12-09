import { describe, expect, it } from "vitest";
import { isInferred, tradeLead } from "../shared/call-sheet-trades";
import type { CoachTrade } from "../shared/call-sheet-view";

// Made-up coaches and prices: nothing here is anyone real.
const plan: CoachTrade = { id: "2026-03-10-zz-btc-p1", source: "zz-alba", instrument: "BTC", status: "planned", side: "long", entry: 48300, stop: 47950, target: 49950, inferred: ["stop"] };

describe("a trade's one line", () => {
  it("uses the line the scan wrote, in whatever words, and labels the trigger on the chart with its side and target", () => {
    const l = tradeLead({ ...plan, headline: "Waiting for a sweep of 48,000 to go long", triggerPrice: 48300, triggerDir: "above" });
    expect(l.text).toBe("Waiting for a sweep of 48,000 to go long");
    expect(l.given).toBe(true);
    expect(l.trigger).toEqual({ price: 48300, dir: "above", label: "above → 49,950" });
    expect(l.stop).toBe(47950);
    expect(l.stopInferred).toBe(true);
    expect(l.rr).toBeCloseTo(1650 / 350);
  });

  it("builds the line from a trigger price when there is none, the side giving the direction", () => {
    const l = tradeLead({ ...plan, side: "short", entry: 50000, stop: 50400, target: 48000, triggerPrice: 50000 });
    expect(l.text).toBe("Short BTC below 50,000 → 48,000");
    expect(l.trigger?.label).toBe("below → 48,000");
  });

  it("falls back to side, entry and target for older trades, with no trigger line", () => {
    expect(tradeLead(plan).text).toBe("Long BTC at 48,300 → 49,950");
    expect(tradeLead(plan).trigger).toBeNull();
    expect(tradeLead({ ...plan, status: "open" }).text).toBe("Long BTC from 48,300 → 49,950");
    expect(tradeLead({ ...plan, entry: undefined, target: undefined, side: "unknown" }).text).toBe("BTC");
  });

  it("takes the first of the targets when there is no single target", () => {
    expect(tradeLead({ ...plan, target: undefined, targets: [49000, 50000] }).target).toBe(49000);
  });
});

describe("inferred prices", () => {
  it("reads the scan's inferred list as well as the note", () => {
    expect(isInferred(plan, "stop")).toBe(true);
    expect(isInferred(plan, "target")).toBe(false);
  });
});
