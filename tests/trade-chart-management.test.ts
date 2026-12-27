import { describe, expect, it } from "vitest";
import type { Desk, DeskPosition } from "@shared/propr-desk";
import type { LiveTrade } from "@shared/propr-live";
import { deskRisk, managedPosition, matchesReview, ownRisk, replaces, previewChange, trailOnce } from "@/lib/propr-position";
import { callProgress, coachSetup } from "@/lib/call-progress";
import { framedScale, openingFrame } from "@/lib/position-frame";
import { priceRange } from "@/lib/price-range";

const pos: DeskPosition = { id: "p", trade: "t", coin: "EXAMPLE", side: "long", entry: 101, stop: 95, target: 120, qty: 2, pnl: 8, mark: 105, waiting: 0 };
const trade = {
  id: "t",
  state: "open",
  positionId: "p",
  gap: 10,
  sends: [],
  ticket: { coin: "EXAMPLE", side: "long", risk: 20, entry: 100 },
} as unknown as LiveTrade;
const desk: Desk = {
  positions: [pos],
  orders: [
    { id: "s", position: "p", coin: pos.coin, side: pos.side, price: 95, qty: 2, kind: "stop", trade: "t", at: null },
    { id: "x", position: "p", coin: pos.coin, side: pos.side, price: 120, qty: 2, kind: "target", trade: "t", at: null },
  ],
};
const live = managedPosition(pos, desk, [trade], 1000, 1000, 1001)!;

describe("exchange risk and edits", () => {
  it("uses the fill and remaining size rather than the ticket", () => {
    expect(deskRisk(pos, desk)).toBe(12);
    expect(previewChange(live, "cut", 50)).toEqual({ risk: 6, result: -6, r: -0.3 });
    expect(previewChange(live, "stop", 101)?.risk).toBe(0);
    expect(previewChange(live, "stop", 102)).toEqual({ risk: -2, result: 2, r: 0.1 });
    expect(previewChange(live, "target", 121)).toEqual({ risk: 12, result: 40, r: 2 });
    expect(previewChange({ ...live, side: "short", mark: 97, stop: 105 }, "stop", 99)?.risk).toBe(-4);
  });
  it("reports split stops only for covered size and never offers to drag them", () => {
    const split = {
      ...desk,
      orders: [
        { ...desk.orders[0], qty: 1 },
        { ...desk.orders[0], qty: 1, price: 93 },
      ],
    };
    expect(deskRisk(pos, split)).toBe(14);
    expect(managedPosition(pos, split, [trade], 1000, 1000, 1001)).toBeUndefined();
    expect(deskRisk(pos, { ...split, orders: split.orders.slice(1) })).toBeNull();
    expect(deskRisk(pos, { positions: [pos], orders: [] })).toBeNull();
  });
  it("gives each trade of a shared position its own risk from the record",()=>{
    const t = { ...trade, fill: 101, stop: 95 } as LiveTrade;
    const part = (qty?: number) => ({ id: "p", coin: "EXAMPLE", side: "long", mark: 105, pnl: 0, qty });
    expect(ownRisk(t, part(1))).toBe(6);
    expect(ownRisk({ ...t, stop: 102 }, part(1))).toBe(-1);
    expect(ownRisk({ ...t, stop: 105, ticket: { ...t.ticket, side: "short" } }, part(2))).toBe(8);
    expect(ownRisk(t, undefined)).toBeNull();
    // A zone filled in parts: 1 at 101, 1 at 99, 1 at 97. The first fill alone would say 18.
    const did = Object.fromEntries([101, 99, 97].map((px, i) => ["e" + i, { q: 1, px, oid: "o" + i }]));
    expect(ownRisk({ ...t, did }, part(3))).toBe(12);
  });
  it("says what the owner's own stop puts out of force",()=>{
    const soft = { tf: "4h", price: 96, hard: 95 } as unknown as LiveTrade["soft"];
    expect(replaces(trade, "stop")).toBe("Replaces coach stop");
    expect(replaces({ ...trade, soft }, "stop")).toBe("Replaces 4h close exit");
    const rungs = [{ id: "r", stop: "s" }];
    expect(replaces({ ...trade, soft, rungs, rest: 40 }, "stop")).toBe("Replaces 4h close exit · Waiting zone parts cancelled");
    expect(replaces({ ...trade, rungs, rest: 40 }, "cut")).toBe("Waiting zone parts cancelled");
    // One order filled in part: the rest of it is not cancelled, so nothing is claimed.
    expect(replaces({ ...trade, rest: 40 }, "cut")).toBe("");
    expect(replaces({ ...trade, mine: { stop: 97 } }, "stop")).toBe("");
    expect(replaces({ ...trade, id: "me:1" }, "stop")).toBe("");
    expect(replaces({ ...trade, soft }, "target")).toBe("");
    expect(live.replaces.stop).toBe("Replaces coach stop");
  });
  it("withholds chart edits for mismatched, pooled, stale or closing positions", () => {
    expect(live.entry).toBe(101);
    for (const patch of [{ shared: true as const }, { positionId: "another" }, { quit: true as const }, { ticket: { ...trade.ticket, coin: "other" } }]) {
      expect(managedPosition(pos, desk, [{ ...trade, ...patch }], 1000, 1000, 1001)).toBeUndefined();
    }
    expect(managedPosition(pos, desk, [trade, trade], 1000, 1000, 1001)).toBeUndefined();
    expect(managedPosition(pos, desk, [trade], 1000, 95000, 95001)).toBeUndefined();
    expect(managedPosition(pos, desk, [trade], 95000, 1000, 95001)).toBeUndefined();
  });
  it("requires the review response for this exact position action", () => {
    const check = { line: "test", button: "test", live: { id: "t", do: "edit" as const, stop: 101 } };
    expect(matchesReview(check, "t", "stop", 101)).toBe(true);
    expect(matchesReview(check, "t", "stop", 100)).toBe(false);
    expect(matchesReview(check, "another", "stop", 101)).toBe(false);
    expect(matchesReview(check, "t", "cut", 50)).toBe(false);
    expect(matchesReview({ ...check, live: { ...check.live, target: 114 } }, "t", "stop", 101)).toBe(false);
    expect(matchesReview({ ...check, live: { id: "t", do: "cut", pct: 50 } }, "t", "cut", 50)).toBe(true);
  });
  it("rejects crossed levels and partial close sizes outside the desk limits", () => {
    expect(previewChange(live, "stop", 106)).toBeNull();
    expect(previewChange(live, "target", 104)).toBeNull();
    for (const n of [0, 4, 96, NaN]) expect(previewChange(live, "cut", n)).toBeNull();
  });
  it("trails once from completed bars, converting the chart gap and never loosening", () => {
    const bars = [
      { l: 111, h: 114 },
      { l: 110, h: 112 },
      { l: 112, h: 113 },
      { l: 88, h: 150 },
    ];
    expect(trailOnce(live, bars)).toBe(100);
    expect(trailOnce({ ...live, stop: 102 }, bars)).toBeNull();
    expect(trailOnce({ ...live, side: "short", mark: 101, stop: 108 }, bars)).toBe(104);
  });
});

