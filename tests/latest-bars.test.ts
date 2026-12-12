import { describe, expect, it } from "vitest";
import { latestBars } from "../server/terminal";

const MIN = 60_000;
const bar = (t: number, c: number) => ({ t, o: c, h: c, l: c, c });

describe("latestBars", () => {
  it("shares one read while fresh and joins a read on its way", async () => {
    let reads = 0;
    const read = async () => {
      reads++;
      return [bar(Date.now() - MIN, 1)];
    };
    const [a, b] = await Promise.all([latestBars("t|AAA|1h", "1h", read, 60 * MIN), latestBars("t|AAA|1h", "1h", read, 60 * MIN)]);
    expect(reads).toBe(1);
    expect(a).toBe(b);
    await latestBars("t|AAA|1h", "1h", read, 60 * MIN);
    expect(reads).toBe(1);
  });

  it("brings a stale window up to date with only the bars since its last", async () => {
    const asked: [number, number][] = [];
    const t0 = Math.floor(Date.now() / MIN) * MIN;
    let round = 0;
    const read = async (from: number, to: number) => {
      asked.push([from, to]);
      round++;
      return round === 1 ? [bar(t0 - 2 * MIN, 1), bar(t0 - MIN, 2), bar(t0, 3)] : [bar(t0, 4), bar(t0 + MIN, 5)];
    };
    await latestBars("t|BBB|1m", "1m", read, MIN);
    await new Promise((r) => setTimeout(r, 4_100));
    const bars = await latestBars("t|BBB|1m", "1m", read, MIN);
    expect(asked[1][0]).toBe(t0);
    expect(bars.map((k) => k.c)).toEqual([1, 2, 4, 5]);
  }, 10_000);

  it("keeps nothing from a failed read", async () => {
    await expect(latestBars("t|CCC|1h", "1h", async () => Promise.reject(new Error("down")), 60 * MIN)).rejects.toThrow("down");
    const bars = await latestBars("t|CCC|1h", "1h", async () => [bar(1, 9)], 60 * MIN);
    expect(bars[0].c).toBe(9);
  });
});
