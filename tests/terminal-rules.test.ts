import { describe, expect, it } from "vitest";
import { fibAlertText, whenDead, whenDue, whenLine, type WhenParams, fibAt, newFibState, pegDecision, pegPrices, ruleLine, stepFib, vwapBar, vwapOf, vwapStart, type FibState } from "../shared/terminal-rules";

const M = 60_000;
const T0 = Date.UTC(2026, 11, 7, 10, 0); // a Monday
const bar = (i: number, h: number, l: number) => ({ t: T0 + i * M, h, l });
/** An upward Fib from 100 (drawn from, level 1) to 200 (drawn to, level 0): 0.618 is at 138.2. */
const up = (): FibState => newFibState({ t: T0 - 60 * M, p: 100 }, { t: T0 - M, p: 200 }, true, T0 - M);
const follow = { follow: true, until: 0.618 };

describe("a Fib that follows the high", () => {
  it("puts its levels where TradingView does: level 1 where it was drawn from, 0 where it was drawn to", () => {
    expect(fibAt(up(), 0)).toBe(200);
    expect(fibAt(up(), 1)).toBe(100);
    expect(fibAt(up(), 0.618)).toBeCloseTo(138.2, 9);
  });

  it("moves its high end up with each new high, and its levels with it", () => {
    const { state, events } = stepFib(up(), follow, [], [bar(0, 205, 190), bar(1, 210, 200), bar(2, 207, 199)], T0 + 10 * M);
    expect(state.b).toEqual({ t: T0 + M, p: 210 });
    expect(state.following).toBe(true);
    expect(events.filter((e) => e.kind === "moved")).toHaveLength(2);
    expect(fibAt(state, 0.618)).toBeCloseTo(210 - 110 * 0.618, 9);
  });

  it("keeps its start through a retrace, and goes on with the next new high", () => {
    // 0.618 of 100→210 is 142.02: bar 2 reaches it, and bar 4 makes a new high.
    const bars = [bar(0, 210, 200), bar(1, 205, 150), bar(2, 190, 142), bar(3, 170, 130), bar(4, 230, 170)];
    const back = stepFib(up(), follow, [], bars.slice(0, 4), T0 + 4 * M);
    expect(back.state).toMatchObject({ a: up().a, b: { t: T0, p: 210 }, following: true, retraced: { t: T0 + 2 * M } });
    expect(back.events.filter((e) => e.kind !== "moved")).toEqual([{ kind: "retraced", at: T0 + 2 * M, price: fibAt(back.state, 0.618), b: { t: T0, p: 210 } }]);
    const on = stepFib(back.state, follow, [], bars, T0 + 10 * M);
    expect(on.state).toMatchObject({ a: up().a, b: { t: T0 + 4 * M, p: 230 }, following: true, retraced: null });
  });

  it("does not shrink in a range: thousands of retraces leave both ends where they were", () => {
    const shallow = { follow: true, until: 0.382 };
    let s = up();
    for (let i = 0; i < 2000; i++) s = stepFib(s, shallow, [], [i % 2 ? bar(i, 199, 180) : bar(i, 185, 150)], T0 + (i + 1) * M).state;
    expect([s.a, s.b]).toEqual([up().a, up().b]);
  });

  it("is held once price goes past its start: a later high is another leg", () => {
    const at = stepFib(up(), follow, [], [bar(0, 150, 100)], T0 + M);
    expect(at.state.following).toBe(true);
    const { state, events } = stepFib(at.state, follow, [], [bar(1, 120, 99), bar(2, 260, 120)], T0 + 10 * M);
    expect(events).toEqual([{ kind: "broken", at: T0 + M }]);
    expect(state).toMatchObject({ a: { p: 100 }, b: { p: 200 }, following: false });
  });

  it("counts a bar that made a new high and came back to the level as both", () => {
    const { state } = stepFib(up(), follow, [], [bar(0, 220, 140)], T0 + 10 * M);
    expect(state.b.p).toBe(220);
    expect(state.retraced?.t).toBe(T0);
  });

  it("does not set an alert off on a bar from before it was armed", () => {
    // 0.618 of 100 → 200 is 138.2. The Fib was last read long ago; price has been there since, before the alert.
    const old = { ...up(), following: false };
    const alert = { id: 7, from: 0.618, to: 0.618, armedAt: T0 + 5 * M + 20_000 };
    const before = [bar(1, 200, 130), bar(5, 190, 130)];
    const first = stepFib(old, { follow: false, until: 0.382 }, [alert], [...before, bar(6, 190, 180)], T0 + 7 * M);
    expect(first.events.filter((e) => e.kind === "alert")).toEqual([]);
    const then = stepFib(old, { follow: false, until: 0.382 }, [alert], [...before, bar(6, 190, 138)], T0 + 7 * M);
    expect(then.events.filter((e) => e.kind === "alert")).toEqual([{ kind: "alert", id: 7, at: T0 + 6 * M, price: 138.2 }]);
    // The price now, in the minute it was armed, counts.
    const now = T0 + 5 * M + 40_000;
    expect(stepFib(old, { follow: false, until: 0.382 }, [alert], [...before, { t: now, h: 138, l: 138 }], now).events.some((e) => e.kind === "alert")).toBe(true);
  });

  it("does not follow when not set to, but its alerts still fire", () => {
    const { state, events } = stepFib(up(), { follow: false, until: 0.618 }, [{ id: 7, from: 0.618, to: 0.66 }], [bar(0, 250, 200), bar(1, 200, 138)], T0 + 10 * M);
    expect(state.b.p).toBe(200);
    expect(events).toEqual([{ kind: "alert", id: 7, at: T0 + M, price: fibAt(up(), 0.618) }]);
  });

  it("mirrors for a downtrend: the low end follows each new low", () => {
    const down = newFibState({ t: T0 - 60 * M, p: 200 }, { t: T0 - M, p: 100 }, true, T0 - M);
    // 0.618 of 200→90 is 90 + 110 × 0.618 = 157.98.
    const { state } = stepFib(down, follow, [{ id: 1, from: 0.618, to: 0.66 }], [bar(0, 110, 95), bar(1, 100, 90), bar(2, 150, 95)], T0 + 10 * M);
    expect(state.b.p).toBe(90);
    expect(state.following).toBe(true);
    const next = stepFib(state, follow, [{ id: 1, from: 0.618, to: 0.66 }], [bar(3, 158, 120)], T0 + 10 * M);
    expect(next.state).toMatchObject({ a: { p: 200 }, b: { p: 90 } });
    expect(next.events.map((e) => e.kind)).toEqual(["alert", "retraced"]);
    expect(stepFib(next.state, follow, [], [bar(4, 201, 150)], T0 + 10 * M).state.following).toBe(false);
  });

  it("never reads a closed bar twice: one read again after the Fib moved would meet levels it never saw", () => {
    const first = stepFib(up(), follow, [], [bar(0, 200, 150), bar(1, 260, 240)], T0 + 10 * M);
    expect(first.state.through).toBe(T0 + M);
    // Against the Fib to 260, bar 0's low of 150 is under 0.618 (164.12): read again, it would end the following.
    const again = stepFib(first.state, follow, [], [bar(0, 200, 150), bar(1, 260, 240)], T0 + 10 * M);
    expect(again.state.following).toBe(true);
    expect(again.events).toEqual([]);
  });

  it("reads the forming bar on every pass and only moves past it once it closed", () => {
    const { state } = stepFib(up(), follow, [], [bar(0, 201, 199)], T0 + 30_000);
    expect(state.through).toBe(up().through);
    expect(state.b.p).toBe(201);
  });

  it("ignores the minute it was armed in: that bar holds price from before", () => {
    const armed = newFibState({ t: 0, p: 100 }, { t: 0, p: 200 }, true, T0 + 20_000);
    const { state } = stepFib(armed, follow, [], [bar(0, 300, 120)], T0 + 5 * M);
    expect(state.b.p).toBe(200);
    expect(state.following).toBe(true);
  });
});

