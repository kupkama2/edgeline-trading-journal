import { describe, expect, it } from "vitest";
import { PILOT_RISK, PILOT_RISK_INFERRED, PILOT_START, pilotPlan, pilotStats, pilotTakes, stepPilot, withPosition, type PilotBar, type PilotDoc } from "../shared/pilot";
import type { CoachTrade } from "../shared/call-sheet-view";

// Made-up coach, market and prices.
const T0 = Date.parse("2026-03-02T10:00:00Z");
const s = (min: number) => Math.floor(T0 / 1000) + min * 60;
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
const bar = (min: number, o: number, h: number, l: number, c: number): PilotBar => ({ t: s(min), o, h, l, c });
const trade = (x: Partial<CoachTrade> = {}): CoachTrade => ({ id: "t1", source: "coach-a", instrument: "ABC", status: "planned", side: "long", entry: 100, stop: 95, target: 115, postedAt: iso(0), ...x });
const NOW = T0 + 6 * 3600_000;
const FROM = s(-60);

describe("pilot: what it takes", () => {
  it("risks the full amount on the coach's own numbers, half when something was inferred", () => {
    expect(pilotPlan(trade())).toMatchObject({ tier: 1, risk: PILOT_RISK, entry: 100, stop: 95, target: 115 });
    expect(pilotPlan(trade({ inferred: ["stop"] }))).toMatchObject({ tier: 2, risk: PILOT_RISK_INFERRED });
    expect(pilotPlan(trade({ entryImplied: true }))).toMatchObject({ tier: 2 });
  });
  it("leaves out a trade without a side, an entry or a stop on the right side", () => {
    expect(pilotPlan(trade({ side: undefined }))).toBeNull();
    expect(pilotPlan(trade({ stop: null }))).toBeNull();
    expect(pilotPlan(trade({ stop: 101 }))).toBeNull();
    expect(pilotPlan(trade({ side: "short", stop: 95 }))).toBeNull();
  });
  it("does not take a trade the coach was in before it began, nor a finished one", () => {
    expect(pilotTakes(trade({ status: "open", postedAt: iso(-600) }), FROM, NOW)).toBe(false);
    expect(pilotTakes(trade({ status: "open" }), FROM, NOW)).toBe(true);
    expect(pilotTakes(trade({ status: "win" }), FROM, NOW)).toBe(false);
  });
  it("ignores what the reader moved on his own chart", () => {
    expect(pilotPlan(trade({ own: { stop: 99 } }))?.stop).toBe(95);
  });
});

