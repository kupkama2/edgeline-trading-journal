import { describe, expect, it } from "vitest";
import { coachRail, coachView, postContext, newsByThing, nextCoach, unseenMarks } from "../shared/call-sheet-coach";
import type { CallCtx, CallDoc, CoachTrade } from "../shared/call-sheet-view";

const base = (calls: CallDoc[], trades: CoachTrade[] = [], extra: Partial<CallCtx> = {}): CallCtx => ({
  calls,
  trades,
  candles: {},
  sources: { "c-one": { name: "Coach One" }, "c-two": { name: "Coach Two" }, "c-three": { name: "Coach Three" } },
  hidden: new Set(),
  tiers: {},
  untracked: { trades: new Set(), coaches: new Set() },
  now: Date.parse("2026-03-10T15:00:00Z"),
  ...extra,
});
const DAY = "2026-03-10";

describe("a coach's merged view", () => {
  it("shows Monday's ES and Tuesday's BTC together, newest bias and when", () => {
    const v = coachView(
      base([
        { id: "a", date: "2026-03-09", source: "c-one", at: "2026-03-09T08:00:00Z", items: [{ instrument: "ES", bias: "bearish", levels: [{ label: "Box high", price: 6000 }] }] },
        { id: "b", date: "2026-03-10", source: "c-one", at: "2026-03-10T09:00:00Z", items: [{ instrument: "BTC", bias: "bullish" }] },
      ]),
      "c-one",
      DAY,
    );
    expect(v.instruments.map((i) => i.instrument)).toEqual(["BTC", "ES"]);
    const es = v.instruments.find((i) => i.instrument === "ES")!;
    expect(es.bias).toBe("bearish");
    expect(es.date).toBe("2026-03-09");
    expect(es.levels[0].from).toBe("2026-03-09");
    expect(v.lastAt).toBe("2026-03-10T09:00:00Z");
    expect(v.timeline.map((u) => u.id)).toEqual(["b", "a"]);
  });

  it("within the day, lets a later post's level with the same label or price replace the earlier one, and keeps the rest", () => {
    const v = coachView(
      base([
        { id: "a", date: DAY, source: "c-one", at: "2026-03-10T08:00:00Z", items: [{ instrument: "ES", at: "2026-03-10T08:00:00Z", levels: [{ label: "Weekly VAH", price: 6010 }, { label: "Resistance", price: 6100 }, { label: "Low", price: 5900 }] }] },
        { id: "b", date: DAY, source: "c-one", at: "2026-03-10T14:00:00Z", items: [{ instrument: "ES", at: "2026-03-10T14:00:00Z", levels: [{ label: "weekly vah", price: 6020 }, { label: "Shelf", price: 6100.5 }] }] },
      ]),
      "c-one",
      DAY,
    );
    expect(v.instruments[0].levels.map((l) => [l.label, l.price])).toEqual([
      ["weekly vah", 6020],
      ["Shelf", 6100.5],
      ["Low", 5900],
    ]);
  });

  it("drops yesterday's levels not posted again today, but carries them while today gave none", () => {
    const v = coachView(
      base([
        { id: "a", date: "2026-03-09", source: "c-one", items: [{ instrument: "ES", levels: [{ label: "Old low", price: 5900 }, { label: "Swing low", price: 5800, horizon: "swing" }] }, { instrument: "NQ", levels: [{ label: "NQ shelf", price: 21000 }] }] },
        { id: "b", date: DAY, source: "c-one", items: [{ instrument: "ES", levels: [{ label: "Today", price: 6000 }] }, { instrument: "NQ", bias: "bullish" }] },
      ]),
      "c-one",
      DAY,
    );
    expect(v.instruments.find((i) => i.instrument === "ES")!.levels.map((l) => l.label)).toEqual(["Today"]);
    // With older levels asked for, the ones not posted again come back, marked with their day.
    const w = coachView(
      base([
        { id: "a", date: "2026-03-09", source: "c-one", items: [{ instrument: "ES", levels: [{ label: "Old low", price: 5900 }, { label: "Swing low", price: 5800, horizon: "swing" }] }] },
        { id: "b", date: DAY, source: "c-one", items: [{ instrument: "ES", levels: [{ label: "Today", price: 6000 }, { label: "Same low", price: 5900 }] }] },
        { id: "c", date: "2026-03-01", source: "c-one", items: [{ instrument: "ES", levels: [{ label: "Far plain", price: 5700 }, { label: "Far swing", price: 5600, horizon: "swing" }] }] },
      ]),
      "c-one",
      DAY,
      { older: true },
    );
    expect(w.instruments[0].levels.map((l) => [l.label, l.from])).toEqual([
      ["Today", null],
      ["Same low", null],
      ["Swing low", "2026-03-09"],
      ["Far swing", "2026-03-01"],
    ]);
    expect(v.instruments.find((i) => i.instrument === "NQ")!.levels.map((l) => l.label)).toEqual(["NQ shelf"]);
  });

  it("never merges two levels of one post: a box and the levels inside it all stay", () => {
    const v = coachView(
      base([{ id: "a", date: DAY, source: "c-one", items: [{ instrument: "NQ", levels: [{ label: "Box", price: 21000, priceHigh: 21040 }, { label: "Box", price: 21000 }, { label: "Inside 1", price: 21010 }, { label: "Inside 2", price: 21010.5 }] }] }]),
      "c-one",
      DAY,
    );
    expect(v.instruments[0].levels).toHaveLength(4);
  });

  it("drops an older day's swing level too once a newer day gives levels", () => {
    const v = coachView(
      base([
        { id: "a", date: "2026-03-02", source: "c-one", items: [{ instrument: "BTC", levels: [{ label: "Yearly open", price: 90000, horizon: "swing" }, { label: "Intraday", price: 95000 }] }] },
        { id: "b", date: DAY, source: "c-one", items: [{ instrument: "BTC", bias: "bullish", levels: [{ label: "Today", price: 97000, confidence: "check" }] }] },
      ]),
      "c-one",
      DAY,
    );
    const labels = v.instruments[0].levels.map((l) => l.label);
    expect(labels).toEqual(["Today"]);
    expect(v.instruments[0].levels[0].confidence).toBe("check");
  });

  it("tells when the bias flipped since the post before", () => {
    const v = coachView(
      base([
        { id: "a", date: "2026-03-09", source: "c-one", items: [{ instrument: "ES", bias: "bearish", at: "2026-03-09T08:00:00Z" }] },
        { id: "b", date: DAY, source: "c-one", items: [{ instrument: "ES", bias: "none" }, { instrument: "NQ", bias: "bullish" }] },
        { id: "c", date: DAY, source: "c-one", at: "2026-03-10T14:00:00Z", items: [{ instrument: "ES", bias: "bullish", at: "2026-03-10T14:00:00Z" }] },
      ]),
      "c-one",
      DAY,
    );
    const es = v.instruments.find((i) => i.instrument === "ES")!;
    expect(es.flipped).toEqual({ from: "bearish", at: "2026-03-09T08:00:00Z" });
    expect(v.instruments.find((i) => i.instrument === "NQ")!.flipped).toBeNull();
  });

  it("lists trades open, then waiting for a fill, then closed in the last two days", () => {
    const v = coachView(
      base(
        [{ id: "a", date: DAY, source: "c-one", items: [{ instrument: "BTC" }, { instrument: "ES" }] }],
        [
          { id: "t1", source: "c-one", instrument: "AAA", status: "win", closedAt: "2026-03-09T10:00:00Z" },
          { id: "t2", source: "c-one", instrument: "ES", status: "planned", date: DAY },
          { id: "t3", source: "c-one", instrument: "ES", status: "open", openedAt: "2026-03-10T08:00:00Z" },
          { id: "t4", source: "c-one", instrument: "AAA", status: "loss", closedAt: "2026-03-01T10:00:00Z" },
          { id: "t5", source: "c-two", instrument: "ES", status: "open" },
        ],
      ),
      "c-one",
      DAY,
    );
    expect([...v.trades.open, ...v.trades.planned, ...v.trades.closed].map((t) => t.id)).toEqual(["t3", "t2", "t1"]);
  });

  it("lists the tickers newest call first", () => {
    const v = coachView(
      base(
        [
          { id: "a", date: DAY, at: "2026-03-10T07:00:00Z", source: "c-one", items: [{ instrument: "ES" }, { instrument: "NQ", at: "2026-03-10T09:30:00Z" }] },
          { id: "b", date: DAY, at: "2026-03-10T08:15:00Z", source: "c-one", items: [{ instrument: "BTC" }] },
        ],
        [],
      ),
      "c-one",
      DAY,
    );
    expect(v.instruments.map((i) => i.instrument)).toEqual(["NQ", "BTC", "ES"]);
  });

  it("marks whether other Main coaches lean the same way", () => {
    const v = coachView(
      base(
        [
          { id: "a", date: DAY, source: "c-one", items: [{ instrument: "ES", bias: "bullish" }] },
          { id: "b", date: DAY, source: "c-two", items: [{ instrument: "ES", bias: "bearish" }] },
          { id: "c", date: DAY, source: "c-three", items: [{ instrument: "ES", bias: "bullish" }] },
        ],
        [],
        { tiers: { "c-one": "t1", "c-two": "t1", "c-three": "other" } },
      ),
      "c-one",
      DAY,
    );
    expect(v.instruments[0].others).toEqual({ with: 0, against: 1 });
  });
});

