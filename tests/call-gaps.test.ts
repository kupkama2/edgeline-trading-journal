import { expect, it } from "vitest";
import { callGaps, planOf, pricesIn, type GapInput } from "../shared/call-gaps";

// Wednesday 4 March 2026, 20:00 in Prague.
const now = Date.parse("2026-03-04T19:00:00Z");
const schedule = { tz: "Europe/Prague", windowMin: 120, slots: [{ days: [1, 3], time: "10:00", show: "Daily Update", coach: "a" }, { days: [3], time: "19:00", show: "Live Trading", coach: "a" }, { days: [3], time: "12:00", show: "Guest", coach: "b", confirmed: false }] };
const base: GapInput = { calls: [], trades: [], videos: [], schedule: null, settled: {}, now, days: 3 };
const keys = (x: Partial<GapInput>) => callGaps({ ...base, ...x }).map((g) => g.key);
const call = (plan: string[], instrument = "BTC", levels: { price: number }[] = []) => [{ id: "c", date: "2026-03-04", source: "a", items: [{ instrument, plan, levels: levels as never }] }];
const trade = (o: object) => ({ id: "t", source: "a", instrument: "BTC", status: "planned", side: "long", date: "2026-03-04", entry: 100, stop: 90, ...o });

it("reads prices, not averages, ratios, percentages, counts, dates or timeframes", () => {
  expect(pricesIn("dips to 46,400-46,500 or 51k")).toEqual([46400, 46500, 51000]);
  expect(pricesIn("under the H4 100 MA, 200 EMA, H1 13 EMA, 9/21 EMA, 2:1, 50%, 61.8% and 15m, 15 min, rank #1, 1.2M")).toEqual([]);
  expect(pricesIn("2 closes above 47,500: long on 4 Jan or Feb 16")).toEqual([47500]);
  expect(pricesIn("~0.0587 and 1.6398, 46-46.5k")).toEqual([0.0587, 1.6398, 46000, 46500]);
  // One long run of digits costs no time.
  expect(pricesIn("1".repeat(100_000)).length).toBeLessThan(2);
});

it("takes the prices a plan acts at and its side, however the line opens", () => {
  const at = (line: string) => planOf(line);
  expect(at("If BTC sweeps 48,107 and drops to 47,550 → long → 52,339, stop 46,000")).toEqual({ at: [48107, 47550], side: "long" });
  expect(at("Above 47,500 → 49,500")).toEqual({ at: [47500], side: null });
  for (const line of ["Longs from 46,000 → 47,000", "- If BTC dips to 46,000 → long", "1. On a dip to 46,000 → long", "When BTC reclaims 46,000 → long", "Limit long at 46,000", "If BTC dips to 46,000: long, stop 45,000, target 49,000", "If BTC dips to 46,000, no shorts there → long"]) expect(at(line), line).toEqual({ at: [46000], side: "long" });
});

it("passes over what was done, thought, left out or already saved", () => {
  for (const line of ["If NQ drops below 27,700 → no longs on NQ", "If the range breaks up → 55,000", "Bias: long above 47,500 → 49,500", "Took: long 47,500", "Long from 44,120 → 46,372 (trades/2026-03-04-a-1)", "If BTC dips to 46,000 → long (not a trade: he would pass)", "", "If BTC dips 2.5% → long"]) expect(planOf(line), line).toBeNull();
});

it("keeps two opposite plans at one price apart, and wants a trade on the plan's own side", () => {
  const calls = call(["If BTC holds above 47,500 → long → 49,500", "If BTC loses 47,500 → short → 45,000"]);
  expect(keys({ calls })).toEqual(["plan:c:BTC:long:47500", "plan:c:BTC:short:47500"]);
  expect(keys({ calls, trades: [trade({ status: "win", entry: 47500, stop: 47000 })] })).toEqual(["plan:c:BTC:short:47500"]);
});

it("lists a document it cannot read, and all the rest", () => {
  const bad = [{ id: "x", date: "2026-03-04", source: "a", items: [null, { instrument: "ES", levels: [null], plan: [null, 5, "If ES dips to 7,000 → long"] }] }, { id: "y", date: "2026-03-04", source: "a", items: {} }, ...call(["If BTC reclaims 47,500 → long"])] as never;
  expect(keys({ calls: bad, trades: [trade({ zone: "?" , stop: null }), { id: "z", status: "open" }] as never })).toEqual(["plan:x:ES:long:7000", "plan:c:BTC:long:47500", "trade:t", "trade:z"]);
  for (const s of [{}, { overrides: [{ date: "2026-03-04", time: "09:00", coach: "a" }] }, { slots: [{ coach: "a" }, { coach: "a", days: [3] }, null] }]) expect(() => keys({ schedule: s as never, videos: [{ id: "yt_1", source: "a", title: 5 }] as never }), JSON.stringify(s)).not.toThrow();
  expect(keys({ schedule: { ...schedule, tz: "CET/Prague" }, trades: [trade({ stop: null })] })).toEqual(["broken:meta/streamSchedule", "trade:t"]);
});

