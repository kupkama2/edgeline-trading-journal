import { describe, expect, it } from "vitest";
import { PILOT_RISK, PILOT_RISK_INFERRED, PILOT_START, bookOf, coachRisk, gotInSince, inView, netOf, newPosition, pilotPlan, pilotReasons, pilotTakes, pricedAs, stepPilot, voidOf, tally, wasFilled, wayOf, withPosition, type PilotBar, type PilotDoc, type PilotFunding, type PilotPos } from "../shared/pilot";
import type { CoachTrade } from "../shared/call-sheet-view";

// Made-up coach, market and prices.
const T0 = Date.parse("2026-03-02T10:00:00Z");
const s = (min: number) => Math.floor(T0 / 1000) + min * 60;
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
const bar = (min: number, o: number, h: number, l: number, c: number): PilotBar => ({ t: s(min), o, h, l, c });
const trade = (x: Partial<CoachTrade> = {}): CoachTrade => ({ id: "t1", source: "coach-a", instrument: "ABC", status: "planned", side: "long", entry: 100, stop: 95, target: 115, postedAt: iso(0), ...x });
const NOW = T0 + 6 * 3600_000;
const FROM = s(-60);
/** A trade read the minute it was posted, moved through the bars since. */
const follow = (t: CoachTrade, bars: PilotBar[], from: number, now: number, src?: string, rates?: PilotFunding[]): PilotPos | null => stepPilot(newPosition(t, s(0), s(0), src), t, bars, from, now, src, rates);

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
  it("fills nothing on prices from before it had read the trade", () => {
    const p = stepPilot(null, trade(), [bar(5, 101, 101, 99, 100), bar(10, 100, 116, 100, 115)], FROM, NOW)!;
    expect(p).toMatchObject({ state: "waiting", seenAt: s(0), checkedTo: Math.floor(NOW / 1000) });
  });
  it("ignores what the reader moved on his own chart", () => {
    expect(pilotPlan(trade({ own: { stop: 99 } }))?.stop).toBe(95);
  });
});

describe("pilot: a size for each coach", () => {
  const take = (t: CoachTrade, pos: PilotPos | null, bars: PilotBar[], full: number) => stepPilot(pos ?? newPosition(t, s(0), s(0)), t, bars, FROM, NOW, undefined, [], full)!;
  it("is the owner's for that coach, the usual one for the rest and for anything that is no amount", () => {
    const sizes = { "coach-a": 500, "coach-b": "500", "coach-c": -5, "coach-d": 1e9, "coach-e": NaN };
    expect(coachRisk(sizes, "coach-a")).toBe(500);
    for (const id of ["coach-b", "coach-c", "coach-d", "coach-e", "coach-f", "constructor"]) expect(coachRisk(sizes, id)).toBe(PILOT_RISK);
    expect(coachRisk(null, "coach-a")).toBe(PILOT_RISK);
    expect([9, 10, 1000, 1001].map((x) => coachRisk({ "coach-a": x }, "coach-a"))).toEqual([PILOT_RISK, 10, 1000, PILOT_RISK]);
  });
  it("records what a trade really risks when its stop is too close for the coach's whole size", () => {
    // 20 times the account is $200,000: 2,000 at 100, and with a stop 0.1 away that is $200.
    const p = take(trade({ stop: 99.9 }), null, [bar(5, 101, 101, 99.95, 100)], 500);
    expect(p.state).toBe("open");
    expect(p.qty).toBeCloseTo(2000);
    expect(p.risk).toBeCloseTo(200);
  });
  it("sizes a trade taken from here on, half of it when something was inferred, the same in R", () => {
    const bars = [bar(5, 101, 101, 99, 100), bar(10, 100, 116, 100, 115)];
    expect(take(trade(), null, bars, 500)).toMatchObject({ risk: 500, qty: 100, realised: 1500, r: 2.99 });
    expect(take(trade({ inferred: ["stop"] }), null, bars, 500)).toMatchObject({ risk: 250, qty: 50 });
  });
  it("is given to an order still waiting when it changes, never to a trade that is on", () => {
    const waiting = take(trade(), null, [bar(5, 104, 105, 102, 103)], 100);
    expect(waiting).toMatchObject({ state: "waiting", risk: 100 });
    const on = take(trade(), waiting, [bar(10, 103, 103, 99, 100)], 500);
    expect(on).toMatchObject({ state: "open", risk: 500, qty: 100 });
    expect(take(trade(), on, [bar(15, 100, 101, 99, 100)], 50)).toMatchObject({ state: "open", risk: 500, qty: 100 });
  });
});

