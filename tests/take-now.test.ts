import { describe, expect, it } from "vitest";
import { takeable } from "../client/src/components/call-sheet/take-now";
import type { CoachTrade } from "../shared/call-sheet-view";
import { takeNow, type ProprBook, type ProprMarket } from "../shared/propr";
import { deskAct } from "../shared/propr-desk";
import { putBack, standing } from "../shared/propr-live";

// A made-up coach, coin and prices.
const NOW = Date.parse("2027-03-02T10:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const call = (x: Partial<CoachTrade> = {}): CoachTrade => ({ id: "t1", source: "coach-a", instrument: "ABC", status: "open", side: "long", entry: 68.8, stop: 68.1, target: 72.5, postedAt: ago(5), ...x });
const market: ProprMarket = { coin: "ABC", szDecimals: 2, mid: 68.3 };
const empty = (): ProprBook => ({ openRisk: 0, margin: 0, day: 0, sides: new Map() });
const take = (x: Partial<CoachTrade> = {}, m: ProprMarket | null = market, risk = 50, room?: number) => takeNow(call(x), m, risk, empty(), NOW, room);

describe("a call pushed through", () => {
  it("goes in at the price now with his stop and target, and loses the dollars asked for at the stop, fees included", () => {
    const { ticket: k, why } = take();
    expect(why).toBeNull();
    expect(k).toMatchObject({ coin: "ABC", side: "long", stop: 68.1, target: 72.5, market: true });
    expect(k!.entry).toBeGreaterThan(68.3);
    const lost = k!.size * (k!.entry - k!.stop) + k!.size * k!.entry * 2 * 0.00075;
    expect(lost).toBeGreaterThan(48);
    expect(lost).toBeLessThanOrEqual(50.01);
    expect(k!.risk).toBeCloseTo(lost, 1);
  });
  it("does so for a short, for a waiting call, one that is held and one of last week", () => {
    const short = take({ side: "short", entry: 68, stop: 70, target: 60 });
    expect(short.ticket).toMatchObject({ side: "short", stop: 70, target: 60, market: true });
    expect(short.ticket!.entry).toBeLessThan(68.3);
    expect(take({ status: "planned", entry: 60, stop: 55, triggerPrice: 75, triggerDir: "above" } as never).ticket).not.toBeNull();
    expect(take({ hold: true } as never).ticket).not.toBeNull();
    expect(take({ postedAt: ago(60 * 24 * 9) }).ticket).not.toBeNull();
  });
  it("is not sent past the stop, past the target, without a stop, once he is out, or without a price", () => {
    expect(take({}, { ...market, mid: 68 }).why).toBe("price is past the stop");
    expect(take({}, { ...market, mid: 73 }).why).toBe("price is past the target");
    expect(take({ stop: undefined }).ticket).toBeNull();
    expect(take({ status: "closed" }).why).toBe("the coach is out");
    expect(take({}, { ...market, mid: 0 }).why).toBe("no live price");
    expect(take({}, null).why).toBe("not a market it trades");
  });
  it("is cut to the room there is, and says when there is none", () => {
    const k = take({}, market, 50, 1000).ticket!;
    expect(k.size * k.entry).toBeLessThanOrEqual(1000);
    expect(k.size * k.entry).toBeGreaterThan(980);
    expect(take({}, market, 50, 5).why).toBe("needs too much margin");
  });
  it("counts the wider stop on the book where he goes out on a candle's close", () => {
    const x = { source: "haven-loma", entry: 68, stop: 66, invalidation: "H4 close below 66" };
    const wide = take(x).ticket!;
    const plain = take({ entry: 68, stop: 66 }).ticket!;
    expect(wide.stop).toBe(66);
    expect(wide.size).toBeLessThan(plain.size * 0.8);
    expect(wide.risk).toBeLessThanOrEqual(50.01);
  });
});

it("puts back what stood on a call however the push came to nothing, but not what filled or he took off himself", () => {
  const was = { id: "t1", why: "price is too near the stop", ticket: null } as never;
  const had = { id: "t1", state: "done", how: "closed by you" } as never;
  const pushed = (x: object) => ({ id: "t1", state: "done", forced: { key: "k", was, had }, ...x }) as never;
  for (const how of ["did not fill", "refused: no", "rejected", "expired", "never reached Propr"]) {
    const doc = { trades: [pushed({ how })], decisions: [{ id: "t1", why: null } as never], spent: undefined };
    // Pressed again before it was put back: what stood before the first press.
    expect(standing(doc, "t1")).toEqual({ was, had });
    expect(putBack(doc, (t) => t.how === "did not fill")).toHaveLength(1);
    expect(doc).toEqual({ trades: [had], decisions: [was], spent: [{ key: "k", how }] });
  }
  for (const x of [{ how: "did not fill", filledAt: 1 }, { how: "did not fill", quit: true }, { how: "the coach is out" }, { state: "resting" }]) expect(putBack({ trades: [pushed(x)], decisions: [] }, (t) => t.how === "did not fill")).toEqual([]);
});

it("reads a press for either account", () => {
  expect(deskAct.safeParse({ do: "take", id: "t1", risk: 50 }).success).toBe(true);
  expect(deskAct.safeParse({ do: "take", id: "t1" }).success).toBe(true);
  expect(deskAct.safeParse({ do: "hl", act: "take", id: "t1", risk: 50 }).success).toBe(true);
  expect(deskAct.safeParse({ do: "take", risk: 50 }).success).toBe(false);
});

describe("where the button is", () => {
  const propr = { enabled: true, on: true, size: 25_000, trades: [], coach: {} } as never as NonNullable<Parameters<typeof takeable>[1]>;
  const hl = { enabled: true, on: true, risk: { "coach-a": 500 }, trades: [] };
  const names = (...x: Parameters<typeof takeable>) => takeable(...x).map((v) => [v.id, v.usual]);
  it("is under a call that runs, for each account that is on and does not have it", () => {
    expect(names(call(), propr, hl)).toEqual([["propr", 100], ["hl", 500]]);
    expect(names(call(), { ...propr, on: false } as never, hl)).toEqual([["hl", 500]]);
    const on = { id: "t1", state: "open", filledAt: 1 } as never;
    expect(names(call(), { ...propr, trades: [on] } as never, hl)).toEqual([["hl", 500]]);
    expect(names(call(), { ...propr, trades: [{ id: "t1", state: "done" }] } as never, { ...hl, trades: [on] })).toEqual([["propr", 100]]);
    expect(names(call(), undefined, undefined)).toEqual([]);
  });
  it("is not under a finished call, a level or a wallet's trade", () => {
    for (const x of [{ status: "closed" }, { id: "lv:1" }, { wallet: true }]) expect(names(call(x as never), propr, hl)).toEqual([]);
  });
});
