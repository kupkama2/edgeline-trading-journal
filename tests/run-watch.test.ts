import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

describe.skipIf(!process.env.DATABASE_URL)("the hourly run's watch", () => {
  let store: typeof import("../server/storage")["callSheetStore"];
  let watchRun: typeof import("../server/run-watch")["watchRun"];
  const tell = vi.fn(async (_: string) => true);
  // Winter: Prague is an hour ahead of UTC.
  const at = (hm: string, day = "10") => Date.parse(`2026-01-${day}T${hm}:00Z`);
  const ran = (ms: number) => store.set("meta", "pcRunner", JSON.stringify({ host: "x", lastRunAt: new Date(ms).toISOString() }), new Date(ms).toISOString());
  beforeAll(async () => {
    const storage = await import("../server/storage");
    await storage.initSchema();
    store = storage.callSheetStore;
    ({ watchRun } = await import("../server/run-watch"));
  });
  beforeEach(async () => { tell.mockReset().mockResolvedValue(true); await store.clear(); });
  afterAll(async () => { await store?.clear(); });

  it("says once that it stopped, and once that it is back", async () => {
    await ran(at("12:14"));
    expect(await watchRun(at("13:43"), tell)).toBeNull();
    expect(await watchRun(at("13:45"), tell)).toBe("down");
    expect(await watchRun(at("13:50"), tell)).toBeNull();
    await ran(at("15:20"));
    expect(await watchRun(at("15:22"), tell)).toBe("back");
    expect(await watchRun(at("15:27"), tell)).toBeNull();
    expect(tell.mock.calls.map(([t]) => t)).toEqual([expect.stringContaining("no hourly Discord run since 13:14"), expect.stringContaining("back, 16:20")]);
  });

  it("is silent at night, and in the morning says only what is still so", async () => {
    await ran(at("21:14"));
    // 00:10 and 08:25 in Prague.
    expect(await watchRun(at("23:10"), tell)).toBeNull();
    expect(await watchRun(at("07:25", "11"), tell)).toBeNull();
    expect(await watchRun(at("07:30", "11"), tell)).toBe("down");
    expect(tell.mock.calls[0][0]).toContain("since 10.01. 22:14");
    // Told in the evening, back in the night: said in the morning.
    await ran(at("02:14", "12"));
    expect(await watchRun(at("02:20", "12"), tell)).toBeNull();
    await ran(at("06:14", "12"));
    expect(await watchRun(at("07:31", "12"), tell)).toBe("back");
    // Off and on again within the night: nothing to say.
    await ran(at("06:14", "13"));
    expect(await watchRun(at("07:31", "13"), tell)).toBeNull();
    expect(tell).toHaveBeenCalledTimes(2);
  });

  it("tries again when Telegram did not take it, and says nothing where no run was ever heard of", async () => {
    expect(await watchRun(at("12:00"), tell)).toBeNull();
    expect(tell).not.toHaveBeenCalled();
    await ran(at("09:00"));
    tell.mockResolvedValueOnce(false);
    expect(await watchRun(at("12:00"), tell)).toBeNull();
    expect(await watchRun(at("12:05"), tell)).toBe("down");
  });

  it("does not repeat itself when what it said cannot be saved", async () => {
    await ran(at("09:00"));
    const spy = vi.spyOn(store, "set").mockRejectedValue(new Error("down"));
    try { await expect(watchRun(at("12:00"), tell)).rejects.toThrow("down"); } finally { spy.mockRestore(); }
    expect(tell).not.toHaveBeenCalled();
  });
});
