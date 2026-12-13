import { describe, expect, it } from "vitest";

describe("the screener's series in memory", () => {
  it("holds at most so many coins, the least recently used let go and read back from the database when wanted", async () => {
    const { initSchema, screenerStore } = await import("../server/storage");
    await initSchema();
    await screenerStore.clearAll();
    const { storedSeries, seriesKept, SERIES_KEPT } = await import("../server/screener");
    const bar = { t: 0, o: 1, h: 1, l: 1, c: 1, v: 1 };
    const n = SERIES_KEPT + 10;
    for (let i = 0; i < n; i++) await screenerStore.saveSeries(`C${i}`, [bar], [bar]);
    for (let i = 0; i < n; i++) await storedSeries(`C${i}`);
    expect(seriesKept()).toBe(SERIES_KEPT);
    // The first one asked for was let go; it is still there to read.
    expect((await storedSeries("C0"))["1h"]).toHaveLength(1);
    expect(seriesKept()).toBe(SERIES_KEPT);
    await screenerStore.clearAll();
  });
});
