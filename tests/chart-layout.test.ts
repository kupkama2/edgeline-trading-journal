import { describe, expect, it } from "vitest";
import { DEFAULT_PANES, extraPanes, parseLayout } from "../client/src/lib/chart-layout";
import { barAt, joinLink, sendLink } from "../client/src/lib/chart-link";

describe("chart layout", () => {
  it("counts the panes beside the main chart", () => {
    expect(extraPanes("1")).toBe(0);
    expect(extraPanes("2h")).toBe(1);
    expect(extraPanes("2v")).toBe(1);
    expect(extraPanes("4")).toBe(3);
  });

  it("starts as one chart with three panes ready", () => {
    for (const raw of [null, "", "not json", "[]", '{"layout":"9"}']) {
      const s = parseLayout(raw);
      expect(s.layout).toBe("1");
      expect(s.panes).toEqual(DEFAULT_PANES);
    }
  });

  it("keeps what was saved and mends what is broken", () => {
    const s = parseLayout(JSON.stringify({ layout: "4", panes: [{ symbol: " eth ", tf: "5M", link: false }, { symbol: "bad symbol!", tf: "7x", link: "yes" }] }));
    expect(s.layout).toBe("4");
    expect(s.panes[0]).toEqual({ symbol: "ETH", tf: "5m", link: false });
    // An unreadable market, timeframe or link falls back to that pane's default.
    expect(s.panes[1]).toEqual(DEFAULT_PANES[1]);
    expect(s.panes[2]).toEqual(DEFAULT_PANES[2]);
    expect(s.panes).toHaveLength(3);
  });

  it("round-trips through storage text", () => {
    const s = parseLayout(JSON.stringify({ layout: "2v", panes: [{ symbol: "NQ", tf: "3m", link: true }] }));
    expect(parseLayout(JSON.stringify(s))).toEqual(s);
  });
});

describe("crosshair link", () => {
  const times = [100, 200, 300, 400];
  it("finds the bar that holds a time", () => {
    expect(barAt(times, 100)).toBe(0);
    expect(barAt(times, 299)).toBe(1);
    expect(barAt(times, 300)).toBe(2);
    expect(barAt(times, 450)).toBe(3);
  });
  it("has none before the first bar or well past the last", () => {
    expect(barAt(times, 99)).toBe(-1);
    expect(barAt(times, 501)).toBe(-1);
    expect(barAt([], 100)).toBe(-1);
    expect(barAt([100], 5000)).toBe(0);
  });
  it("tells the other charts of the group, not the sender or other groups", () => {
    const got: Record<string, (number | null)[]> = { a: [], b: [], c: [] };
    const a = { show: (t: number | null) => got.a.push(t) };
    const b = { show: (t: number | null) => got.b.push(t) };
    const c = { show: (t: number | null) => got.c.push(t) };
    const offA = joinLink("g1", a);
    const offB = joinLink("g1", b);
    const offC = joinLink("g2", c);
    sendLink("g1", a, 1234);
    sendLink("g1", a, null);
    expect(got).toEqual({ a: [], b: [1234, null], c: [] });
    offB();
    sendLink("g1", a, 5);
    expect(got.b).toEqual([1234, null]);
    offA();
    offC();
  });
});
