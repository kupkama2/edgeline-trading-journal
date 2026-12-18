import { describe, expect, it } from "vitest";
import { liveEveryMs } from "../client/src/lib/terminal";

describe("how often live ticks reach the chart", () => {
  it("is fastest on a one-minute chart and slower the longer the bars", () => {
    expect(liveEveryMs(60_000)).toBe(200);
    expect(liveEveryMs(5 * 60_000)).toBe(400);
    expect(liveEveryMs(3600_000)).toBe(700);
    expect(liveEveryMs(4 * 3600_000)).toBe(1000);
    expect(liveEveryMs(86_400_000)).toBe(1000);
  });
  it("falls back to the fast rate when the bar length is unknown", () => {
    expect(liveEveryMs(0)).toBe(200);
  });
});
