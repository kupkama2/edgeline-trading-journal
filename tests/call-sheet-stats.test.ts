import { describe, expect, it } from "vitest";
import { pcRunPatch, videoRead, aggLevels, coachPerf, coachVerdict, newTradeIds, rankCoaches, scoredLevels, sortedVideos, tradeCall, tradeResultPatch, videoCall, videoStatus, type ScoredLevel } from "../shared/call-sheet-stats";
import { feedKey } from "../shared/call-sheet-desk";
import type { CoachTrade } from "../shared/call-sheet-view";

const lvl = (src: string, status: string, kind = "support", extra: Record<string, unknown> = {}): ScoredLevel => ({ date: "2026-03-10", src, inst: "ES", l: { price: 5000, kind }, o: { status, overshoot: 2, bounce: 20, overshootPct: 0.04, bouncePct: 0.4, ...extra } });
const tr = (id: string, source: string, status: string, r?: number, date = "2026-03-10"): CoachTrade => ({ id, source, instrument: "ES", status, side: "long", date, ...(r == null ? {} : { r }) });

describe("a coach's record", () => {
  const trades = [tr("1", "a", "win", 2), tr("2", "a", "loss", -1), tr("3", "a", "win", 1.5), tr("4", "a", "be", 0), tr("5", "a", "open"), tr("6", "a", "loss", -1, "2026-03-11"), tr("7", "b", "win", 3)];
  const rows = [lvl("a", "held"), lvl("a", "held", "resistance", { laterBroke: true }), lvl("a", "broke"), lvl("a", "waiting"), lvl("b", "held")];
  const p = coachPerf("a", rows, trades);
  it("adds up the trades that carry an R figure, open ones left out", () => {
    expect(p).toMatchObject({ W: 2, L: 2, F: 1, O: 1, closed: 5, nR: 5, sum: 1.5, best: 2, worst: -1, winRate: 0.5 });
    expect(p.avg).toBeCloseTo(0.3);
    expect(p.avgWin).toBeCloseTo(1.75);
    expect(p.avgLoss).toBe(-1);
    // Closed trades only, the newest last.
    expect(p.form).toHaveLength(5);
    expect(p.form[4].id).toBe("6");
    expect(p.form.some((t) => t.status === "open")).toBe(false);
  });
  it("counts levels touched, by side, and those that failed later", () => {
    expect(p.lv).toMatchObject({ n: 4, touched: 3, react: 2, clean: 1, fail: 1, front: 0, long: { n: 2, ok: 1 }, short: { n: 1, ok: 1 }, b15: 20, scalp: false });
    expect(p.lv.rate).toBeCloseTo(2 / 3);
  });
  it("gives a verdict by trades first, by levels second, and none on too little", () => {
    expect(coachVerdict(p)).toEqual({ cls: "bullish", txt: "Profitable so far" });
    expect(coachVerdict(coachPerf("b", rows, trades)).txt).toBe("Too little data");
    const many = Array.from({ length: 8 }, (_, i) => lvl("c", i < 2 ? "held" : "broke"));
    expect(coachVerdict(coachPerf("c", many, [])).txt).toBe("Levels mostly fail");
  });
  it("ranks those with R figures by total R", () => {
    expect(rankCoaches([coachPerf("c", rows, trades), p, coachPerf("b", rows, trades)]).map((x) => x.id)).toEqual(["b", "a", "c"]);
  });
  it("aggregates levels in percent across instruments and in price for one", () => {
    expect(aggLevels(rows.filter((r) => r.src === "a"))).toMatchObject({ n: 4, reached: 3, held: 2, broke: 1, open: 1, bounce: 0.4, through: 0.04 });
    expect(aggLevels(rows, "ES").bounce).toBe(20);
    expect(aggLevels([]).heldRate).toBeNull();
  });
});

