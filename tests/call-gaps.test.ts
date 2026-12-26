import { expect, it } from "vitest";
import { callGaps, planPrices, pricesIn, type GapInput } from "../shared/call-gaps";

// Wednesday 4 March 2026, 20:00 in Prague.
const now = Date.parse("2026-03-04T19:00:00Z");
const schedule = { tz: "Europe/Prague", windowMin: 120, slots: [{ days: [1, 3], time: "10:00", show: "Daily Update", coach: "a" }, { days: [3], time: "19:00", show: "Live Trading", coach: "a" }, { days: [3], time: "12:00", show: "Guest", coach: "b", confirmed: false }] };
const base: GapInput = { calls: [], trades: [], videos: [], schedule: null, settled: {}, now, days: 3 };
const keys = (x: Partial<GapInput>) => callGaps({ ...base, ...x }).map((g) => g.key);
const call = (plan: string[], instrument = "BTC", levels: { price: number }[] = []) => [{ id: "c", date: "2026-03-04", source: "a", items: [{ instrument, plan, levels: levels as never }] }];
const trade = (o: object) => ({ id: "t", source: "a", instrument: "BTC", status: "planned", side: "long", date: "2026-03-04", entry: 100, stop: 90, ...o });

it("reads prices, not averages, ratios, percentages or timeframes", () => {
  expect(pricesIn("dips to 46,400-46,500 or 51k")).toEqual([46400, 46500, 51000]);
  expect(pricesIn("under the H4 100 MA, 200 EMA, H1 13 EMA, 2:1, 50% and 15m, rank #1")).toEqual([]);
  expect(pricesIn("~0.0587 and 1.6398")).toEqual([0.0587, 1.6398]);
});

it("takes the prices a plan acts at, and nothing from what was done, thought or already saved", () => {
  expect(planPrices("If BTC sweeps 48,107 and drops to 47,550 → long → 52,339, stop 46,000")).toEqual([48107, 47550]);
  expect(planPrices("Above 47,500 → 49,500")).toEqual([47500]);
  expect(planPrices("If NQ drops below 27,700 → no longs on NQ")).toEqual([]);
  expect(planPrices("If the range breaks up → 55,000")).toEqual([]);
  expect(planPrices("Bias: bullish above 47,500 → 49,500")).toEqual([]);
  expect(planPrices("Long from 44,120 → 46,372 (trades/2026-03-04-a-1)")).toEqual([]);
});

it("lists a plan until a trade is entered or waits there", () => {
  const calls = call(["If BTC reclaims 47,500 → long to 49,500"]);
  expect(keys({ calls })).toEqual(["plan:c:BTC:47500"]);
  expect(keys({ calls, trades: [trade({ entry: 47520, stop: 46000 })] })).toEqual([]);
  expect(keys({ calls, trades: [trade({ entry: 47800, stop: 46000, triggerPrice: 47500 })] })).toEqual([]);
  // A target at the same price is another plan, and so is another coach's trade.
  expect(keys({ calls, trades: [trade({ entry: 45000, stop: 44000, target: 47500 })] })).toEqual(["plan:c:BTC:47500"]);
  expect(keys({ calls, trades: [trade({ source: "b", entry: 47500, stop: 46000 })] })).toEqual(["plan:c:BTC:47500"]);
  expect(keys({ calls, settled: { "plan:c:BTC:47500": "he called it off" } })).toEqual([]);
});

it("leaves futures plans at a saved level to the pilot", () => {
  expect(keys({ calls: call(["If ES dips to 7,266 → long"], "ES", [{ price: 7266 }]) })).toEqual([]);
  expect(keys({ calls: call(["If BTC dips to 7,266 → long"], "BTC", [{ price: 7266 }]) })).toEqual(["plan:c:BTC:7266"]);
});

it("lists running trades nothing can act on", () => {
  expect(callGaps({ ...base, trades: [trade({ stop: null }), trade({ id: "u", status: "win", stop: null }), trade({ id: "w", source: "pf-x", stop: null }), trade({ id: "old", date: "2026-01-04", stop: null })] })).toEqual([
    { key: "trade:t", kind: "trade", source: "a", what: "BTC long planned: no stop" },
  ]);
});

it("lists a bare copy of a trade that is there in full, however old", () => {
  const full = trade({ id: "full", status: "win", date: "2026-01-04", openedAt: "2026-01-04T19:05:31Z" });
  const bare = trade({ id: "bare", status: "open", date: "2026-01-04", openedAt: "2026-01-04T19:05:00Z", entry: null });
  expect(keys({ trades: [full, bare] })).toEqual(["double:bare"]);
  expect(keys({ trades: [full, { ...bare, side: "short" }] })).toEqual([]);
});

it("lists scheduled shows with no video, once they have had time to be found", () => {
  // Monday's and today's morning show; not tonight's, one hour old, nor the one whose host is a guess.
  expect(keys({ schedule })).toEqual(["show:2026-03-04:10:00:a", "show:2026-03-02:10:00:a"]);
  const read = { source: "a", deep: { transcript: true } };
  const videos = [{ id: "yt_1", at: "2026-03-04T09:10:00Z", title: "BTC and stocks", ...read }, { id: "yt_2", at: "2026-03-02T14:00:00Z", title: "Daily Update 2 March", ...read }];
  expect(keys({ schedule, videos })).toEqual([]);
});

it("lists a show that was not read, unless its other version was", () => {
  const live = { id: "yt_live", source: "a", at: "2026-03-04T09:00:00Z", title: "Daily Update", tldr: "x", editUrl: "https://www.youtube.com/watch?v=edit" };
  const monday = { id: "yt_m", source: "a", at: "2026-03-02T09:00:00Z", title: "Daily Update", deep: { transcript: true } };
  expect(keys({ schedule, videos: [live, monday] })).toEqual(["unread:yt_live"]);
  expect(keys({ schedule, videos: [live, monday, { id: "yt_edit", source: "a", at: "2026-03-04T15:00:00Z", deep: { transcript: true } }] })).toEqual([]);
  expect(keys({ schedule, videos: [{ ...live, status: "skip" }, monday] })).toEqual([]);
});
