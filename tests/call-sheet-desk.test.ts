import { describe, expect, it } from "vitest";
import type { CandleDoc } from "../shared/call-sheet";
import { aggregateBars, findCoach, postedRR, resolveSearch } from "../shared/call-sheet-desk";
import type { CallCtx } from "../shared/call-sheet-view";

const ctx: CallCtx = {
  calls: [{ id: "a", date: "2026-03-10", source: "grp-alpha", items: [{ instrument: "BTC" }, { instrument: "ES" }] }],
  trades: [{ id: "t", source: "grp-beta", instrument: "SOL", status: "open" }],
  candles: {},
  sources: { "grp-alpha": { name: "Alpha Trader", short: "ALP" }, "grp-beta": { name: "Beta Desk", short: "BET" } },
  hidden: new Set(),
  tiers: {},
  untracked: { trades: new Set(), coaches: new Set() },
  now: Date.parse("2026-03-10T12:00:00Z"),
};

describe("the Call sheet search", () => {
  it("finds a coach by short code, whole name or part of it, the exact hit first", () => {
    expect(findCoach(ctx, "bet")).toBe("grp-beta");
    expect(findCoach(ctx, "alpha trader")).toBe("grp-alpha");
    expect(findCoach(ctx, "desk")).toBe("grp-beta");
    expect(findCoach(ctx, "x")).toBeNull();
  });
  it("opens a known symbol, a symbol by its name, a coach, or takes the text as a symbol", () => {
    expect(resolveSearch(ctx, "btc")).toEqual({ kind: "symbol", id: "BTC" });
    expect(resolveSearch(ctx, "bitcoin")).toEqual({ kind: "symbol", id: "BTC" });
    expect(resolveSearch(ctx, "Beta")).toEqual({ kind: "coach", id: "grp-beta" });
    expect(resolveSearch(ctx, "nvda")).toEqual({ kind: "symbol", id: "NVDA" });
    expect(resolveSearch(ctx, "  ")).toBeNull();
  });
});

describe("a posted trade", () => {
  it("has a reward to risk only with entry, stop and target", () => {
    expect(postedRR({ id: "t", source: "s", instrument: "X", status: "open", entry: 100, stop: 90, target: 130 })).toBe(3);
    expect(postedRR({ id: "t", source: "s", instrument: "X", status: "open", entry: 100, stop: 90 })).toBeNull();
  });
});

describe("bars folded into a longer timeframe", () => {
  it("keeps the first open, the extremes and the last close of each bucket", () => {
    const cd: CandleDoc = { instrument: "X", tf: 900, t: [0, 900, 1800, 3600], o: [10, 11, 12, 13], h: [12, 15, 13, 14], l: [9, 10, 8, 12], c: [11, 12, 13, 14], updatedAt: 4500, fetchedAt: 0 };
    const h = aggregateBars(cd, 3600);
    expect(h).toMatchObject({ tf: 3600, t: [0, 3600], o: [10, 13], h: [15, 14], l: [8, 12], c: [13, 14] });
  });
});

describe("a feed time", () => {
  it("reads text, seconds and milliseconds alike", async () => {
    const { feedMs } = await import("../shared/call-sheet-desk");
    const ms = Date.parse("2026-03-10T08:00:00Z");
    expect(feedMs("2026-03-10T08:00:00Z")).toBe(ms);
    expect(feedMs(ms)).toBe(ms);
    expect(feedMs(ms / 1000)).toBe(ms);
    expect(Number.isNaN(feedMs(undefined))).toBe(true);
  });
});