describe("pilot: one trade through the bars", () => {
  it("waits, fills at the entry, and is stopped for a little more than -1R once it has paid", () => {
    const bars = [bar(5, 104, 105, 102, 103), bar(10, 103, 103, 99, 100), bar(15, 100, 101, 94, 96)];
    const p = follow(trade(), bars, FROM, NOW)!;
    expect(p).toMatchObject({ state: "done", how: "stop", filledAt: s(10), qty: 20, realised: -100 });
    // In: 2,000 at the maker's 0.015%. Out: 1,900 at the taker's 0.045%, and 0.03% slippage.
    expect(p.fees).toBeCloseTo(0.3 + 0.855, 1);
    expect(p.slip).toBeCloseTo(0.57, 2);
    expect(p.r).toBe(-1.02);
  });
  it("does not buy a breakout early: an entry above the market waits for price to get there", () => {
    const t = trade({ entry: 100, stop: 95 });
    expect(follow(t, [bar(5, 98, 99, 97, 98)], FROM, NOW)).toMatchObject({ state: "waiting", via: "stop" });
    const p = follow(t, [bar(5, 98, 99, 97, 98), bar(10, 98, 101, 98, 100.5)], FROM, NOW)!;
    expect(p).toMatchObject({ state: "open", entry: 100, filledAt: s(10) });
    // Gapped over: filled where it opened, not at a price that never traded.
    expect(follow(t, [bar(5, 98, 99, 97, 98), bar(10, 102, 103, 101, 102)], FROM, NOW)!.entry).toBe(102);
  });
  it("waits for the first of two steps before anything else counts", () => {
    // A short under 98 once price has been above 104: under it before that is not the trade.
    const t = trade({ side: "short", entry: 98, stop: 105, target: 88, firstPrice: 104, firstDir: "above" });
    const early = [bar(5, 101, 101, 97, 99), bar(10, 99, 103, 97, 101)];
    expect(follow(t, early, FROM, NOW)).toMatchObject({ state: "waiting" });
    const swept = [...early, bar(15, 101, 104.5, 97, 102)];
    expect(follow(t, swept, FROM, NOW)).toMatchObject({ state: "waiting", first: bar(15, 0, 0, 0, 0).t });
    expect(follow(t, [...swept, bar(20, 102, 102, 97.5, 97.6)], FROM, NOW)).toMatchObject({ state: "open", entry: 98 });
    // Moved by him since: waited for anew.
    const moved = stepPilot(follow(t, swept, FROM, NOW)!, { ...t, firstPrice: 104.2 } as CoachTrade, [bar(20, 102, 102, 97.5, 97.6)], FROM, NOW)!;
    expect(moved.state).toBe("waiting");
    expect(moved.first).toBeUndefined();
  });
  it("goes in with a coach who says he is in, whatever the plan still waited for", () => {
    const plan = { entry: 100, stop: 90, target: 120, firstPrice: 98, firstDir: "below", triggerPrice: 100, triggerDir: "above" } as Partial<CoachTrade>;
    const waiting = follow(trade(plan), [bar(5, 104, 105, 101, 103)], FROM, NOW)!;
    expect(waiting.state).toBe("waiting");
    // Neither the dip nor the reclaim has been.
    const next = [bar(10, 102, 103, 101, 102), bar(15, 102, 103, 101, 102)];
    expect(stepPilot(waiting, trade({ ...plan, entry: 102, status: "open", openedAt: iso(12) }), next, FROM, NOW)).toMatchObject({ state: "open", entry: 102, filledAt: s(15), chased: true });
    expect(stepPilot(waiting, trade({ ...plan, status: "open" }), next, FROM, NOW)).toMatchObject({ state: "open", filledAt: s(10) });
    expect(stepPilot(waiting, trade(plan), next, FROM, NOW)!.state).toBe("waiting");
    expect(stepPilot(waiting, trade({ ...plan, status: "open", resolvedBy: "price" } as never), next, FROM, NOW)!.state).toBe("waiting");
    // Nor does the price that would have ended the plan, there before his dip, keep it from him.
    const two = { ...plan, offPrice: 110 } as Partial<CoachTrade>;
    const off = follow(trade(two), [bar(5, 104, 111, 101, 103)], FROM, NOW)!;
    expect(off).toMatchObject({ state: "waiting", off: 110 });
    expect(stepPilot(off, trade({ ...two, entry: 102, status: "open", openedAt: iso(12) }), next, FROM, NOW)).toMatchObject({ state: "open", filledAt: s(15) });
  });
  it("takes a plan it had let go again once the coach is in, once, and not on a price replay's word", () => {
    const plan = { expiresAt: iso(8) } as Partial<CoachTrade>;
    const gone = follow(trade(plan), [bar(5, 104, 105, 102, 103), bar(10, 103, 104, 102, 103)], FROM, NOW)!;
    expect(gone).toMatchObject({ state: "done", how: "expired" });
    const inNow = trade({ ...plan, status: "open", openedAt: iso(20) });
    expect(gotInSince(gone, inNow, NOW)).toBe(true);
    expect(gotInSince(gone, trade(plan), NOW)).toBe(false);
    expect(gotInSince(gone, { ...inNow, openedAt: iso(0) }, NOW)).toBe(false);
    // In before the plan ran out, and read after.
    expect(gotInSince(gone, { ...inNow, openedAt: iso(5) }, NOW)).toBe(true);
    expect(gotInSince(gone, { ...inNow, resolvedBy: "price" } as CoachTrade, NOW)).toBe(false);
    expect(gotInSince(gone, inNow, NOW + 86_400_000)).toBe(false);
    // Past his stop as it was joined: let go for good.
    const missed = follow(inNow, [bar(25, 94, 94, 93, 94)], FROM, NOW)!;
    expect(missed.how).toBe("missed");
    expect(gotInSince(missed, inNow, NOW)).toBe(false);
    // One that was on and is over is over.
    const stopped = follow(trade(), [bar(5, 101, 101, 99, 100), bar(10, 100, 100, 94, 94)], FROM, NOW)!;
    expect(gotInSince(stopped, inNow, NOW)).toBe(false);
  });
  it("reads the price that ends a two-step plan, and does not enter once it came first", () => {
    const t = trade({ side: "long", entry: 100, stop: 95, target: 110, firstPrice: 99, firstDir: "below", trigger: "15m close back above 100 after the dip to ~99; only if it drops there before taking out 110" });
    expect(voidOf(t)).toEqual({ price: 110, dir: "above" });
    const says = (trigger: string, x: object = {}) => voidOf({ ...t, trigger, ...x } as CoachTrade);
    expect(voidOf({ ...t, firstPrice: 46500, trigger: "only if BTC drops there before taking out 51,100" } as CoachTrade)?.price).toBe(51100);
    expect(voidOf({ ...t, firstPrice: 46500, trigger: "only a long if we dip before reaching 51.1k." } as CoachTrade)?.price).toBe(51100);
    for (const x of ["only before taking 110% of it", "only before breaking 150m high", "only before reaching 98", "only before the close", "back above 100", "only before taking out 1100", "only before touching the 110 EMA", "only before taking 110 points", "dip to 99 before taking out 110", "doesn't matter if it dips before taking out 110"]) expect(says(x), x).toBeNull();
    expect(says("only if it drops to 98.5 before taking out 110.5")?.price).toBe(110.5);
    // The owner's condition may lie past the coach's ending price: that one still ends it.
    expect(says("4h close above 112", { condBy: "you", triggerPrice: 112, triggerDir: "above", coachTrigger: "only if it dips before taking out 110" })?.price).toBe(110);
    // His own entry or trigger is not what ends it.
    expect(says("only if it dips to 99 before breaking above 100")).toBeNull();
    expect(says("only if it dips before breaking 102", { triggerPrice: 103, triggerDir: "above" })).toBeNull();
    expect(says("", { offPrice: 100 })).toBeNull();
    expect(says("", { offPrice: 108 })?.price).toBe(108);
    expect(says("before taking out 110", { firstPrice: undefined })).toBeNull();
    // The owner's own condition stands in for the coach's; his first step and its end stay.
    expect(says("4h close above 101", { condBy: "you", coachTrigger: "only before taking out 110" })?.price).toBe(110);
    const dip = bar(10, 101, 101, 98.5, 99.5);
    const up = bar(15, 99.5, 101, 99.5, 101);
    expect(follow(t, [bar(5, 104, 105, 103, 104), dip, up], FROM, NOW)).toMatchObject({ state: "open" });
    expect(follow(t, [bar(5, 104, 110, 103, 104), dip, up], FROM, NOW)).toMatchObject({ state: "waiting", off: 110 });
    // The dip first: the plan is on, whatever comes after.
    expect(follow(t, [dip, bar(12, 99.5, 99.8, 99.2, 99.5), up], FROM, NOW)).toMatchObject({ state: "open" });
  });
  it("waits for the coach's trigger, then rests at his entry", () => {
    const t = trade({ entry: 100, stop: 95, triggerPrice: 104, triggerDir: "above" });
    const before = [bar(5, 101, 102, 99, 101)];
    expect(follow(t, before, FROM, NOW)).toMatchObject({ state: "waiting", via: "trigger" });
    expect(follow(t, [...before, bar(10, 101, 105, 101, 104)], FROM, NOW)).toMatchObject({ state: "waiting", via: "limit" });
    expect(follow(t, [...before, bar(10, 101, 105, 101, 104), bar(15, 104, 104, 99, 100)], FROM, NOW)).toMatchObject({ state: "open", entry: 100, filledAt: s(15) });
  });
  it("follows the coach when he moves an order that has not filled", () => {
    const w = follow(trade(), [bar(5, 110, 111, 109, 110)], FROM, NOW)!;
    const p = stepPilot(w, trade({ entry: 108, stop: 106 }), [bar(10, 110, 110, 107, 108)], FROM, NOW)!;
    expect(p).toMatchObject({ state: "open", entry: 108, stop0: 106, qty: 50 });
  });
  it("keeps a filled trade on the prices it filled at when the call is put under another market, and moves a waiting one", () => {
    const moved = trade({ instrument: "ABD" });
    const waiting = follow(trade(), [bar(5, 104, 105, 102, 103)], FROM, NOW)!;
    expect(pricedAs(null, moved)).toBe("ABD");
    expect(pricedAs(waiting, moved)).toBe("ABD");
    expect(stepPilot(waiting, moved, [bar(10, 103, 104, 102, 103)], FROM, NOW)).toMatchObject({ state: "waiting", instrument: "ABD" });
    // The entry lies between the two markets: a buy below the first is a breakout on the second, and is not filled early.
    expect(waiting.via).toBe("limit");
    const under = stepPilot(waiting, moved, [bar(10, 97, 98, 96, 97)], FROM, NOW)!;
    expect(under).toMatchObject({ state: "waiting", via: "stop" });
    const open = follow(trade(), [bar(5, 101, 101, 99, 100)], FROM, NOW)!;
    expect(open.state).toBe("open");
    expect(pricedAs(open, moved)).toBe("ABC");
    expect(stepPilot(open, moved, [bar(10, 100, 102, 99, 101)], FROM, NOW)).toMatchObject({ state: "open", instrument: "ABC", entry: open.entry });
  });
  it("skips a trade already past its stop or its target", () => {
    const t = trade({ status: "open", openedAt: iso(1) });
    expect(follow(t, [bar(5, 90, 91, 89, 90)], FROM, NOW)).toMatchObject({ how: "missed", realised: 0 });
    expect(follow(t, [bar(5, 116, 117, 115.5, 116)], FROM, NOW)).toMatchObject({ how: "missed", realised: 0 });
  });
  it("takes the target for +3R before costs", () => {
    const p = follow(trade(), [bar(5, 101, 101, 99, 100), bar(10, 100, 116, 100, 115)], FROM, NOW)!;
    expect(p).toMatchObject({ how: "target", realised: 300 });
    expect(p.slip ?? 0).toBe(0);
    expect(p.r).toBe(2.99);
  });
  it("takes the stop when one bar reaches both", () => {
    const p = follow(trade(), [bar(5, 101, 101, 99, 100), bar(10, 100, 120, 90, 110)], FROM, NOW)!;
    expect(p.how).toBe("stop");
  });
  it("is stopped in the bar it filled in when price went through both, and takes no target there it cannot be sure of", () => {
    expect(follow(trade(), [bar(5, 101, 102, 94, 100)], FROM, NOW)).toMatchObject({ how: "stop", filledAt: s(5), closedAt: s(5) });
    // The high may have come before the fill.
    expect(follow(trade(), [bar(5, 101, 120, 99, 100)], FROM, NOW)!.state).toBe("open");
    // A breakout's low may have come before it filled.
    expect(follow(trade(), [bar(5, 98, 101, 94, 100)], FROM, NOW)!.state).toBe("open");
  });
  it("is out at the open when price gaps through the stop", () => {
    const p = follow(trade(), [bar(5, 101, 101, 99, 100), bar(10, 92, 93, 91, 92)], FROM, NOW)!;
    expect(p).toMatchObject({ exit: 92, realised: -160 });
  });
  it("follows the coach's stop to entry", () => {
    const t = trade({ postedAt: iso(0), status: "open", openedAt: iso(7), events: [{ at: iso(12), kind: "stop", price: 100 }] });
    const bars = [bar(5, 101, 101, 99, 100), bar(10, 100, 108, 100.5, 107), bar(15, 107, 108, 99.5, 100)];
    expect(follow(t, bars, FROM, NOW)).toMatchObject({ how: "stop", exit: 100, realised: 0 });
  });
  it("takes profit at the price after his post, not the one he says he got", () => {
    const t = trade({ status: "open", openedAt: iso(7), events: [{ at: iso(10), kind: "tp", price: 105, pct: 50 }] });
    const bars = [bar(5, 101, 101, 99, 100), bar(10, 104, 106, 103, 105), bar(15, 105, 116, 105, 115)];
    const p = follow(t, bars, FROM, NOW)!;
    // Half at 104, half at the 115 target.
    expect(p.realised).toBe(190);
    expect(p.took).toEqual([iso(10)]);
  });
  it("buys at the market when he is in, at the same risk", () => {
    const p = follow(trade({ status: "open", openedAt: iso(5) }), [bar(5, 102, 103, 101, 102)], FROM, NOW)!;
    expect(p).toMatchObject({ state: "open", chased: true, entry: 102 });
    expect(p.qty * (102 - 95)).toBeCloseTo(100);
  });
  it("closes with the coach at the first price after he does, and waits for that price", () => {
    const open = follow(trade(), [bar(5, 101, 101, 99, 100), bar(10, 100, 104, 100.5, 103)], FROM, NOW)!;
    const closed = trade({ status: "closed", exit: 104, openedAt: iso(5), closedAt: iso(20) });
    expect(stepPilot(open, closed, [bar(15, 103, 105, 102, 104)], FROM, NOW)!.state).toBe("open");
    expect(stepPilot(open, closed, [bar(15, 103, 105, 102, 104), bar(20, 103.5, 105, 102, 104)], FROM, NOW)).toMatchObject({ how: "coach", exit: 103.5 });
  });
  it("counts a trade he opened and closed between two passes", () => {
    const w = follow(trade({ entry: 90, stop: 85 }), [bar(5, 104, 105, 102, 103)], FROM, NOW)!;
    const t = trade({ entry: 104, stop: 100, target: null, status: "loss", openedAt: iso(9), closedAt: iso(25) });
    expect(stepPilot(w, t, [bar(10, 104, 105, 103, 104), bar(15, 104, 104, 102, 103), bar(20, 103, 103, 102, 102), bar(25, 102, 103, 101, 102)], FROM, NOW)).toMatchObject({ how: "coach", entry: 104, exit: 102 });
  });
  it("drops a limit he cancelled, one nobody filled in a week, and one past his own expiry", () => {
    const w = follow(trade(), [bar(5, 104, 105, 102, 103)], FROM, NOW)!;
    expect(w.state).toBe("waiting");
    expect(stepPilot(w, trade({ status: "closed", closedAt: iso(30) }), [], FROM, NOW)!.how).toBe("cancelled");
    expect(stepPilot(w, trade(), [], FROM, NOW + 8 * 86_400_000)!.how).toBe("expired");
    // Price reaches the entry only after he had let it go.
    expect(stepPilot(w, trade({ expiresAt: iso(10) }), [bar(10, 103, 104, 99, 100)], FROM, NOW)!.how).toBe("expired");
  });
  it("reads each bar once", () => {
    const bars = [bar(5, 101, 101, 99, 100), bar(10, 100, 104, 100.5, 103)];
    const a = follow(trade(), bars, FROM, NOW)!;
    expect(stepPilot(a, trade(), bars, FROM, NOW)).toEqual(a);
  });
  it("handles a short", () => {
    const t = trade({ side: "short", entry: 100, stop: 104, target: 92 });
    expect(follow(t, [bar(5, 99, 100.5, 98, 99), bar(10, 99, 99, 91, 92)], FROM, NOW)).toMatchObject({ how: "target", realised: 200 });
  });
  it("pays funding while it is held, once, and earns it on the other side", () => {
    const bars = [bar(5, 101, 101, 99, 100), bar(60, 100, 101, 99, 100), bar(65, 100, 101, 99, 100)];
    const rates = [{ t: s(0), rate: 0.01 }, { t: s(60), rate: 0.001 }];
    const long = follow(trade(), bars, FROM, NOW, "hyperliquid", rates)!;
    expect(long.funding).toBeCloseTo(20 * 100 * 0.001);
    expect(stepPilot(long, trade(), bars, FROM, NOW, "hyperliquid", rates)!.funding).toBe(long.funding);
    const short = follow(trade({ side: "short", entry: 100, stop: 105, target: 80 }), [bar(5, 99, 100, 99, 100), ...bars.slice(1)], FROM, NOW, "hyperliquid", rates)!;
    expect(short.funding).toBeLessThan(0);
  });
  it("carries no more than twenty times the account, and counts R on what it risked", () => {
    const p = follow(trade({ entry: 100, stop: 99.99 }), [bar(5, 101, 101, 99.995, 100)], FROM, NOW)!;
    expect(p.qty * p.entry).toBeCloseTo(200_000);
    expect(p.risk).toBeCloseTo(20);
  });
});