describe("the coach rail", () => {
  const ctx = base(
    [
      { id: "a", date: DAY, source: "c-one", at: "2026-03-10T08:00:00Z", items: [{ instrument: "ES" }] },
      { id: "b", date: DAY, source: "c-two", at: "2026-03-10T12:00:00Z", items: [{ instrument: "ES" }] },
      { id: "c", date: DAY, source: "c-three", at: "2026-03-10T13:00:00Z", items: [{ instrument: "ES" }] },
    ],
    [],
    { tiers: { "c-one": "t1", "c-two": "other", "c-three": "muted" } },
  );
  it("puts Main first, leaves the muted out and the silent apart", () => {
    const quietCtx = { ...ctx, sources: { ...ctx.sources, "c-four": { name: "Coach Four" } } };
    const r = coachRail(quietCtx, DAY, { "c-two": 2 });
    expect(r.rows.map((x) => x.id)).toEqual(["c-one", "c-two"]);
    expect(r.rows[1].unseen).toBe(2);
    expect(r.quiet).toEqual(["c-four"]);
  });
  it("goes to the next coach with something new, else the next one", () => {
    const rows = coachRail(ctx, DAY, { "c-two": 1 }).rows;
    expect(nextCoach(rows, "c-one")).toBe("c-two");
    expect(nextCoach(rows, "c-two")).toBe("c-one");
    expect(nextCoach(coachRail(ctx, DAY).rows, "c-two", -1)).toBe("c-one");
  });
});

