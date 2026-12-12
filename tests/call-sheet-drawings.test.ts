import { describe, expect, it } from "vitest";
import { parseDrawings, toChartDrawings } from "../shared/call-sheet-drawings";

// Made-up drawings: nothing here is anyone's real chart.
describe("a coach's drawings", () => {
  it("keeps well-formed drawings and drops the rest", () => {
    const d = parseDrawings([
      { kind: "line", points: [{ t: "2026-03-10T12:00:00Z", p: 100 }, { t: "2026-03-10T14:00:00Z", p: "110" }], label: "trendline", approx: true },
      { kind: "line", points: [{ t: "2026-03-10T12:00:00Z", p: 100 }] },
      { kind: "spiral", points: [{ t: "2026-03-10T12:00:00Z", p: 100 }] },
      { kind: "text", points: [{ t: "nope", p: 1 }] },
      { kind: "path", points: [{ t: "2026-03-10T12:00:00Z", p: 100 }, { t: "2026-03-10T13:00:00Z", p: 95 }, { t: "2026-03-10T15:00:00Z", p: 120 }], tone: "up" },
      null,
    ]);
    expect(d.map((x) => x.kind)).toEqual(["line", "path"]);
    expect(d[0].points[1].p).toBe(110);
    expect(d[1].points).toHaveLength(3);
    expect(parseDrawings("x")).toEqual([]);
  });

  it("turns them into chart drawings: seconds, a colour by tone, dashed when approximate", () => {
    const c = toChartDrawings(parseDrawings([{ kind: "arrow", tone: "down", approx: true, points: [{ t: "1970-01-01T00:01:40Z", p: 5 }, { t: "1970-01-01T00:03:20Z", p: 4 }] }]), "orange", "green", "red");
    expect(c[0]).toEqual({ kind: "arrow", points: [{ time: 100, price: 5 }, { time: 200, price: 4 }], color: "red", dashed: true });
  });
});
