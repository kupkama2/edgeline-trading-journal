import { describe, expect, it } from "vitest";
import { coachTradeBoxes, drawnByBox } from "../shared/coach-trade-boxes";
import type { CoachTrade } from "../shared/call-sheet-view";

const now = Date.parse("2026-03-10T12:00:00Z");
const t = (x: Partial<CoachTrade>): CoachTrade => ({ id: "t", source: "alpha", instrument: "BTC", status: "planned", side: "long", entry: 100, stop: 95, target: 110, ...x }) as CoachTrade;

describe("coach trade boxes", () => {
  it("a limit not filled waits past the last candle", () => {
    const { waiting, past } = coachTradeBoxes([t({ postedAt: "2026-03-10T10:00:00Z" })], now);
    expect(past).toEqual([]);
    expect(waiting).toEqual([{ src: "alpha", side: "long", entry: 100, stop: 95, target: 110, from: Date.parse("2026-03-10T10:00:00Z") }]);
  });

  it("a filled trade runs from its fill to the last candle", () => {
    const { waiting, past } = coachTradeBoxes([t({ status: "open", openedAt: "2026-03-10T09:00:00Z" })], now);
    expect(waiting).toEqual([]);
    expect(past[0]).toMatchObject({ state: "in", from: Date.parse("2026-03-10T09:00:00Z") / 1000, to: null, entry: 100, stop: 95, target: 110, tags: [] });
  });

  it("a finished trade ends where it was stopped or hit its target, tagged", () => {
    const { past } = coachTradeBoxes(
      [
        t({ id: "a", status: "win", openedAt: "2026-03-09T09:00:00Z", closedAt: "2026-03-09T15:00:00Z" }),
        t({ id: "b", status: "loss", side: "short", entry: 100, stop: 104, target: 90, openedAt: "2026-03-09T09:00:00Z", closedAt: "2026-03-09T11:00:00Z" }),
      ],
      now,
    );
    expect(past.map((p) => p.tags[0]?.text)).toEqual(["TP", "SL"]);
    expect(past[0].tags[0].price).toBe(110);
    expect(past[1].tags[0].price).toBe(104);
    expect(past[0].to).toBe(Date.parse("2026-03-09T15:00:00Z") / 1000);
  });

  it("old, cancelled and priceless trades are left off", () => {
    const { waiting, past } = coachTradeBoxes(
      [
        t({ status: "win", openedAt: "2026-02-01T09:00:00Z", closedAt: "2026-02-01T15:00:00Z" }),
        t({ status: "cancelled" }),
        t({ entry: null }),
        t({ stop: null }),
      ],
      now,
    );
    expect(waiting).toEqual([]);
    expect(past).toEqual([]);
  });

  it("a trade's own lines give way to its box; other levels stay", () => {
    const box = [{ src: "alpha", entry: 100, stop: 95, target: 110 }];
    expect(drawnByBox({ price: 95, src: "alpha", about: { label: "long stop" } }, box)).toBe(true);
    expect(drawnByBox({ price: 100, src: "alpha", about: { label: "long limit" } }, box)).toBe(true);
    expect(drawnByBox({ price: 95, src: "beta", about: { label: "long stop" } }, box)).toBe(false);
    expect(drawnByBox({ price: 97, src: "alpha", about: { label: "long stop" } }, box)).toBe(false);
    expect(drawnByBox({ price: 95, src: "alpha", about: { label: "support" } }, box)).toBe(false);
  });
});