import { laterTargets, tradeLadders } from "../shared/call-sheet-trades";
describe("a layered entry", () => {
  const t: CoachTrade = { id: "x", source: "c-one", instrument: "AAA", status: "open", entry: 100, ladders: [100, 95, 90], filled: [100], target: 120, targets: [120, 130] };
  it("lists every rung and which are filled", () => {
    expect(tradeLadders(t)).toEqual([
      { price: 100, n: 1, filled: true },
      { price: 95, n: 2, filled: false },
      { price: 90, n: 3, filled: false },
    ]);
    expect(tradeLadders({ ...t, ladders: [100] })).toEqual([]);
  });
  it("keeps the targets after the first", () => {
    expect(laterTargets(t)).toEqual([130]);
  });
});

describe("what is new, one thing at a time", () => {
  it("is one row per coach and market, newest first", () => {
    const g = newsByThing([
      { at: "2026-03-10T09:00:00Z", kind: "call", source: "c-one", instrument: "ES" },
      { at: "2026-03-10T10:00:00Z", kind: "call", source: "c-two", instrument: "BTC" },
      { at: "2026-03-10T11:00:00Z", kind: "level", source: "c-one", instrument: "NQ" },
      { at: "2026-03-10T08:00:00Z", kind: "trade_open", source: "c-one", instrument: "NQ", tradeId: "t9" },
    ]);
    expect(g.map((x) => [x.source, x.instruments.join(" "), x.items.length])).toEqual([
      ["c-one", "NQ", 2],
      ["c-two", "BTC", 1],
      ["c-one", "ES", 1],
    ]);
  });
});

describe("what is new in a group of lines", () => {
  it("marks each instrument once, and the trades named", () => {
    const items = [
      { at: "2026-03-10T09:00:00Z", kind: "call", source: "c-one", instrument: "ES" },
      { at: "2026-03-10T11:00:00Z", kind: "level", source: "c-one", instrument: "NQ" },
      { at: "2026-03-10T08:00:00Z", kind: "trade_open", source: "c-one", instrument: "NQ", tradeId: "t9" },
    ];
    expect(unseenMarks(items)).toEqual({ instruments: new Set(["ES", "NQ"]), trades: new Set(["t9"]) });
  });
});

it("isolates the selected item even with same-day posts, other coaches and trades on that market", () => {
  const selected = { instrument: "BTC", levels: [{ label: "Hold", price: 99 }] };
  const ctx = base([
    { id: "earlier", date: DAY, at: DAY + "T08:00:00Z", source: "c-one", items: [{ instrument: "BTC", levels: [{ price: 88 }] }] },
    { id: "latest", date: DAY, at: DAY + "T10:00:00Z", source: "c-one", items: [selected, { instrument: "ETH" }] },
    { id: "other", date: DAY, source: "c-two", items: [{ instrument: "BTC" }] },
  ], [{ id: "old", source: "c-one", instrument: "BTC", status: "open", date: DAY }]);
  const btc = coachView(ctx, "c-one", DAY).instruments.find(i => i.instrument === "BTC")!;
  const post = postContext(ctx, btc);
  expect(post.calls).toEqual([{ ...ctx.calls[1], items: [selected] }]);
  expect(post.trades).toEqual([]);
  expect(postContext(ctx, { ...btc, item: null }).calls).toEqual([]);
  expect(ctx.trades).toHaveLength(1);
  // The trades the post itself gave or updated belong to it; another market's, or another post's, do not.
  const gave = [{ id: "own", postId: "p9" }, { id: "updated", postId: "p1", lastPostId: "p9" }, { id: "since", postId: "p1", sourcePosts: ["p9"], lastPostId: "p2" }, { id: "eth", postId: "p9", instrument: "ETH" }, { id: "other", postId: "p8" }, { id: "none" }]
    .map((t) => ({ source: "c-one", instrument: "BTC", status: "open", date: DAY, ...t }));
  expect(postContext({ ...ctx, trades: gave }, { ...btc, item: { ...selected, postId: "p9" } }).trades.map((t) => t.id)).toEqual(["own", "updated", "since"]);
});