describe("pilot: the account", () => {
  const at = (id: string, x: Partial<CoachTrade>, bars: PilotBar[], src?: string) => follow(trade({ id, ...x }), bars, FROM, NOW, src)!;
  const fill = bar(5, 101, 101, 99, 100);
  const win = at("a", {}, [fill, bar(10, 100, 116, 100, 115)]);
  const loss = at("b", { inferred: ["stop"], source: "coach-b", instrument: "NQ" }, [fill, bar(10, 100, 100, 94, 95)]);
  const never = at("c", { status: "planned", expiresAt: iso(10) }, [bar(10, 104, 105, 103, 104)]);
  const open = at("d", { source: "coach-b" }, [fill]);
  const all = [win, loss, never, open];

  it("is the sum of what was in the market, after costs", () => {
    const st = tally(all, { ABC: 105 });
    expect(st).toMatchObject({ n: 2, wins: 1, open: 1, waiting: 0 });
    expect(st.pnl).toBeCloseTo(netOf(win) + netOf(loss), 1);
    expect(st.pnl).toBeLessThan(250);
    expect(st.drawdown).toBeCloseTo(-netOf(loss), 1);
    // 20 at +5, less what it cost and will cost to get out.
    expect(st.openPnl).toBeGreaterThan(97);
    expect(st.openPnl).toBeLessThan(100);
    expect(st.atRisk).toBeGreaterThan(100);
  });
  it("keeps crypto and tradfi apart, and a coach can be left out", () => {
    expect(all.map(bookOf)).toEqual(["crypto", "tradfi", "crypto", "crypto"]);
    expect(at("e", { instrument: "ELF" }, [fill], "yahoo").market).toBe("stock");
    expect(at("f", { instrument: "MSTR" }, [fill], "binance-perp").market).toBe("stock");
    expect(all.filter((p) => inView(p, { book: "tradfi" }))).toEqual([loss]);
    expect(all.filter((p) => inView(p, { off: ["coach-b"] }))).toEqual([win, never]);
    expect(all.filter((p) => inView(p, {}))).toHaveLength(4);
    expect(wayOf(loss)).toBe("inferred");
  });
  it("never forgets a trade that was in the market", () => {
    let doc: PilotDoc = { start: PILOT_START, from: FROM, positions: [] };
    const many = (p: PilotPos, n: number) => Array.from({ length: n }, (_, i) => ({ ...p, id: `${p.id}${i}`, closedAt: i }));
    for (const p of [...many(win, 700), ...many(never, 700)]) doc = withPosition(doc, p);
    expect(doc.positions.filter(wasFilled)).toHaveLength(700);
    expect(doc.positions.length).toBeLessThan(1100);
  });
});

