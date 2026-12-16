import { describe, expect, it } from "vitest";
import { noted, topHabits, type Habit } from "../client/src/lib/chart-habits";

const day = 86_400_000;
const look = (symbol: string, interval = "15m") => ({ feed: "hyperliquid" as const, symbol, interval });

describe("the charts he opens most", () => {
  it("counts each look and ranks the most looked at first", () => {
    let all: Habit[] = [];
    for (const s of ["AAA", "BBB", "AAA", "CCC", "AAA", "BBB"]) all = noted(all, look(s), 1000);
    expect(topHabits(all, 1000).map((h) => h.symbol)).toEqual(["AAA", "BBB", "CCC"]);
    expect(topHabits(all, 1000, 2)).toHaveLength(2);
  });

  it("an old habit fades: this week's chart outranks one looked at more a month ago", () => {
    let all: Habit[] = [];
    for (let i = 0; i < 4; i++) all = noted(all, look("OLD"), 0);
    all = noted(all, look("NEW"), 30 * day);
    expect(topHabits(all, 30 * day)[0].symbol).toBe("NEW");
  });

  it("a timeframe is its own chart, and the list stays bounded", () => {
    let all: Habit[] = [];
    all = noted(all, look("AAA", "15m"), 0);
    all = noted(all, look("AAA", "1h"), 0);
    expect(all).toHaveLength(2);
    for (let i = 0; i < 100; i++) all = noted(all, look(`S${i}`), i);
    expect(all.length).toBeLessThanOrEqual(60);
  });
});
