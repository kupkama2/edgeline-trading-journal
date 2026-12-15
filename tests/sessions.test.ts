import { describe, expect, it } from "vitest";
import { dayBreaks, marketOf, nyOpens, sessionSpans, zonedTime } from "../shared/sessions";

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16);
const at = (s: string) => Date.parse(`${s}:00Z`);

describe("sessions", () => {
  it("places the three windows on a winter weekday", () => {
    // Wednesday 2026-01-14: London on GMT, New York on EST.
    const s = sessionSpans(at("2026-01-14T00:00"), at("2026-01-14T23:59"));
    expect(s.map((x) => [x.kind, iso(x.from), iso(x.to)])).toEqual([
      ["asia", "2026-01-14T00:00", "2026-01-14T09:00"],
      ["london", "2026-01-14T08:00", "2026-01-14T16:30"],
      ["ny", "2026-01-14T14:30", "2026-01-14T21:00"],
    ]);
  });

  it("moves London and New York with their own clock changes", () => {
    // 2026-03-09 (Mon): New York is on EDT already (since 03-08), London not until 03-29.
    const gap = sessionSpans(at("2026-03-09T00:00"), at("2026-03-09T23:59"));
    expect(gap.find((x) => x.kind === "london")!.from).toBe(at("2026-03-09T08:00"));
    expect(gap.find((x) => x.kind === "ny")!.from).toBe(at("2026-03-09T13:30"));
    // 2026-03-30 (Mon): both on summer time.
    const summer = sessionSpans(at("2026-03-30T00:00"), at("2026-03-30T23:59"));
    expect(summer.find((x) => x.kind === "london")!.from).toBe(at("2026-03-30T07:00"));
    expect(summer.find((x) => x.kind === "london")!.to).toBe(at("2026-03-30T15:30"));
    expect(summer.find((x) => x.kind === "asia")!.from).toBe(at("2026-03-30T00:00"));
  });

  it("skips the weekend", () => {
    expect(sessionSpans(at("2026-01-17T00:00"), at("2026-01-18T23:59"))).toEqual([]);
    expect(nyOpens(at("2026-01-17T00:00"), at("2026-01-18T23:59"))).toEqual([]);
  });

  it("starts the futures day at 18:00 New York, Sunday to Thursday, across the DST change", () => {
    // Fri 2026-03-06 to Tue 2026-03-10: no Friday or Saturday break; Sunday 03-08 is the first EDT evening.
    const b = dayBreaks(at("2026-03-06T00:00"), at("2026-03-10T23:59"), "exchange").map(iso);
    expect(b).toEqual(["2026-03-08T22:00", "2026-03-09T22:00", "2026-03-10T22:00"]);
  });

  it("starts the crypto day at midnight UTC, every day", () => {
    expect(dayBreaks(at("2026-01-16T12:00"), at("2026-01-18T12:00"), "crypto").map(iso)).toEqual(["2026-01-17T00:00", "2026-01-18T00:00"]);
  });

  it("marks the New York open on both sides of the clock change", () => {
    expect(nyOpens(at("2026-03-06T00:00"), at("2026-03-09T23:59")).map(iso)).toEqual(["2026-03-06T14:30", "2026-03-09T13:30"]);
    expect(nyOpens(at("2026-11-02T00:00"), at("2026-11-02T23:59")).map(iso)).toEqual(["2026-11-02T14:30"]);
  });

  it("finds a wall-clock time on a clock-change day", () => {
    // London's 2026-10-25: 01:00 BST → 01:00 GMT; 08:00 is GMT.
    expect(iso(zonedTime(2026, 9, 25, 8 * 60, "Europe/London"))).toBe("2026-10-25T08:00");
    expect(iso(zonedTime(2026, 9, 24, 8 * 60, "Europe/London"))).toBe("2026-10-24T07:00");
  });

  it("tells exchange hours from crypto", () => {
    expect(marketOf("ES")).toBe("exchange");
    expect(marketOf("MNQU6")).toBe("exchange");
    expect(marketOf("CME_MINI:NQ1!")).toBe("exchange");
    expect(marketOf("trade:NQ")).toBe("exchange");
    expect(marketOf("BTCUSDT")).toBe("crypto");
    expect(marketOf("BTC")).toBe("crypto");
    expect(marketOf(null)).toBe("crypto");
  });
});
