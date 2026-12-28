import { afterEach, describe, expect, it, vi } from "vitest";
import { callConfidence } from "../shared/pilot";
import { condPatch, readCondition, reviewPatchOf, withOwn } from "../shared/call-sheet-trades";
import { endedSince, tooOld, twoTargets, COACH_MAX, COACH_MIN, PROPR_LIMITS, coachShare, lateShare, proprLeverage, closeStop, movedClose, proprHeld, proprCall, proprLater, closesTf, namedTf, trendBand, reclaimMet, reclaimOf, reclaimSays, triggerOf, proprBook, proprJudge, proprOrders, ulidOf, withDecision, type ProprBook, type ProprDecision, type ProprDoc, type ProprMarket } from "../shared/propr";
import type { PilotPos } from "../shared/pilot";
import { shiftCall } from "../shared/propr-other";
import type { CoachTrade } from "../shared/call-sheet-view";

// Made-up coach, market and prices.
const NOW = Date.parse("2026-03-02T10:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const trade = (x: Partial<CoachTrade> = {}): CoachTrade => ({ id: "t1", source: "coach-a", instrument: "ABC", status: "planned", side: "long", entry: 100, stop: 95, target: 115, postedAt: ago(5), ...x });
const market: ProprMarket = { coin: "ABC", szDecimals: 2, mid: 101 };
const empty = (): ProprBook => ({ openRisk: 0, margin: 0, day: 0, sides: new Map() });
const judge = (t = trade(), m: ProprMarket | null = market, book = empty()) => proprJudge(t, m, 5000, book, NOW);

describe("propr: a plan that waited longer than a week", () => {
  const b = (l: number, h: number, c = h) => ({ l, h, c });
  const long = { side: "long", entry: 100, stop: 95, target: 115 };
  const short = { side: "short", entry: 100, stop: 105, target: 85 };
  it("is over once price was at its entry and then at its stop or target", () => {
    expect(endedSince([b(101, 103), b(99, 101), b(101, 112)], long)).toBeNull();
    expect(endedSince([b(99, 101), b(94, 99)], long)).toBe("stop");
    expect(endedSince([b(99, 101), b(105, 116)], long)).toBe("target");
    expect(endedSince([b(99, 101), b(101, 106)], short)).toBe("stop");
    expect(endedSince([b(99, 101), b(84, 99)], short)).toBe("target");
    // Through the entry between two candles.
    expect(endedSince([b(101, 102), b(98, 99), b(110, 116)], long)).toBe("target");
    // The target alone, or in the candle of the entry, is not the trade over.
    expect(endedSince([b(101, 116), b(101, 103)], long)).toBeNull();
    expect(endedSince([b(99, 116)], long)).toBeNull();
    expect(endedSince([b(99, 101), b(105, 130)], { ...long, target: null })).toBeNull();
    expect(endedSince([], long)).toBeNull();
    // A breakout that dipped before it was through its entry has not begun.
    expect(endedSince([b(96, 98), b(94, 97), b(96, 99)], long)).toBeNull();
  });
  it("counts from the first candle that can have met its condition", () => {
    const was = [b(99, 101), b(94, 99), b(96, 104)];
    expect(endedSince(was, long)).toBe("stop");
    expect(endedSince(was, long, { price: 104, dir: "above" })).toBeNull();
    expect(endedSince([...was, b(98, 100), b(94, 98)], long, { price: 104, dir: "above" })).toBe("stop");
    expect(endedSince([b(99, 106, 99), b(94, 99)], long, { price: 105, dir: "above" })).toBe("stop");
    expect(endedSince([b(99, 106, 99), b(94, 99), b(100, 106)], long, { price: 105, dir: "above", close: {} as never })).toBeNull();
    // Not on the candles at all: all of them count.
    expect(endedSince(was, long, { price: 200, dir: "above" })).toBe("stop");
  });
  it("is too old at its own time, or a week after it was given or the coach got in", () => {
    const [week, day] = [7 * 86_400_000, 86_400_000];
    const c = (x: Partial<CoachTrade>) => trade({ expiresAt: new Date(NOW + day).toISOString(), ...x });
    expect(tooOld(c({}), NOW - 3 * week, NOW)).toBe(false);
    expect(tooOld(c({ expiresAt: new Date(NOW - 1).toISOString() }), NOW - day, NOW)).toBe(true);
    expect(tooOld(c({ expiresAt: undefined }), NOW - week - 1, NOW)).toBe(true);
    expect(tooOld(null, NOW - week - 1, NOW)).toBe(true);
    expect(tooOld(c({ status: "open" }), NOW - week - 1, NOW)).toBe(true);
    expect(tooOld(c({ status: "open" }), NOW - 2 * week, NOW, NOW - day)).toBe(false);
    expect(tooOld(c({ status: "open", expiresAt: undefined }), NOW - 2 * week, NOW, NOW - day)).toBe(true);
  });
});
describe("propr: which calls it takes", () => {
  it("sizes a call to 0.4 percent, and half that when something was inferred", () => {
    expect(judge().ticket).toEqual({ coin: "ABC", side: "long", entry: 100, stop: 95, target: 115, size: 3.88, risk: 19.98 });
    expect(judge(trade({ inferred: ["stop"] })).ticket?.risk).toBe(9.99);
    // A condition the scan worked out counts the same as a price it worked out.
    expect(judge(trade({ inferred: ["trigger"] })).ticket?.risk).toBe(9.99);
    expect(judge(trade({ inferred: ["tf"] })).ticket?.risk).toBe(9.99);
  });
  it("refuses what is late, gone, or not crypto", () => {
    expect(judge(trade({ postedAt: ago(8 * 24 * 60) })).why).toBe("seen too late");
    expect(judge(trade({ expiresAt: ago(1) })).why).toBe("seen too late");
    // A waiting call is good until its own time, as on the paper pilot; one the coach is in is not.
    const long = { postedAt: ago(8 * 24 * 60), expiresAt: ago(-60) };
    expect(judge(trade(long)).ticket).toBeTruthy();
    expect(judge(trade({ ...long, status: "open" })).why).toBe("seen too late");
    expect(judge(trade({ ...long, expiresAt: "soon" })).why).toBe("seen too late");
    expect(judge(trade({ inferred: ["setup", "side"] })).why).toBe("not a call he made");
    expect(judge(trade({ status: "open" }), { ...market, mid: 102 }).why).toBe("price has left the entry");
    expect(judge(trade(), { ...market, mid: 94 }).why).toBe("price is past the stop");
    expect(judge(trade(), { ...market, mid: 116 }).why).toBe("price got to the target first");
    expect(judge(trade({ status: "open" }), { ...market, mid: 116 }).why).toBe("price is past the target");
    // Said with price up there already: the limit waits for it to come back.
    expect(proprJudge(trade(), { ...market, mid: 116 }, 5000, empty(), NOW, 1, false, 1, { beyond: true }).ticket).toEqual(judge().ticket);
    expect(proprJudge(trade({ status: "open" }), { ...market, mid: 116 }, 5000, empty(), NOW, 1, false, 1, { beyond: true }).ticket).toBeNull();
    expect(judge(trade(), null).why).toBe("not a market it trades");
    expect(judge(trade({ instrument: "XAU" })).why).toBe("not a market it trades");
    expect(judge(trade(), { ...market, mid: undefined as unknown as number }).why).toBe("no live price");
    expect(proprLater("no live price")).toBe(true);
    expect(judge(trade({ stop: null })).why).toBe("no usable entry and stop");
  });
  it("takes one on its way to the stop at full risk to halfway, then at less and less, and not from nine tenths on", () => {
    expect([-1, 0, 0.3, 0.5].map(lateShare)).toEqual([1, 1, 1, 1]);
    expect([0.6, 0.7, 0.8].map((x) => Number(lateShare(x).toFixed(4)))).toEqual([0.5, 0.25, 0.125]);
    expect(lateShare(0.89)).toBeCloseTo(0.067, 3);
    expect([0.9, 1].map(lateShare)).toEqual([0, 0]);
    // In at 100 with the stop at 95, and the short the other way round.
    const at = (mid: number, x: Partial<CoachTrade> = {}) => judge(trade({ status: "open", postedAt: ago(5), ...x }), { ...market, szDecimals: 5, mid });
    const full = judge(trade({ status: "open", postedAt: ago(5) }), { ...market, szDecimals: 5, mid: 100 }).ticket!.risk;
    for (const [mid, share] of [[98.5, 1], [97.5, 1], [97, 0.5], [96.5, 0.25], [96, 0.125]]) expect(at(mid).ticket!.risk / full).toBeCloseTo(share, 1);
    expect(at(95.5).why).toBe("price is too near the stop");
    // Too little for one step of size only because it is so late: it waits too.
    expect(judge(trade({ status: "open", postedAt: ago(5), entry: 2500, stop: 2000, target: 4000 }), { ...market, szDecimals: 0, mid: 2100 }).why).toBe("price is too near the stop");
    // Beside crypto too, where what is left to the stop is less than the fees.
    const gold = { ...market, coin: "xyz:GOLD", other: { fee: 0.005 }, leverage: 5 };
    const au = trade({ instrument: "XAU", status: "open", postedAt: ago(5), entry: 100, stop: 98, target: 110, tf: "4h" });
    expect(judge(au, { ...gold, mid: 100 }).ticket).toBeTruthy();
    expect(judge(au, { ...gold, mid: 98.4 }).why).toBe("price is too near the stop");
    // It is looked at again, not put aside.
    expect(proprLater("price is too near the stop")).toBe(true);
    const short = { side: "short" as const, entry: 100, stop: 105, target: 80 };
    expect(at(103.5, short).ticket!.risk / full).toBeCloseTo(0.25, 1);
    expect(at(104.6, short).why).toBe("price is too near the stop");
    // One that waits rests at his entry: nothing of this.
    expect(judge(trade()).ticket!.risk).toBeCloseTo(full, 0);
  });
  it("takes a trade the coach has been in for days only near his entry and untouched", () => {
    const old = (x: Partial<CoachTrade> = {}) => trade({ status: "open", postedAt: ago(3 * 24 * 60), ...x });
    // In at the price now (101, and a little through it so that it fills), sized to the stop from there.
    expect(judge(old()).ticket).toMatchObject({ entry: 101.2, stop: 95, market: true });
    expect(judge(old()).ticket!.risk).toBeCloseTo(judge().ticket!.risk, 0);
    expect(judge(trade({ status: "open", postedAt: undefined, date: "2026-02-28" })).ticket?.market).toBe(true);
    expect(judge(old(), { ...market, mid: 95.4 }).why).toBe("price is too near the stop");
    // A scalp only for a day, whether he says so or its stop does.
    expect(judge(old({ tf: "5m" })).why).toBe("seen too late");
    expect(judge(old({ stop: 99.2 }), { ...market, mid: 100 }).why).toBe("seen too late");
    expect(judge(old({ tf: "5m", postedAt: ago(23 * 60) })).ticket).not.toBeNull();
    expect(judge(old({ tf: "5m", status: "planned" })).ticket).not.toBeNull();
    // From when he got in, not from when he gave the plan.
    expect(proprJudge(old({ tf: "5m" }), market, 5000, empty(), NOW, 1, false, 1, { inAt: NOW - 3600_000 }).ticket).not.toBeNull();
    expect(judge().ticket?.market).toBeUndefined();
    expect(judge(old(), { ...market, mid: 102 }).why).toBe("price has left the entry");
    expect(judge(old({ stopInitial: 95, stop: 100 })).why).toBe("he has changed it since");
    expect(judge(old({ events: [{ at: ago(60), kind: "tp", pct: 50 }] as never })).why).toBe("he has changed it since");
  });
  it("waits for price to come from his first step through the entry, past the stop too, and in another market's prices", () => {
    const t = trade({ side: "short", entry: 100, stop: 105, target: 80, firstPrice: 106, firstDir: "above" });
    for (const mid of [106, 104, 100]) expect(judge(t, { ...market, mid }).why).toBe("waits for a breakout");
    expect(judge(t, { ...market, mid: 99.5 }).ticket).toMatchObject({ side: "short", market: true });
    expect(judge(t, { ...market, mid: 98 }).why).toBe("price is past the breakout");
    // One given at the entry itself is not come back from yet.
    expect(judge(trade({ side: "short", entry: 100, stop: 105, target: 80, firstPrice: 100, firstDir: "above" }), { ...market, mid: 100 }).why).toBe("waits for a breakout");
    expect(shiftCall(t, 6)).toMatchObject({ entry: 94, firstPrice: 100 });
  });
  it("rates a call by how much of it is the coach's own, and by what the owner checked or set", () => {
    expect(callConfidence(trade())).toEqual({ score: 100, entry: "given", stop: "given", target: "given" });
    expect(callConfidence(trade({ inferred: ["stop"] })).score).toBe(76);
    expect(callConfidence(trade({ target: undefined }))).toMatchObject({ score: 70, target: "none" });
    expect(callConfidence(trade({ target: undefined, inferred: ["entry", "stop"] })).score).toBe(28);
    expect(callConfidence(trade({ entry: undefined, stop: undefined, target: undefined }))).toMatchObject({ score: 0, entry: "none", stop: "none" });
    // His own stop is no longer a guess; the checked mark vouches for what was worked out, not for what is missing.
    expect(callConfidence(trade({ inferred: ["stop", "target"], own: { stop: 94 } })).score).toBe(82);
    expect(callConfidence(trade({ target: undefined, inferred: ["entry", "stop"], own: { checked: "2026-03-01T00:00:00Z" } }))).toEqual({ score: 70, entry: "given", stop: "given", target: "none", checked: true });
    const sized = (x: Partial<CoachTrade>) => judge(trade(x)).ticket?.risk;
    expect(sized({ inferred: ["stop"], own: { checked: "2026-03-01T00:00:00Z" } })).toBe(sized({ inferred: ["stop"] }));
  });
  it("lays the owner's corrected entry over the coach's, and keeps his comment and checked mark", () => {
    const t = trade({ own: { stop: 94 } });
    const p = reviewPatchOf(t, { entry: 101, comment: " late fill ", checked: true }, "2026-03-01T00:00:00Z");
    expect(p.own).toEqual({ stop: 94, entry: 101, comment: "late fill", checked: "2026-03-01T00:00:00Z", editedAt: "2026-03-01T00:00:00Z", at: { entry: "2026-03-01T00:00:00Z" } });
    const laid = withOwn({ ...t, ...p });
    expect(laid).toMatchObject({ entry: 101, coachEntry: 100, stop: 94 });
    expect(withOwn(laid)).toMatchObject({ entry: 101, coachEntry: 100 });
    expect(reviewPatchOf(laid, { entry: null, comment: "", checked: false }, "x").own).toEqual({ stop: 94, editedAt: "x", at: {} });
  });
  it("reads the owner's condition from his words and trades a waiting call as he set it", () => {
    const read = (said: string, side = "long") => readCondition(said, side);
    expect(read("4h close above 92,400")).toEqual({ said: "4h close above 92,400", price: 92400, tf: "4h", closes: 1 });
    expect(read("2 15m closes above .52")).toMatchObject({ price: 0.52, tf: "15m", closes: 2 });
    expect(read("close above 2.3 on the hourly")).toMatchObject({ price: 2.3, tf: "1h", closes: 1 });
    expect(read("daily reclaim of 1,610")).toMatchObject({ price: 1610, tf: "1d" });
    expect(read("above 48k")).toEqual({ said: "above 48k", price: 48000 });
    expect(read("4h close below 90", "short")).toMatchObject({ price: 90, tf: "4h" });
    // Only a line read whole is taken: anything else could put a wrong price in force.
    for (const said of [
      "after the 2nd 4h close above 92,400", "after 3pm a close above 92,400", "on 26 Dec above 100", "above the 21/55 ema, 95", "reclaim of the 50% level at 3,200", "above the 0.618 fib at 95", "above 92 400", "above 1,5", "above 1e5", "above 1.05m",
      "loses 95 then reclaims 100", "above the 200-EMA", "4h close above the 200 ema", "above 2025 high", "hold above 92,400 for 1h", "above 92,400 on the 4h", "pullback into 91,000", "close above 100", "when the 4h closes green", "4h close below 90", "2 above 100",
    ])
      expect(read(said), said).toHaveProperty("error");
    const now = "2026-03-02T09:00:00Z";
    expect(condPatch(trade(), "4h close above 160", now)).toHaveProperty("error");
    const p = condPatch(trade(), " 2 4h  closes above 103 ", now) as { own: object };
    expect(p.own).toEqual({ cond: { said: "2 4h closes above 103", price: 103, tf: "4h", closes: 2, at: now }, editedAt: now });
    // "Reclaim of" is a long's word; a stored line that no longer reads, or whose side changed, makes the call wait.
    expect(read("4h reclaim of 100", "short")).toHaveProperty("error");
    expect(proprCall(trade({ ...p, side: "short", stop: 105, target: 90 } as never))).toMatchObject({ condBad: true });
    // Checked as he set it, whoever the coach is; the size stays as the call was read.
    const mine = proprCall(trade({ ...p, source: "haven-pierre", inferred: ["trigger", "stop"] } as never));
    expect(mine).toMatchObject({ trigger: "2 4h closes above 103", triggerPrice: 103, triggerDir: "above", condBy: "you", inferred: ["trigger", "stop"] });
    expect(triggerOf(mine)).toEqual({ price: 103, dir: "above", close: { tf: "4h", closes: 2 } });
    expect(triggerOf(proprCall(trade({ own: { cond: { said: "above 103", price: 103 } } } as never)))).toEqual({ price: 103, dir: "above" });
    // His entry and stop stand over what was read, each only if set since this began; a target on the wrong side is not one.
    const at = { entry: now, stop: now, target: now };
    const set = proprCall(trade({ own: { entry: 99, stop: 96, target: 90, at }, inferred: ["entry", "stop"] } as never));
    expect(set).toMatchObject({ entry: 99, stop: 96, stopInitial: 96, stopBy: "you", target: 115, inferred: ["entry", "stop"] });
    expect(set).not.toHaveProperty("targetBy");
    expect(judge(set, { ...market, mid: 99.5 }).ticket).toMatchObject({ entry: 99, stop: 96 });
    expect(proprCall(trade({ own: { entry: 99, stop: 96, at: { stop: now }, editedAt: now } } as never))).toMatchObject({ entry: 100, stop: 96 });
    expect(proprCall(trade({ status: "open", own: { entry: 99, at } } as never)).entry).toBe(100);
    expect((condPatch(trade(p as never), "", now) as { own: object }).own).toEqual({ editedAt: now });
    expect(reviewPatchOf(trade(), { entry: 101, comment: "", checked: false }, now).own).toEqual({ entry: 101, editedAt: now, at: { entry: now } });
  });
  it("holds a new call of the coach who ladders his bids, also one saved with only its day", () => {
    const loma = (x: object) => trade({ source: "haven-loma", postedAt: undefined, ...x } as never);
    expect(proprHeld(loma({ date: "2026-12-25" }))).toBe(true);
    expect(proprHeld(loma({ date: "2026-12-24" }))).toBe(false);
    expect(proprHeld(loma({ date: "2026-12-26", status: "open" }))).toBe(true);
    expect(proprHeld(loma({ date: "2026-12-26", status: "win" }))).toBe(false);
    expect(proprHeld(loma({ date: "2026-12-26", own: { hold: false } }))).toBe(false);
    expect(proprHeld(trade({ date: "2026-12-26" }))).toBe(false);
    expect(proprHeld(trade({ hold: true } as never))).toBe(true);
  });
  it("tells that coach's two targets from one area, and sends the order with the farther one", () => {
    const at = Date.parse("2026-12-26T00:00:00Z");
    const loma = (x: object = {}) => trade({ source: "haven-loma", side: "short", entry: 822.5, entryZone: [815, 830], stop: 846, target: 735, targets: [735, 720], postedAt: new Date(at - 300_000).toISOString(), ...x } as never);
    const k = (t: CoachTrade) => proprJudge(t, { ...market, mid: 812 }, 25_000, empty(), at).ticket!;
    // 735 to 720 is one area: all of it at 735.
    expect(twoTargets(loma())).toBeNull();
    expect(k(loma())).toMatchObject({ target: 735 });
    expect(k(loma())).not.toHaveProperty("part");
    expect(twoTargets(loma({ targets: [735, 650] }))).toEqual({ first: 735, last: 650 });
    expect(k(loma({ targets: [735, 650] }))).toMatchObject({ part: 735, target: 650 });
    // Sized the same either way.
    expect(k(loma({ targets: [735, 650] })).size).toBe(k(loma()).size);
    // The owner's own target, another coach, a target on the wrong side: one target.
    expect(twoTargets(loma({ targets: [735, 650], targetBy: "you" }))).toBeNull();
    expect(twoTargets(loma({ targets: [735, 650], source: "coach-a" }))).toBeNull();
    expect(twoTargets(loma({ targets: [735, 900] }))).toBeNull();
    expect(twoTargets(loma({ targets: undefined }))).toBeNull();
    // Without a zone he can be in already, or be waited for as one order.
    const plain = proprJudge(loma({ side: "long", entryZone: undefined, entry: 100, stop: 95, target: 110, targets: [110, 130], own: { hold: false } }), { ...market, mid: 101 }, 25_000, empty(), at).ticket;
    expect(plain).toMatchObject({ entry: 100, part: 110, target: 130 });
  });
  it("works that coach's zone in parts: a third at its edge, the rest resting on toward the stop, one trade's risk in all", () => {
    const at = Date.parse("2026-12-26T00:00:00Z");
    const zec = (x: object = {}) => trade({ source: "haven-loma", side: "short", entry: 822.5, entryZone: [815, 830], stop: 846, target: 735, postedAt: new Date(at - 300_000).toISOString(), ...x } as never);
    const on = (mid: number, t = zec(), scale = 1) => proprJudge(t, { ...market, mid }, 25_000, empty(), at, scale);
    // Price short of the zone: the first third rests at its edge, three more beyond it.
    const k = on(812).ticket!;
    expect(k).toMatchObject({ side: "short", entry: 815, stop: 846, target: 735 });
    expect(k.market).toBeUndefined();
    expect(k.rungs!.map((r) => r.entry)).toEqual([818.75, 822.5, 826.25]);
    const sizes = [k.size, ...k.rungs!.map((r) => r.size)];
    expect(sizes[0] / sizes.reduce((x, y) => x + y)).toBeCloseTo(1 / 3, 1);
    expect(new Set(k.rungs!.map((r) => r.size)).size).toBe(1);
    // All of it filled and stopped loses what one trade may, fees included, and no more.
    const loss = [{ entry: k.entry, size: k.size }, ...k.rungs!].reduce((x, r) => x + r.size * (846 - r.entry + r.entry * 2 * 0.00075), 0);
    expect(k.risk).toBeCloseTo(loss, 1);
    expect(k.risk).toBeLessThanOrEqual(100);
    expect(k.risk).toBeGreaterThan(95);
    // Inside the zone: the first third at the price now, the rest only beyond it. A coach who is in changes nothing.
    const mid = on(824, zec({ status: "open" })).ticket!;
    expect(mid.market).toBe(true);
    expect(mid.entry).toBeLessThan(824);
    expect(mid.entry).toBeGreaterThan(820);
    expect(mid.rungs!.every((r) => r.entry > 824 && r.entry < 830)).toBe(true);
    expect(mid.risk).toBeLessThanOrEqual(100);
    // Beyond it, toward the stop: it waits for price to come back.
    expect(on(835).why).toBe("price is past his zone");
    expect(proprLater("price is past his zone")).toBe(true);
    expect(on(847).why).toBe("price is past the stop");
    // A zone that reaches almost to his stop: whole inside it, but not with nine tenths of the way gone.
    const deep = zec({ entryZone: [815, 844.5] });
    expect(on(840, deep).ticket!.market).toBe(true);
    // 842.9 is nine tenths of the way: no part rests past it.
    expect(on(840, deep).ticket!.rungs!.map((r) => r.entry)).toEqual([841.13, 842.25]);
    expect(on(843.5, deep).why).toBe("price is too near the stop");
    // The middle of the zone written down as his entry does not halve it; a worked-out stop does. His own scale counts.
    expect(on(812, zec({ inferred: ["entry"] })).ticket!.risk).toBeGreaterThan(95);
    expect(on(812, zec({ inferred: ["stop"] })).ticket!.risk).toBeLessThanOrEqual(50);
    expect(on(812, zec(), 0.5).ticket!.risk).toBeLessThanOrEqual(50);
    // The owner's own entry is where it starts.
    const own = on(812, proprCall(zec({ own: { entry: 820, at: { entry: "2026-12-25T23:50:00Z" } } }))).ticket!;
    expect(own.entry).toBe(820);
    expect(own.rungs!.every((r) => r.entry > 820 && r.entry < 830)).toBe(true);
    // Outside the zone it is one price of his: a plain order, never sold under it at the price now.
    for (const entry of [800, 835]) {
      const plain = on(812, proprCall(zec({ own: { entry, at: { entry: "2026-12-25T23:50:00Z" } } })));
      expect(plain.ticket?.rungs).toBeUndefined();
      expect(plain.ticket?.market).toBeUndefined();
    }
    // The coach in, with some taken off: not the trade he entered. And a zone far behind price is not rested for.
    expect(on(812, zec({ status: "open", events: [{ at: new Date(at - 60_000).toISOString(), kind: "tp", pct: 50, price: 800 }] })).why).toBe("he has changed it since");
    expect(on(700, zec({ status: "open", target: 600 })).why).toBe("price is far from his zone");
    // A long, the other way up. Another coach's zone, and his own older calls, are one order as ever.
    const long = proprJudge(zec({ side: "long", entryZone: [96, 100], entry: 98, stop: 92, target: 115 }), market, 25_000, empty(), at).ticket!;
    expect([long.entry, ...long.rungs!.map((r) => r.entry)]).toEqual([100, 99, 98, 97]);
    expect(on(812, zec({ source: "coach-a" })).ticket!.rungs).toBeUndefined();
    expect(proprJudge(zec({ postedAt: ago(5) }), { ...market, mid: 812 }, 25_000, empty(), NOW).ticket!.rungs).toBeUndefined();
    // With a zone it is no longer held; without one it still is.
    expect(proprHeld(zec())).toBe(false);
    expect(proprHeld(zec({ entryZone: undefined }))).toBe(true);
    expect(proprHeld(zec({ own: { hold: true } }))).toBe(true);
  });
  it("follows that coach's moved stop as a close too, when the move says so in the same plain line", () => {
    const at = Date.parse("2026-12-26T09:00:00Z");
    const soft = { tf: "4h", price: 846, hard: 865 };
    const zec = (price: number, text: string | undefined, x: object = {}) =>
      trade({ source: "haven-loma", side: "short", status: "open", entry: 822.5, stop: price, stopInitial: 846, target: 735, postedAt: "2026-12-25T23:20:00Z", invalidation: "H4 close above 846", events: [{ at: "2026-12-26T08:00:00Z", kind: "stop", price, ...(text ? { text } : {}) }], ...x } as never);
    const from = Date.parse("2026-12-26T08:00:00Z");
    // The book's stop keeps its distance beyond the close.
    expect(movedClose(zec(830, "H4 close above 830"), soft, 865, at)).toEqual({ tf: "4h", price: 830, hard: 849, from });
    expect(movedClose(zec(800, "H1 close above 800"), soft, 865, at)).toEqual({ tf: "1h", price: 800, hard: 819, from });
    // Never farther than the one held, and past that one it is not a rule.
    expect(movedClose(zec(850, "H4 close above 850"), soft, 865, at)?.hard).toBe(865);
    expect(movedClose(zec(830, "H4 close above 830"), soft, 840, at)?.hard).toBe(840);
    expect(movedClose(zec(870, "H4 close above 870"), soft, 865, at)).toBeNull();
    // His first rule said again is no move.
    expect(movedClose(zec(846, "H4 close above 846"), soft, 865, at)).toBeNull();
    // Once taken it is not taken again.
    expect(movedClose(zec(830, "H4 close above 830"), { tf: "4h", price: 830, hard: 849, from }, 849, at)).toBeNull();
    // A plain move, another price in the words, more words, the wrong side, a move still to come, another coach: a price, as ever.
    expect(movedClose(zec(830, undefined), soft, 865, at)).toBeNull();
    expect(movedClose(zec(830, "H4 close above 835"), soft, 865, at)).toBeNull();
    expect(movedClose(zec(830, "stop to 830, H4 close above 830"), soft, 865, at)).toBeNull();
    expect(movedClose(zec(830, "H4 close below 830"), soft, 865, at)).toBeNull();
    expect(movedClose(zec(830, "H4 close above 830"), soft, 865, from - 1)).toBeNull();
    expect(movedClose(zec(830, "H4 close above 830", { source: "coach-a" }), soft, 865, at)).toBeNull();
  });
  it("reads that coach's stop on a candle's close only from one plain line that names his stop", () => {
    const zec = (x: object = {}) => trade({ source: "haven-loma", side: "short", entry: 822.5, stop: 846, target: 735, postedAt: "2026-12-25T23:20:00Z", invalidation: "H4 close above 846", ...x } as never);
    expect(closeStop(zec())).toEqual({ tf: "4h", price: 846, dir: "above", hard: 865 });
    expect(closeStop(zec({ invalidation: "D1 close above $846.00" }))?.tf).toBe("1d");
    // Rounding never brings it onto his price or far past twice his risk: such a one stays as reckoned.
    expect(closeStop(zec({ entry: 1046, stop: 1050, invalidation: "H4 close above 1050" }))?.hard).toBeCloseTo(1053.2, 6);
    expect(closeStop(zec({ entry: 1047, stop: 1052, invalidation: "H4 close above 1052" }))?.hard).toBeCloseTo(1056, 6);
    expect(closeStop(zec({ entry: 92400, stop: 94000, invalidation: "H4 close above 94,000" }))?.hard).toBe(95300);
    expect(closeStop(zec({ side: "long", entry: 100, stop: 92, invalidation: "2h close below 92" }))).toMatchObject({ tf: "2h", dir: "below", hard: expect.closeTo(85.6, 5) });
    // Anything else leaves his stop a price: another price, the wrong way, more words, no line, another coach, an older call.
    for (const x of [{ invalidation: "H4 close above 850" }, { invalidation: "H4 close below 846" }, { invalidation: "H4 close above the previous H4 candle" }, { invalidation: "two H4 closes above 846" }, { invalidation: undefined }, { source: "coach-a" }, { postedAt: "2026-12-24T17:55:01Z" }, { stop: 800, entry: 822.5 }]) expect(closeStop(zec(x))).toBeNull();
  });
  it("does not rest a limit where a planned breakout would fill early", () => {
    expect(judge(trade(), { ...market, mid: 98 }).why).toBe("waits for a breakout");
    expect(judge(trade({ side: "short", stop: 105, target: 85 }), { ...market, mid: 102 }).why).toBe("waits for a breakout");
    // It only waits: looked at again, not put aside.
    expect(proprLater("waits for a breakout")).toBe(true);
    expect(proprLater("price is past the breakout")).toBe(true);
    // Seen short of its entry and now through it: taken at the price now, not on a pullback to the entry.
    const brk = (mid: number, t = trade()) => proprJudge(t, { ...market, mid }, 5000, empty(), NOW, 1, true);
    expect(brk(100.5).ticket).toMatchObject({ market: true, stop: 95 });
    expect(brk(100.5).ticket!.entry).toBeCloseTo(100.5 * 1.002, 2);
    // Run a quarter of the risk past it: it waits for price to come back near, and is not chased.
    expect(brk(101.5).why).toBe("price is past the breakout");
    // Never seen short of its entry: a pullback order at the entry, as before.
    expect(judge(trade(), { ...market, mid: 100.5 }).ticket).toMatchObject({ entry: 100 });
    expect(judge(trade(), { ...market, mid: 100.5 }).ticket).not.toHaveProperty("market");
    // A condition at the entry is the breakout itself: once met, in at the price now.
    const cond = trade({ trigger: "reclaim of 100", triggerPrice: 100, triggerDir: "above" } as never);
    expect(judge(cond, { ...market, mid: 100.5 }).ticket).toMatchObject({ market: true });
    // A condition beyond the entry leaves the entry as the pullback he wants after it.
    const pull = trade({ trigger: "close above 103, then hold 100", triggerPrice: 103, triggerDir: "above" } as never);
    expect(judge(pull, { ...market, mid: 103.5 }).ticket).not.toHaveProperty("market");
    // The coach is already in: a slightly better price is only a better fill.
    expect(judge(trade({ status: "open" }), { ...market, mid: 98 }).ticket).not.toBeNull();
  });
  it("never holds both sides of a coin, nor the same side twice", () => {
    const book = { ...empty(), sides: new Map([["ABC", new Set(["short" as const])]]) };
    expect(judge(trade(), market, book).why).toBe("opposes the short on ABC");
    expect(judge(trade({ side: "short", entry: 102, stop: 107, target: 87 }), market, book).why).toBe("already short ABC");
  });
  it("stops at the margin and day limits, not at what is at risk", () => {
    expect(judge(trade(), market, { ...empty(), openRisk: 100 }).ticket).not.toBeNull();
    expect(judge(trade(), market, { ...empty(), margin: 2400 }).why).toBe("needs too much margin");
    expect(judge(trade(), market, { ...empty(), day: -PROPR_LIMITS.dayLoss * 5000 }).why).toBe("the day's loss limit is reached");
  });
});

describe("propr: where the account stands", () => {
  const decision = (id: string, coin = "ABC"): ProprDecision => ({ id, at: ago(60), source: "coach-a", instrument: coin, side: "long", ticket: { coin, side: "long", entry: 100, stop: 95, target: null, size: 2, risk: 10 }, why: null });
  const pos = (x: Partial<PilotPos>): PilotPos => ({ id: "a", source: "", instrument: "ABC", side: "long", tier: 1, risk: 100, entry: 100, stop0: 95, stop: 95, target: null, qty: 20, state: "open", seenAt: 0, checkedTo: 0, left: 1, realised: 0, took: [], ...x });
  const doc = (...d: ProprDecision[]): ProprDoc => ({ size: 5000, from: 0, decisions: d });
  it("counts a call in full until the paper position says otherwise", () => {
    expect(proprBook(doc(decision("a")), [], NOW)).toMatchObject({ openRisk: 10, margin: 100, day: 0 });
    expect(proprBook(doc(decision("a")), [pos({ stop: 100 })], NOW).openRisk).toBe(0);
    expect(proprBook(doc(decision("a")), [pos({ left: 0.5 })], NOW)).toMatchObject({ openRisk: 5, margin: 50 });
  });
  it("counts today's closed trades, from midnight UTC", () => {
    const today = NOW / 1000 - 3600;
    const b = proprBook(doc(decision("a"), decision("b", "XYZ")), [pos({ state: "done", r: -1, closedAt: today }), pos({ id: "b", state: "done", r: -1, closedAt: today - 86_400 })], NOW);
    expect(b).toMatchObject({ openRisk: 0, day: -10 });
    expect(b.sides.size).toBe(0);
  });
  it("lets go of a trade the pilot no longer knows after two days", () => {
    const old = { ...decision("a"), at: ago(49 * 60) };
    expect(proprBook(doc(old), [], NOW).openRisk).toBe(0);
    expect(proprBook(doc(old), [pos({ state: "open" })], NOW).openRisk).toBe(10);
  });
  it("keeps one decision a call, and a taken trade through any number of refusals", () => {
    expect(withDecision(doc(decision("a")), decision("a")).decisions).toHaveLength(1);
    let d = doc(decision("a"));
    for (let i = 0; i < 400; i++) d = withDecision(d, { ...decision(`r${i}`), ticket: null, why: "seen too late" });
    expect(d.decisions).toHaveLength(301);
    expect(d.decisions.some((x) => x.id === "a")).toBe(true);
  });
});

describe("propr: the orders", () => {
  const ids = (p: string) => `ID-${p}`;
  it("sends the entry, stop and target as one group", () => {
    const { orderGroupId, orders } = proprOrders("acc", judge().ticket!, ids);
    expect(orderGroupId).toBe("ID-group");
    expect(orders.map((o) => [o.type, o.side, o.price, o.triggerPrice, o.reduceOnly, o.intentId])).toEqual([
      ["limit", "buy", "100", undefined, false, "ID-entry"],
      ["stop_market", "sell", undefined, "95", true, "ID-stop"],
      ["take_profit_limit", "sell", "115", "115", true, "ID-target"],
    ]);
    expect(orders.every((o) => o.quantity === "3.88" && o.positionSide === "long" && o.asset === "ABC")).toBe(true);
  });
  it("leaves the target out when there is none, and turns the sides for a short", () => {
    const { orders } = proprOrders("acc", judge(trade({ side: "short", entry: 102, stop: 107, target: null })).ticket!, ids);
    expect(orders.map((o) => o.side)).toEqual(["sell", "buy"]);
  });
  it("makes a valid ULID, the same for the same input", () => {
    const h = Uint8Array.from({ length: 32 }, (_, i) => i * 7);
    const a = ulidOf(1469918176385, h);
    expect(a).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(a.slice(0, 10)).toBe("01ARYZ6S41");
    expect(ulidOf(1469918176385, h)).toBe(a);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("propr: the clock", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.doUnmock("undici");
    vi.resetModules();
  });
  it("decides each new call once, sends nothing, and leaves alone what came before it started", async () => {
    vi.stubEnv("PROPR_API_KEY", "pk_test");
    const asked: { url: string; method: string; type?: string }[] = [];
    const answerFetch = async (url: unknown, init?: RequestInit) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      asked.push({ url: String(url), method: init?.method ?? "GET", type: body.type });
      const answer = body.type === "allMids" ? { ABC: "101" } : body.type === "meta" ? { universe: [{ name: "ABC", szDecimals: 2, maxLeverage: 10 }] } : { data: [{ accountId: "urn:prp-account:x" }] };
      return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
    };
    // Hyperliquid is read through undici, Propr through the plain fetch.
    vi.stubGlobal("fetch", answerFetch);
    vi.resetModules();
    vi.doMock("undici", async (actual) => ({ ...(await actual<typeof import("undici")>()), fetch: answerFetch }));
    const { initSchema, callSheetStore } = await import("../server/storage");
    await initSchema();
    await callSheetStore.clear();
    const { runPropr, readPropr, ordersOf, registerProprRoutes } = await import("../server/propr");
    const put = (t: CoachTrade) => callSheetStore.set("trades", t.id, JSON.stringify(t), ago(0));

    await put(trade({ id: "before", postedAt: ago(10) }));
    expect(await runPropr(NOW)).toEqual([]);
    const later = NOW + 30 * 60_000;
    const at = new Date(later - 60_000).toISOString();
    await put(trade({ id: "one", postedAt: at }));
    await put(trade({ id: "other-side", side: "short", entry: 102, stop: 107, target: 87, postedAt: new Date(later - 30_000).toISOString() }));
    await put(trade({ id: "unlisted", instrument: "QQZ", postedAt: at }));
    await put(trade({ id: "wallet", wallet: true, postedAt: at }));
    const got = Object.fromEntries((await runPropr(later)).map((d) => [d.id, d.why]));
    expect(got).toEqual({ one: null, "other-side": "opposes the long on ABC", unlisted: "not a market it trades" });
    expect(await runPropr(later + 60_000)).toEqual([]);

    const doc = (await readPropr())!;
    const one = doc.decisions.find((d) => d.id === "one")!;
    expect(ordersOf(one)!.orders).toHaveLength(3);
    expect(ordersOf(one)).toEqual(ordersOf(one));
    expect(new Set(ordersOf(one)!.orders.map((o) => o.intentId)).size).toBe(3);

    let route!: (req: unknown, res: unknown) => Promise<void>;
    registerProprRoutes({ get: (_p: string, h: typeof route) => (route = h) } as never);
    let sent: any;
    await route({}, { setHeader() {}, json: (x: unknown) => (sent = x) });
    expect(sent.link).toEqual({ ok: true, text: "Propr connected" });
    expect(sent.decisions).toHaveLength(3);
    // Propr was only ever read from.
    expect(asked.filter((a) => a.url.includes("propr.xyz")).map((a) => a.method)).toEqual(["GET"]);
  });
});

describe("propr: what a reclaim takes, by the coach's own rule", () => {
  const c = (x: object) => ({ id: "t", source: "coach-a", instrument: "ABC", status: "planned", side: "long", entry: 100, stop: 95, triggerPrice: 104, triggerDir: "above", ...x }) as never;
  it("is a touch unless he says reclaim, flip or close", () => {
    expect(triggerOf(c({ trigger: "break of 104" }))).toEqual({ price: 104, dir: "above" });
    expect(triggerOf(c({ trigger: "H4 close above 104" }))?.close).toEqual({ tf: "4h", closes: 1 });
    expect(triggerOf(c({ trigger: "reclaim of the level" }))?.close).toEqual({ tf: "1h", closes: 1 });
  });
  it("reads each coach's own definition", () => {
    expect(reclaimOf(c({ source: "haven-pierre", trigger: "must reclaim/flip H4 trend support", tf: "H4" }))).toEqual({ tf: "4h", closes: 1, ema: "1h", band: true });
    expect(reclaimOf(c({ source: "haven-pierre", trigger: "D1 trend reclaim" }))).toEqual({ tf: "1d", closes: 1, ema: "4h", band: true });
    expect(reclaimOf(c({ source: "haven-pierre", trigger: "H4 close above 104" }))).toEqual({ tf: "4h", closes: 1, ema: "1h" });
    expect(reclaimOf(c({ source: "x-daniel", trigger: "reclaim of the POC" }))).toEqual({ tf: "15m", closes: 2 });
    expect(reclaimOf(c({ source: "haven-krillin", trigger: "1h trend reclaim" }))).toEqual({ tf: "1h", closes: 1, band: true });
    expect(reclaimOf(c({ source: "haven-krillin", trigger: "reclaim of 104" }))).toEqual({ tf: "1h", closes: 1 });
    expect(reclaimOf(c({ source: "haven-loma", trigger: "close above 840" }))).toEqual({ tf: "4h", closes: 1 });
    expect(reclaimOf(c({ source: "haven-loma", trigger: "daily close above 840" }))).toEqual({ tf: "1d", closes: 1 });
    expect(reclaimOf(c({ source: "tz-igor", trigger: "look below and fail, reclaim 104" }))).toEqual({ tf: "15m", closes: 2 });
    // Naming the quarter or the half hour does not make his acceptance one candle.
    expect(reclaimOf(c({ source: "tz-igor", trigger: "acceptance above 104", tf: "15m" }))).toEqual({ tf: "15m", closes: 2 });
    expect(reclaimOf(c({ source: "tz-igor", trigger: "acceptance above 104", tf: "30m" }))).toEqual({ tf: "15m", closes: 2 });
    expect(reclaimOf(c({ source: "tz-igor", trigger: "H1 close above 104" }))).toEqual({ tf: "1h", closes: 1 });
    // A trendline he drew is not his trend: the price he gave is the level.
    expect(reclaimOf(c({ source: "haven-pierre", trigger: "D1 close above the D1 downtrend x S/R flip box (~1,610)" }))).toEqual({ tf: "1d", closes: 1, ema: "4h" });
    // A timeframe is the one he named, never his usual one in its place.
    expect(reclaimOf(c({ source: "x-someone", trigger: "8h close above 104" }))).toEqual({ tf: "8h", closes: 1 });
    expect(reclaimOf(c({ source: "x-someone", trigger: "close above 104", tf: "12h" }))).toEqual({ tf: "12h", closes: 1 });
    expect(reclaimOf(c({ source: "x-someone", trigger: "2h close above 104" }))).toEqual({ tf: "2h", closes: 1 });
    expect(reclaimOf(c({ source: "x-someone", trigger: "30 min close above 104" }))).toEqual({ tf: "30m", closes: 1 });
    for (const [said, tf] of [["4hr close above 104", "4h"], ["4 hr close above 104", "4h"], ["30min close above 104", "30m"], ["15min close above 104", "15m"], ["weekly close above 104", "1w"], ["12h close above 104", "12h"], ["1 hour close above 104", "1h"]] as const) expect(namedTf(said), said).toBe(tf);
    // A number that happens to stand before an h or an m is not a timeframe.
    for (const said of ["$15 m cap above 104", "target 1 h away", "0.4 h", "break of 4 highs", "21h", "24h", "level 2 hold"]) expect(namedTf(said), said).toBeNull();
    // A week closes as Monday begins (UTC), a twelve-hour candle at midnight and noon.
    expect(closesTf(Date.UTC(2026, 11, 21), "1w")).toBe(true);
    expect(closesTf(Date.UTC(2026, 11, 22), "1w")).toBe(false);
    expect(closesTf(Date.UTC(2026, 11, 22, 12), "12h")).toBe(true);
    expect(closesTf(Date.UTC(2026, 11, 22, 8), "12h")).toBe(false);
  });
  it("needs the closes, and the lower timeframe's 200 EMA where his rule asks for it", () => {
    const flat = (n: number, v: number) => Array.from({ length: n }, () => v);
    expect(reclaimMet({ tf: "4h", closes: 1 }, 104, "above", [103, 104.5], [])).toBe(true);
    expect(reclaimMet({ tf: "4h", closes: 1 }, 104, "above", [105, 103.9], [])).toBe(false);
    expect(reclaimMet({ tf: "15m", closes: 2 }, 104, "above", [103, 105], [])).toBe(false);
    expect(reclaimMet({ tf: "15m", closes: 2 }, 104, "above", [104.2, 105], [])).toBe(true);
    expect(reclaimMet({ tf: "4h", closes: 1, ema: "1h" }, 104, "above", [105], [...flat(250, 110), 105])).toBe(false);
    expect(reclaimMet({ tf: "4h", closes: 1, ema: "1h" }, 104, "above", [105], [...flat(250, 100), 105])).toBe(true);
    expect(reclaimMet({ tf: "4h", closes: 1, ema: "1h" }, 104, "above", [105], flat(50, 100))).toBe(false);
    expect(reclaimMet({ tf: "4h", closes: 1 }, 104, "below", [103], [])).toBe(true);
    expect(reclaimSays({ tf: "4h", closes: 1, ema: "1h" }, "92", "above")).toBe("4h close above 92, 1h above its 200 EMA");
  });
  it("moves the level with his trend: the band as it stands on the last candle, not the price it had when he said it", () => {
    const flat = (n: number, v: number) => Array.from({ length: n }, () => v);
    const r = { tf: "4h", closes: 1, ema: "1h", band: true } as const;
    // The trend has come down from 110 to 100 since: 104 no longer means anything, the band at 100 does.
    const falling = [...flat(100, 110), ...flat(150, 100)];
    expect(trendBand(falling, "above")).toBeCloseTo(100, 1);
    expect(reclaimMet(r, 104, "above", [...falling, 101], [...flat(250, 99), 101])).toBe(true);
    // And the other way: price over the old 104 but still under a band that has risen.
    const rising = [...flat(100, 100), ...flat(150, 110)];
    expect(reclaimMet(r, 104, "above", [...rising, 105], [...flat(250, 99), 105])).toBe(false);
    expect(trendBand(flat(40, 100), "above")).toBeNull();
    expect(reclaimMet(r, 104, "above", flat(40, 120), [...flat(250, 99), 120])).toBe(false);
    expect(reclaimSays(r, "91.4", "above")).toBe("4h close above the 4h trend (91.4), 1h above its 200 EMA");
  });
});

describe("propr: a coach's own size", () => {
  const at = (share: number, m: ProprMarket = market, t = trade(), book = empty(), scale = 1) => proprJudge(t, m, 25_000, book, NOW, scale, false, share).ticket;
  it("is his dollars against the usual ones, within bounds, and the usual size for everybody else", () => {
    expect(coachShare({ "coach-a": 200 }, "coach-a", 25_000)).toBe(2);
    expect(coachShare({ "coach-a": 200 }, "coach-b", 25_000)).toBe(1);
    expect(coachShare({ "coach-a": 200 }, "constructor", 25_000)).toBe(1);
    expect(coachShare(undefined, "coach-a", 25_000)).toBe(1);
    expect(coachShare({ "coach-a": 9_999 }, "coach-a", 25_000)).toBe(COACH_MAX);
    expect(coachShare({ "coach-a": 1 }, "coach-a", 25_000)).toBe(COACH_MIN);
    expect(coachShare({ "coach-a": 200 }, "coach-a", 0)).toBe(1);
  });
  it("multiplies what the call would risk, halved and scaled as before", () => {
    const usual = proprJudge(trade(), market, 25_000, empty(), NOW).ticket!.risk;
    expect(at(1)!.risk).toBe(usual);
    expect(at(2)!.risk / usual).toBeCloseTo(2, 1);
    expect(at(0.5)!.risk / usual).toBeCloseTo(0.5, 1);
    expect(at(2, market, trade({ inferred: ["stop"] }))!.risk / usual).toBeCloseTo(1, 1);
    expect(at(2, market, trade(), empty(), 0.5)!.risk / usual).toBeCloseTo(1, 1);
  });
  it("goes in at the usual size when there is no margin for the larger one", () => {
    const usual = at(1)!;
    // Room for the usual order and a half more.
    const book = { ...empty(), margin: PROPR_LIMITS.margin * 25_000 - ((usual.size * usual.entry) / proprLeverage(usual.coin)) * 1.5 };
    expect(at(2, market, trade(), book)!.risk).toBe(usual.risk);
  });
  it("says the share an order was sized at, and that it fell back", () => {
    expect(at(1)!.share).toBeUndefined();
    expect(at(2)!.share).toBe(2);
    const usual = at(1)!;
    expect(at(2, market, trade(), { ...empty(), margin: PROPR_LIMITS.margin * 25_000 - ((usual.size * usual.entry) / proprLeverage(usual.coin)) * 1.5 })!.share).toBeUndefined();
  });
  it("holds the call's own scale and the coach's size together to what a coach may be set to", () => {
    const usual = at(1)!.risk;
    expect(at(2.5, market, trade(), empty(), 2)!.risk / usual).toBeCloseTo(2.5, 1);
    expect(at(1, market, trade(), empty(), 2)!.risk / usual).toBeCloseTo(2, 1);
  });
  it("sizes a zone worked in parts the same way, and falls back the same way", () => {
    const zone = trade({ source: "haven-loma", side: "short", entry: 822.5, entryZone: [815, 830], stop: 846, target: 735, postedAt: "2026-12-25T23:55:00Z" } as never);
    const zoned = (share: number, book = empty()) => proprJudge(zone, { ...market, mid: 812 }, 25_000, book, Date.parse("2026-12-26T00:00:00Z"), 1, false, share).ticket!;
    const one = zoned(1);
    expect(one.rungs).toHaveLength(3);
    expect(zoned(2).risk / one.risk).toBeCloseTo(2, 1);
    expect(zoned(2).rungs![0].size / one.rungs![0].size).toBeCloseTo(2, 1);
    const worth = [one, ...one.rungs!].reduce((x, r) => x + r.size * r.entry, 0) / proprLeverage(market.coin);
    expect(zoned(2, { ...empty(), margin: PROPR_LIMITS.margin * 25_000 - worth * 1.5 }).risk).toBe(one.risk);
  });
});