describe("levels with an outcome", () => {
  it("keeps priced levels with a stored or scored outcome and leaves a muted coach out", () => {
    const calls = [
      { id: "x", date: "2026-03-10", source: "a", at: "2026-03-10T08:00:00Z", items: [{ instrument: "ES", levels: [{ price: 5000, outcome: { status: "held", reactionComplete: true } }, { price: "the highs" }, { price: 4900 }] }] },
      { id: "y", date: "2026-03-10", source: "b", items: [{ instrument: "ES", levels: [{ price: 5100, outcome: { status: "broke", reactionComplete: true } }] }] },
    ];
    const rows = scoredLevels({ calls, candles: {}, hidden: new Set(), tiers: { b: "muted" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ src: "a", inst: "ES", o: { status: "held" }, l: { lvAt: "2026-03-10T08:00:00Z" } });
  });
});

describe("the feed's new trades", () => {
  it("are those of the last change, less the dismissed", () => {
    const items = [
      { at: "t2", kind: "trade_open", source: "a", instrument: "ES", text: "long", tradeId: "1" },
      { at: "t2", kind: "trade_open", source: "a", instrument: "NQ", text: "short", tradeId: "2" },
      { at: "t1", kind: "trade_open", source: "a", instrument: "BTC", text: "long", tradeId: "3" },
    ];
    expect(Array.from(newTradeIds({ items, lastChangeAt: "t2" }, new Set([feedKey(items[1])])))).toEqual(["1"]);
    expect(newTradeIds(null, new Set()).size).toBe(0);
  });
});

describe("videos", () => {
  const ctx = { hidden: new Set<string>(), tiers: { a: "t1" as const, c: "muted" as const } };
  it("are sorted first tier first, then newest, with muted coaches left out", () => {
    const vs = [
      { id: "1", source: "b", at: "2026-03-10T10:00:00Z" },
      { id: "2", source: "a", at: "2026-03-09T10:00:00Z" },
      { id: "3", source: "c", at: "2026-03-11T10:00:00Z" },
      { id: "4", source: "a", at: "2026-03-10T10:00:00Z" },
    ];
    expect(sortedVideos(vs, ctx).map((v) => v.id)).toEqual(["4", "2", "1"]);
    expect(videoStatus({})).toBe("new");
    expect(videoStatus({ status: "queue" })).toBe("queue");
  });
  it("find their stored call by link, or as the coach's only video call that day", () => {
    const calls = [
      { id: "c1", date: "2026-03-10", source: "a", link: "https://example.com/v1" },
      { id: "c2", date: "2026-03-11", source: "a", format: "video" },
    ];
    const vids = [
      { id: "1", source: "a", date: "2026-03-10", url: "https://example.com/v1" },
      { id: "2", source: "a", date: "2026-03-11" },
      { id: "3", source: "a", date: "2026-03-12" },
    ];
    expect(videoCall(vids[0], calls, vids)?.id).toBe("c1");
    expect(videoCall(vids[1], calls, vids)?.id).toBe("c2");
    expect(videoCall(vids[2], calls, vids)).toBeNull();
  });
});

describe("a trade's call and its marked result", () => {
  const t: CoachTrade = { id: "1", source: "a", instrument: "ES", status: "open", side: "short", date: "2026-03-10", entry: 5000, stop: 5020 };
  it("finds the coach's latest word on that instrument up to the trade's day", () => {
    const calls = [
      { id: "old", date: "2026-03-08", source: "a", items: [{ instrument: "ES", bias: "bullish" }] },
      { id: "day", date: "2026-03-10", source: "a", items: [{ instrument: "NQ" }, { instrument: "ES", bias: "bearish" }] },
      { id: "later", date: "2026-03-12", source: "a", items: [{ instrument: "ES", bias: "bullish" }] },
    ];
    expect(tradeCall(t, calls)).toMatchObject({ call: { id: "day" }, item: { bias: "bearish" } });
    expect(tradeCall({ ...t, instrument: "BTC" }, calls)).toBeNull();
  });
  it("takes R as typed, works it out from an exit, and calls a breakeven nought", () => {
    expect(tradeResultPatch(t, { status: "win", r: "2.1", exit: "" }, "now")).toEqual({ status: "win", closedBy: "reader", manual: true, closedAt: "now", r: 2.1 });
    expect(tradeResultPatch(t, { status: "win", r: "", exit: "4970" }, "now")).toMatchObject({ r: 1.5, exit: 4970 });
    expect(tradeResultPatch(t, { status: "be", r: "", exit: "" }, "now").r).toBe(0);
    expect(tradeResultPatch({ ...t, stop: null }, { status: "closed", r: "", exit: "4970" }, "now").r).toBeUndefined();
    expect(tradeResultPatch({ ...t, status: "loss", closedAt: "before" }, { status: "win", r: "1", exit: "" }, "now").closedAt).toBe("before");
  });
});

describe("how far a video has been read", () => {
  it("says transcribed, frames only, waiting for the PC, failed or not read", () => {
    expect(videoRead({})).toBe("none");
    expect(videoRead({ deep: { at: "2026-03-10T10:00:00Z", transcript: true, frames: 7 } })).toBe("transcribed");
    expect(videoRead({ deep: { at: "2026-03-10T10:00:00Z", transcript: false, frames: 8 } })).toBe("frames");
    const asked = pcRunPatch("2026-03-10T12:00:00Z");
    expect(videoRead(asked)).toBe("asked");
    // Asked again after an earlier read: waiting; read after the ask: done.
    expect(videoRead({ ...asked, deep: { at: "2026-03-10T10:00:00Z", transcript: true } })).toBe("asked");
    expect(videoRead({ ...asked, deep: { at: "2026-03-10T13:00:00Z", transcript: true } })).toBe("transcribed");
    expect(videoRead({ pcRun: { state: "failed", reason: "private video" } })).toBe("failed");
  });
});