describe("pilot: one trade through the bars", () => {
  it("waits, fills at the entry, and is stopped for -1R", () => {
    const bars = [bar(5, 104, 105, 102, 103), bar(10, 103, 103, 99, 100), bar(15, 100, 101, 94, 96)];
    const p = stepPilot(null, trade(), bars, FROM, NOW)!;
    expect(p.state).toBe("done");
    expect(p.how).toBe("stop");
    expect(p.filledAt).toBe(s(10));
    expect(p.qty).toBe(20);
    expect(p.r).toBe(-1);
    expect(p.realised).toBe(-100);
  });
  it("fills at the market when price is already through the limit, and skips a trade already past its stop", () => {
    const late = stepPilot(null, trade(), [bar(5, 98, 99, 97, 98), bar(10, 98, 99, 94, 95)], FROM, NOW)!;
    expect(late.entry).toBe(98);
    expect(late.qty).toBeCloseTo(PILOT_RISK / 3);
    expect(late.r).toBe(-1);
    const gone = stepPilot(null, trade(), [bar(5, 90, 91, 89, 90)], FROM, NOW)!;
    expect(gone.how).toBe("missed");
    expect(gone.realised).toBe(0);
  });

  it("takes the target for +3R", () => {
    const p = stepPilot(null, trade(), [bar(5, 101, 101, 99, 100), bar(10, 100, 116, 100, 115)], FROM, NOW)!;
    expect(p.how).toBe("target");
    expect(p.r).toBe(3);
  });
  it("takes the stop when one bar reaches both", () => {
    const p = stepPilot(null, trade(), [bar(5, 101, 101, 99, 100), bar(10, 100, 120, 90, 110)], FROM, NOW)!;
    expect(p.how).toBe("stop");
  });
  it("does not exit in the bar it filled in", () => {
    const p = stepPilot(null, trade(), [bar(5, 101, 120, 90, 100)], FROM, NOW)!;
    expect(p.state).toBe("open");
  });
  it("is out at the open when price gaps through the stop", () => {
    const p = stepPilot(null, trade(), [bar(5, 101, 101, 99, 100), bar(10, 92, 93, 91, 92)], FROM, NOW)!;
    expect(p.exit).toBe(92);
    expect(p.r).toBe(-1.6);
  });
  it("follows the coach's stop to entry", () => {
    const t = trade({ status: "open", openedAt: iso(5), events: [{ at: iso(12), kind: "stop", price: 100 }] });
    const bars = [bar(5, 101, 101, 99, 100), bar(10, 100, 108, 100.5, 107), bar(15, 107, 108, 99.5, 100)];
    const p = stepPilot(null, t, bars, FROM, NOW)!;
    expect(p.how).toBe("stop");
    expect(p.exit).toBe(100);
    expect(p.r).toBe(0);
  });
  it("takes profit where he did, then the rest at the target", () => {
    const t = trade({ status: "open", openedAt: iso(5), events: [{ at: iso(10), kind: "tp", price: 105, pct: 50 }] });
    const bars = [bar(5, 101, 101, 99, 100), bar(10, 104, 106, 103, 105), bar(15, 105, 116, 105, 115)];
    const p = stepPilot(null, t, bars, FROM, NOW)!;
    // Half at +1R, half at +3R.
    expect(p.r).toBe(2);
    expect(p.took).toEqual([iso(10)]);
  });
  it("buys at the market when he is in and price never came back, at the same risk", () => {
    const t = trade({ status: "open", openedAt: iso(5) });
    const p = stepPilot(null, t, [bar(5, 102, 103, 101, 102), bar(10, 102, 103, 101.5, 102.5)], FROM, NOW)!;
    expect(p.state).toBe("open");
    expect(p.chased).toBe(true);
    expect(p.entry).toBe(102);
    expect(p.qty * (102 - 95)).toBeCloseTo(100);
  });
  it("closes with the coach when he calls it", () => {
    const open = stepPilot(null, trade(), [bar(5, 101, 101, 99, 100), bar(10, 100, 104, 100.5, 103)], FROM, NOW)!;
    const p = stepPilot(open, trade({ status: "closed", exit: 104, closedAt: iso(20) }), [bar(15, 103, 105, 102, 104)], FROM, NOW)!;
    expect(p.how).toBe("coach");
    expect(p.r).toBe(0.8);
  });
  it("drops a limit he cancelled, and one nobody filled in a week", () => {
    const w = stepPilot(null, trade(), [bar(5, 104, 105, 102, 103)], FROM, NOW)!;
    expect(w.state).toBe("waiting");
    expect(stepPilot(w, trade({ status: "closed", closedAt: iso(30) }), [], FROM, NOW)!.how).toBe("cancelled");
    expect(stepPilot(w, trade(), [], FROM, NOW + 8 * 86_400_000)!.how).toBe("expired");
  });
  it("reads each bar once", () => {
    const bars = [bar(5, 101, 101, 99, 100), bar(10, 100, 104, 100.5, 103)];
    const a = stepPilot(null, trade(), bars, FROM, NOW)!;
    expect(stepPilot(a, trade(), bars, FROM, NOW)).toEqual(a);
  });
  it("handles a short", () => {
    const t = trade({ side: "short", entry: 100, stop: 104, target: 92 });
    const p = stepPilot(null, t, [bar(5, 99, 100.5, 98, 99), bar(10, 99, 99, 91, 92)], FROM, NOW)!;
    expect(p.how).toBe("target");
    expect(p.r).toBe(2);
  });
});

describe("pilot: the account", () => {
  it("counts each tier apart and leaves unfilled limits out", () => {
    let doc: PilotDoc = { start: PILOT_START, from: FROM, positions: [] };
    const win = stepPilot(null, trade({ id: "a" }), [bar(5, 101, 101, 99, 100), bar(10, 100, 116, 100, 115)], FROM, NOW)!;
    const loss = stepPilot(null, trade({ id: "b", inferred: ["stop"] }), [bar(5, 101, 101, 99, 100), bar(10, 100, 100, 94, 95)], FROM, NOW)!;
    const waiting = stepPilot(null, trade({ id: "c" }), [], FROM, NOW)!;
    const never = stepPilot(waiting, trade({ id: "c" }), [], FROM, NOW + 8 * 86_400_000)!;
    for (const p of [win, loss, never]) doc = withPosition(doc, p);
    const st = pilotStats(doc);
    expect(st.tiers[1]).toMatchObject({ n: 1, wins: 1, r: 3, pnl: 300 });
    expect(st.tiers[2]).toMatchObject({ n: 1, wins: 0, r: -1, pnl: -50 });
    expect(st.equity).toBe(10_250);
  });
});

import { pilotWhy as why } from "../shared/pilot";
describe("pilotWhy", () => {
  const base = { id: "t1", source: "a", instrument: "ABC", side: "long", tier: 1, risk: 100, entry: 10, stop0: 9, stop: 9, target: 12, qty: 100, state: "open", seenAt: 1, checkedTo: 1, left: 1, realised: 0, took: [] } as any;
  it("says nothing for a trade taken as given", () => expect(why(base)).toBeNull());
  it("names what was worked out", () => expect(why({ ...base, tier: 2 }, { id: "t1", source: "a", instrument: "ABC", side: "long", entry: 10, stop: 9, inferred: ["stop"] } as any)).toMatch(/no stop in numbers.*half risk/));
  it("gives the rule a level was traded by", () => expect(why({ ...base, tier: 2, id: "lv:confirm:a:ABC:2026-01-05:10", strategy: "confirm" })).toMatch(/level 10 from above, long.*candle turned/));
  it("adds a market entry", () => expect(why({ ...base, chased: true })).toMatch(/^The coach said he was in/));
});