it("lists a plan until a trade is entered or waits there", () => {
  const calls = call(["If BTC reclaims 47,500 → long to 49,500"]);
  expect(keys({ calls })).toEqual(["plan:c:BTC:long:47500"]);
  expect(keys({ calls, trades: [trade({ entry: 47520, stop: 46000 })] })).toEqual([]);
  expect(keys({ calls, trades: [trade({ entry: 47800, stop: 46000, triggerPrice: 47500 })] })).toEqual([]);
  // A target at the same price is another plan, and so is another coach's trade.
  expect(keys({ calls, trades: [trade({ entry: 45000, stop: 44000, target: 47500 })] })).toEqual(["plan:c:BTC:long:47500"]);
  expect(keys({ calls, trades: [trade({ source: "b", entry: 47500, stop: 46000 })] })).toEqual(["plan:c:BTC:long:47500"]);
  expect(keys({ calls, settled: { "plan:c:BTC:long:47500": "he called it off" } })).toEqual([]);
});

it("leaves futures plans at a saved level to the pilot", () => {
  expect(keys({ calls: call(["If ES dips to 7,266 → long"], "ES", [{ price: 7266 }]) })).toEqual([]);
  expect(keys({ calls: call(["If BTC dips to 7,266 → long"], "BTC", [{ price: 7266 }]) })).toEqual(["plan:c:BTC:long:7266"]);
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
  // Today's and Monday's morning show; not tonight's, one hour old, nor the one whose host is a guess.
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

it("wants a video for each show of a day, and moves only the coach's own show", () => {
  const twice = { tz: "Europe/Prague", slots: [{ days: [3], time: "08:00", show: "Daily Update", coach: "a" }, { days: [3], time: "14:00", show: "Daily Update", coach: "a" }, { days: [3], time: "09:00", show: "Daily Update", coach: "b" }] };
  const one = { id: "yt_1", source: "a", at: "2026-03-04T13:05:00Z", title: "Daily Update", deep: { transcript: true } };
  expect(keys({ schedule: twice, videos: [one] })).toEqual(["show:2026-03-04:08:00:a", "show:2026-03-04:09:00:b"]);
  // Its edit is the same show.
  expect(keys({ schedule: twice, videos: [{ ...one, editUrl: "https://youtu.be/e" }, { ...one, id: "yt_e" }] })).toEqual(["show:2026-03-04:08:00:a", "show:2026-03-04:09:00:b"]);
  const moved = { ...twice, overrides: [{ date: "2026-03-04", time: "11:00", show: "Daily Update", coach: "a" }] };
  expect(keys({ schedule: moved })).toEqual(["show:2026-03-04:11:00:a", "show:2026-03-04:09:00:b"]);
});

it("does not lose what has no readable date", () => {
  expect(keys({ trades: [trade({ date: undefined, stop: null }), trade({ id: "u", date: "some day", stop: null })] })).toEqual(["trade:t", "trade:u"]);
  expect(keys({ schedule, videos: [{ id: "yt_1", source: "a", at: "", date: "2026-03-04", title: "Daily Update" }, { id: "yt_2", source: "a", date: "2026-03-02", title: "Daily Update", deep: { frames: 3 } }] })).toEqual(["unread:yt_1"]);
});

it("counts a late show's time to be read across midnight", () => {
  const late = { tz: "Europe/Prague", slots: [{ days: [3], time: "22:00", show: "Late", coach: "a" }] };
  expect(keys({ schedule: late, now: Date.parse("2026-03-04T23:30:00Z") })).toEqual([]);
  expect(keys({ schedule: late, now: Date.parse("2026-03-05T01:30:00Z") })).toEqual(["show:2026-03-04:22:00:a"]);
});

it("finds the price wherever a line puts it", () => {
  const cases: [string, number[], string | null][] = [
    ["If BTC sweeps the stops below 46,000 → long", [46000], "long"],
    ["If BTC hits the target at 49,500 → short", [49500], "short"],
    ["If BTC dips to 46,000/45,500 → long", [46000, 45500], "long"],
    ["If ES dips to 7,000 points → long", [7000], "long"],
    ["If BTC sells off into 46,000 → long", [46000], "long"],
    ["If BTC sells off to 46,000 → 49,000", [46000], null],
    ["Hold 47,500 → 49,500", [47500], null],
    ["Update: if BTC dips to 46,000 → long", [46000], "long"],
    ["Live stream 4 Mar: below 45,000 → 44,000", [45000], null],
  ];
  for (const [line, at, side] of cases) expect(planOf(line), line).toEqual({ at, side });
  expect(keys({ calls: call(["If BTC sweeps 48,107 and drops to 47,550 → long", "If BTC breaks 48,107 and retests → long"]) })).toHaveLength(2);
});

it("does not let another video stand in for a missed show", () => {
  const day = { tz: "Europe/Prague", slots: [{ days: [3], time: "10:00", show: "Daily Update", coach: "a" }, { days: [3], time: "14:00", show: "Daily Update", coach: "a" }] };
  const video = (id: string, at: string, o = {}) => ({ id, source: "a", at: `2026-03-04T${at}:00Z`, title: "Daily Update", deep: { transcript: true }, ...o });
  expect(keys({ schedule: day, videos: [video("yt_1", "09:10"), video("yt_2", "10:30")] })).toEqual(["show:2026-03-04:14:00:a"]);
  expect(keys({ schedule: day, videos: [video("yt_1", "09:10", { title: "60s clip", status: "skip", deep: undefined }), video("yt_2", "13:00")] })).toEqual(["show:2026-03-04:10:00:a"]);
  // One more show that day, by an override with no name, moves none of the others.
  expect(keys({ schedule: { ...day, overrides: [{ date: "2026-03-04", time: "15:00", coach: "a" }] } })).toHaveLength(3);
});