describe("Fib alerts", () => {
  it("fire once, the first time price comes into the band, at the band's near edge", () => {
    const alerts = [{ id: 3, from: 0.66, to: 0.618 }];
    // Price makes a new high first (the band moves up), then comes back into it.
    const { state, events } = stepFib(up(), follow, alerts, [bar(0, 250, 230), bar(1, 240, 155)], T0 + 10 * M);
    const gp = 250 - 150 * 0.618;
    expect(events.find((e) => e.kind === "alert")).toEqual({ kind: "alert", id: 3, at: T0 + M, price: gp });
    expect(state).toMatchObject({ a: { p: 100 }, b: { p: 250 } });
  });

  it("say when it was, if the bar was read late", () => {
    const p = { fibId: 1, from: 0.618, to: 0.66, text: "first GP" };
    expect(fibAlertText("BTC", p, 98940, T0, 99000, T0 + 30_000)).toBe("BTC into the fib 0.618–0.66: 98,940\nfirst GP\nnow 99,000");
    expect(fibAlertText("xyz:GOLD", p, 2400, T0, null, T0 + 3600_000)).toBe("GOLD into the fib 0.618–0.66: 2,400 at 10:00 UTC\nfirst GP");
  });
});

describe("conditional orders", () => {
  const long = { id: 1, account: "HL", oid: 11, what: "long 95,000" };
  const short = { id: 2, account: "HL", oid: 12, what: "short 101,000" };
  const book: Record<number, any> = {};
  const ctx = (mid: number | null, now = T0) => ({ mid, now, trade: (r: { id: number | null }) => (r.id != null ? book[r.id] ?? null : null) });
  const pending = (direction: string, entryPrice: number) => ({ status: "pending", direction, entryPrice });

  it("pulls an order when price gets there first, or the time passes", () => {
    book[1] = pending("long", 95_000);
    const p: WhenParams = { if: [{ price: 101_000, side: "above" }, { at: new Date(T0 + M).toISOString() }], then: [{ cancel: long }] };
    expect(whenDue(p, ctx(100_900))).toBeNull();
    expect(whenDue(p, ctx(101_000))).toBe("price up to 101,000");
    expect(whenDue(p, ctx(100_000, T0 + M))).toBe("10:01 UTC passed");
    expect(whenLine("BTC", p)).toBe("BTC if up to 101,000 or 10:01 UTC → cancel long 95,000");
    // Filled first: nothing left to cancel, so the rule is over.
    book[1] = { ...book[1], status: "open" };
    expect(whenDead(p, ctx(100_000))).toBe("nothing left to cancel");
  });

  it("cancels the other side when one fills: a long and a short together", () => {
    book[1] = pending("long", 95_000);
    book[2] = pending("short", 101_000);
    const oco: WhenParams = { if: [{ trade: long, on: "filled" }], then: [{ cancel: short }] };
    expect(whenDue(oco, ctx(98_000))).toBeNull();
    book[1] = { ...book[1], status: "open" };
    expect(whenDue(oco, ctx(95_000))).toBe("long 95,000 fills");
    expect(whenLine("BTC", oco)).toBe("BTC if long 95,000 fills → cancel short 101,000");
    // Had the long been cancelled instead, it never fills: over.
    book[1] = { ...book[1], status: "cancelled" };
    expect(whenDead(oco, ctx(95_000))).toBe("its condition can no longer happen");
  });

  it("places the next order when the first long fails, and only then", () => {
    const next: WhenParams = { if: [{ trade: long, on: "loss" }], then: [{ place: { account: "HL", coin: "BTC", long: false, entry: 94_000, stop: 95_500, target: null, risk: 100 } }] };
    book[1] = { status: "open", direction: "long", entryPrice: 95_000 };
    expect(whenDue(next, ctx(94_500))).toBeNull();
    book[1] = { ...book[1], status: "closed", exitPrice: 94_000 };
    expect(whenDue(next, ctx(94_000))).toBe("long 95,000 fails");
    expect(whenLine("BTC", next)).toBe("BTC if long 95,000 fails → place short 94,000 stop 95,500");
    // Ended in a win: the failure never comes.
    book[1] = { ...book[1], exitPrice: 97_000 };
    expect(whenDue(next, ctx(97_000))).toBeNull();
    expect(whenDead(next, ctx(97_000))).toBe("its condition can no longer happen");
  });

  it("waits on an order the journal has not written yet", () => {
    const p: WhenParams = { if: [{ price: 90_000, side: "below" }], then: [{ cancel: { id: null, account: "HL", oid: 99, what: "long 91,000" } }] };
    expect(whenDead(p, ctx(95_000))).toBeNull();
    const oco: WhenParams = { if: [{ trade: { id: null, account: "HL", oid: 98, what: "long 91,000" }, on: "filled" }], then: [{ cancel: { id: null, account: "HL", oid: 99, what: "short 99,000" } }] };
    expect(whenDead(oco, ctx(95_000))).toBeNull();
  });
});

