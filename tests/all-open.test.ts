import { describe, expect, it } from "vitest";
import { openRank, sortOpen } from "../client/src/components/all-open";

describe("everything on, in order", () => {
  it("puts this market's positions, then its orders, then positions elsewhere, then orders elsewhere", () => {
    const rows = [
      { id: 1, symbol: "ETH", status: "pending", entryTime: "2026-01-01T00:00:00Z" },
      { id: 2, symbol: "BTC", status: "pending", entryTime: "2026-01-01T00:00:00Z" },
      { id: 3, symbol: "SOL", status: "open", entryTime: "2026-01-01T00:00:00Z" },
      { id: 4, symbol: "BTC", status: "open", entryTime: "2026-01-01T00:00:00Z" },
      { id: 5, symbol: "ETH", status: "open", entryTime: "2026-01-02T00:00:00Z" },
    ];
    expect(sortOpen(rows, (t) => t.symbol === "BTC").map((t) => t.id)).toEqual([4, 2, 5, 3, 1]);
    expect(openRank({ status: "open" }, false)).toBe(2);
  });
});
