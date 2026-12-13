import { describe, expect, it } from "vitest";
import { thinStamps } from "../server/storage";

const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe("thinning old screener snapshots", () => {
  it("keeps the first snapshot of each four hours and drops the rest", () => {
    const t0 = Date.UTC(2026, 10, 1, 0, 3);
    const hourly = Array.from({ length: 12 }, (_, i) => iso(t0 + i * H));
    const drop = thinStamps(hourly, 4 * H);
    expect(drop).toHaveLength(9);
    const kept = hourly.filter((a) => !drop.includes(a));
    expect(kept).toEqual([iso(t0), iso(t0 + 4 * H), iso(t0 + 8 * H)]);
    // Thinned already: nothing more to drop.
    expect(thinStamps(kept, 4 * H)).toEqual([]);
  });

  it("keeps a snapshot written between two hourly ones only if it is the first of its step", () => {
    const t0 = Date.UTC(2026, 10, 1, 4, 0);
    expect(thinStamps([iso(t0 + 9 * 60_000), iso(t0 + 2 * 60_000), "not a date"], 4 * H)).toEqual([iso(t0 + 9 * 60_000)]);
  });

  it("thins the stored snapshots older than the cut, and leaves the newer ones hourly", async () => {
    const { initSchema, screenerStore } = await import("../server/storage");
    await initSchema();
    await screenerStore.clearAll();
    const now = Date.UTC(2026, 11, 13, 12, 0);
    for (let h = 0; h < 10 * 24; h++) {
      const at = iso(now - h * H);
      await screenerStore.saveSnapshot(at, [
        { coin: "BTC", funding: 0.0001, openInterest: 1, volume: 1, mark: 100 },
        { coin: "ETH", funding: 0.0001, openInterest: 1, volume: 1, mark: 10 },
      ]);
    }
    const cut = iso(now - 7 * 24 * H);
    const dropped = await screenerStore.thinSnapshots(cut, 4 * H);
    // The 71 hourly snapshots older than the cut (the one on it stays hourly) become 18, one per four hours.
    expect(dropped).toBe(71 - 18);
    const btc = await screenerStore.snapshotsFor("BTC", iso(now - 11 * 24 * H));
    expect(btc.filter((r) => r.at < cut)).toHaveLength(18);
    expect(btc.filter((r) => r.at >= cut)).toHaveLength(7 * 24 + 1);
    // The week-ago volume is still there to compare with.
    expect((await screenerStore.volumesNear(iso(now - 7 * 24 * H - H), iso(now - 8 * 24 * H))).get("BTC")).toBe(1);
    expect(await screenerStore.thinSnapshots(cut, 4 * H)).toBe(0);
    await screenerStore.clearAll();
  });
});