describe("pegged orders", () => {
  it("keep the stop and target at their distance as the level moves", () => {
    expect(pegPrices({ long: true, stopOff: 10, targetOff: 30, stopCoeff: null, targetCoeff: null }, 150)).toEqual({ entry: 150, stop: 140, target: 180 });
    expect(pegPrices({ long: false, stopOff: 10, targetOff: null, stopCoeff: null, targetCoeff: null }, 150)).toEqual({ entry: 150, stop: 160, target: null });
  });

  it("read the stop and target off the Fib when told to", () => {
    const f = { a: { t: 0, p: 100 }, b: { t: 0, p: 200 } };
    const p = pegPrices({ long: true, stopOff: null, targetOff: null, stopCoeff: 0.786, targetCoeff: 0 }, fibAt(f, 0.618), f)!;
    expect(p.entry).toBeCloseTo(138.2, 9);
    expect(p.stop).toBeCloseTo(121.4, 9);
    expect(p.target).toBe(200);
    // A stop on the wrong side is no plan.
    expect(pegPrices({ long: true, stopOff: null, targetOff: null, stopCoeff: 0.5, targetCoeff: null }, fibAt(f, 0.618), f)).toBeNull();
  });

  const cur = { entry: 100, stop: 95, target: 110 };
  const base = { long: true, cur, mid: 105, movedAt: null, now: T0, szDecimals: 2 };
  it("move to the venue's rounding when the level has moved enough", () => {
    expect(pegDecision({ ...base, want: { entry: 101.234, stop: 96.234, target: 111.234 } })).toEqual({ move: true, to: { entry: 101.23, stop: 96.234, target: 111.23 } });
  });
  it("hold when the move is a tick, or the last was moments ago", () => {
    expect(pegDecision({ ...base, want: { entry: 100.01, stop: 95.01, target: 110.01 } })).toEqual({ move: false, why: "on the level" });
    expect(pegDecision({ ...base, movedAt: T0 - 5000, want: { entry: 102, stop: 97, target: 112 } })).toEqual({ move: false, why: "moved moments ago" });
  });
  it("hold when the price cannot be read: it cannot be told whether the level is through it", () => {
    expect(pegDecision({ ...base, mid: null, want: { entry: 101.234, stop: 96.234, target: 111.234 } })).toEqual({ move: false, why: "no price" });
  });
  it("never move a buy above the market or a sell below it: that would fill at once", () => {
    expect(pegDecision({ ...base, want: { entry: 106, stop: 101, target: 116 } })).toEqual({ move: false, why: "level is through price" });
    expect(pegDecision({ ...base, long: false, cur: { entry: 110, stop: 115, target: 100 }, want: { entry: 104, stop: 109, target: 94 } })).toEqual({ move: false, why: "level is through price" });
  });
});