describe("why a trade is on", () => {
  const says = (p: PilotPos, t: CoachTrade | null, calls: any[] = []) => Object.fromEntries(pilotReasons(p, t, calls).map((x) => [x.what, x.text]));
  it("tells the coach's numbers from the ones worked out, with his setup and where it was posted", () => {
    const t = trade({ inferred: ["stop", "target"], setup: "Range low", tf: "4h", trigger: "4h close above", note: "Stop under the box", link: "https://discord.com/channels/1/2/3" });
    const p = follow(t, [], FROM, NOW)!;
    expect(says(p, t)).toMatchObject({ Setup: "Range low · 4h", Trigger: "4h close above", "Coach gave": "entry", "Worked out": "stop and target", "How it was read": "Stop under the box", Pilot: "Resting at the entry, half risk" });
    expect(pilotReasons(p, t)[0].link).toBe("https://discord.com/channels/1/2/3");
  });
  it("makes no link of anything but a plain https address, and says nothing it does not know", () => {
    const t = trade({ link: "javascript:alert(1)" });
    const lines = pilotReasons(follow(t, [], FROM, NOW)!, t);
    expect(lines.some((x) => x.link)).toBe(false);
    expect(lines.map((x) => x.what)).toEqual(["Coach gave", "Pilot"]);
  });
  it("names the level a trade of its own was built from", () => {
    const p = { ...follow(trade(), [], FROM, NOW)!, id: "lv:confirm:coach-a:NQ:2026-03-02:100", strategy: "confirm" as const, tier: 2 as const };
    const calls = [{ id: "x", date: "2026-03-02", source: "coach-a", link: "https://example.com/post", items: [{ instrument: "NQ", bias: "bullish", levels: [{ price: 100, label: "White box" }] }] }];
    expect(says(p, null, calls)).toMatchObject({ Level: "White box", "Coach's read": "bullish", "Coach gave": "The level only" });
  });
});