describe("trade charts", () => {
  it("mirrors bracket ticks when the quote goes beyond a short target", () => {
    const x = priceRange({ entry: 100, stop: 100, target: 95, mark: 90 }, true)!;
    expect([x.entry, x.stop, x.target, x.mark]).toEqual([0, 0, 0.5, 1]);
  });
  it("keeps recent candles visible with a distant stop and includes all legs on demand", () => {
    const plan = { entry: 100, stop: 70, target: 150 };
    const lines = [
      { price: 160, label: "TP 2" },
      { price: 96, label: "Entry 2" },
    ];
    expect(openingFrame([{ h: 101, l: 99 }], plan)).toBe("price");
    expect(openingFrame([{ h: 101, l: 99 }], { ...plan, stop: 99 })).toBe("risk");
    expect(framedScale(99, 101, plan, "price", lines)).toEqual({ minValue: 99, maxValue: 101 });
    expect(framedScale(99, 101, plan, "risk", lines).minValue).toBeLessThan(70);
    expect(framedScale(99, 101, plan, "risk", lines).maxValue).toBe(101);
    expect(framedScale(99, 101, plan, "full", lines).maxValue).toBe(160);
  });
});

const at = "2026-01-02T03:04:05Z";
const call = { id: "one", instrument: "XYZ", source: "sample", status: "open", entry: 100, stop: 100, target: 120, openedAt: at };
it("keeps overrides separate and never counts a candle touch or user partial as a coach fill", () => {
  const edited = { ...call, coachStop: 98, coachTarget: null, own: { partials: [{ at, pct: 25, price: 105 }] } };
  expect(coachSetup(edited)).toMatchObject({ stop: 98, target: null });
  const result = callProgress({ ...call, own: edited.own, events: [{ kind: "tp", at, pct: 50 }], inferred: ["entry"] }, { tgtHit: Date.parse(at) / 1000 + 60 });
  expect(result.state).toBe("50% remaining · Stop at BE · Target touched");
  expect(result.timeline.map((e) => e.source)).toEqual(["Inferred", "Coach", "You", "Candle"]);
  expect(callProgress(call, { tgtHit: 100 }).state).not.toContain("remaining");
});
it("never guesses sizes from an unquantified profit take or claims a closed position is running", () => {
  const events = [{ kind: "tp", at }];
  expect(callProgress({ ...call, events }).state).toContain("size unknown");
  expect(callProgress({ ...call, status: "closed", events }).state).toBe("");
});