describe("VWAP on the server", () => {
  it("starts where the chart's does: the UTC day, the week from Monday, the month", () => {
    const wed = Date.UTC(2026, 11, 9, 15, 30);
    expect(vwapStart("day", wed)).toBe(Date.UTC(2026, 11, 9));
    expect(vwapStart("week", wed)).toBe(Date.UTC(2026, 11, 7));
    expect(vwapStart("week", Date.UTC(2026, 11, 7, 0, 1))).toBe(Date.UTC(2026, 11, 7));
    expect(vwapStart("month", wed)).toBe(Date.UTC(2026, 11, 1));
    expect(vwapStart("anchored", wed, 123)).toBe(123);
  });
  it("is the volume-weighted typical price, read on a bar fine enough for its span", () => {
    expect(vwapOf([{ t: 0, h: 12, l: 9, c: 9, v: 1 }, { t: 1, h: 21, l: 18, c: 21, v: 3 }], 0)).toBe(17.5);
    expect(vwapOf([{ t: 0, h: 12, l: 9, c: 9, v: 1 }, { t: 1, h: 21, l: 18, c: 21, v: 3 }], 1)).toBe(20);
    expect(vwapBar(0, 6 * 3600_000).interval).toBe("1m");
    expect(vwapBar(0, 7 * 86_400_000).interval).toBe("15m");
    expect(vwapBar(0, 31 * 86_400_000).interval).toBe("1h");
  });
});

describe("a rule in one line", () => {
  it("says the market, what, and the one figure", () => {
    const fib = { kind: "fib" as const, coin: "BTC", params: { drawingId: "d1", follow: true, until: 0.618 }, state: up(), status: "live" as const };
    expect(ruleLine(fib)).toBe("BTC fib ↑ 100–200 · following");
    expect(ruleLine({ kind: "fib_alert", coin: "BTC", params: { fibId: 1, from: 0.66, to: 0.618, text: "" }, state: {}, status: "live" }, () => up())).toBe("BTC alert 0.618–0.66 · 138.2");
    expect(ruleLine({ kind: "when", coin: "xyz:GOLD", params: { if: [{ price: 2450, side: "above" }], then: [{ cancel: { id: 1, account: "HL", oid: 1, what: "long 2,400" } }] }, state: {}, status: "live" })).toBe("GOLD if up to 2,450 → cancel long 2,400");
    expect(ruleLine({ kind: "pegged_order", coin: "ETH", params: { long: true, source: { vwap: "day" } }, state: { entry: 3012.5 }, status: "live" })).toBe("ETH long on VWAP · 3,012.5");
    expect(ruleLine({ kind: "pegged_order", coin: "ETH", params: { long: false, source: { fib: { fibId: 2, coeff: 0.618 } } }, state: {}, status: "live" })).toBe("ETH short on 0.618");
  });
});
