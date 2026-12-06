import { describe, expect, it } from "vitest";
import { closeDefault, closePatch, winNeeds } from "@shared/call-sheet-trades";
import type { CoachTrade } from "@shared/call-sheet-view";

const t = (more: Partial<CoachTrade> = {}): CoachTrade => ({ id: "x", source: "alba", instrument: "ABC", status: "open", side: "long", entry: 100, stop: 90, target: 130, ...more });
const NOW = "2026-01-02T10:00:00.000Z";

describe("the result a closed trade is logged with", () => {
  it("logs a loss at the first stop as −1R and a win at the target", () => {
    expect(closeDefault(t(), "loss")).toEqual({ r: -1, exit: 90 });
    expect(closeDefault(t(), "win")).toEqual({ r: 3, exit: 130 });
    expect(closeDefault(t({ side: "short", stop: 110, target: 80 }), "win")).toEqual({ r: 2, exit: 80 });
  });
  it("measures from the first stop when the stop was moved", () => {
    const moved = t({ stop: 105, stopInitial: 90 });
    expect(closeDefault(moved, "loss")).toEqual({ r: -1, exit: 90 });
  });
  it("counts profit already taken", () => {
    const part = t({ own: { partials: [{ at: NOW, price: 120, pct: 50 }] } });
    expect(closeDefault(part, "win").r).toBe(2.5);
    expect(closeDefault(part, "loss").r).toBe(0.5);
    expect(closeDefault(part, "be").r).toBe(1);
  });
  it("still logs −1R for a loss with no stop", () => {
    expect(closeDefault(t({ stop: null }), "loss").r).toBe(-1);
  });
  it("asks for the target of a win that has none, and saves it with the R", () => {
    const bare = t({ target: null });
    expect(winNeeds(bare)).toBe("target");
    expect(closePatch(bare, "win", null, NOW)).toBeNull();
    expect(closePatch(bare, "win", 125, NOW)).toMatchObject({ status: "win", r: 2.5, exit: 125, own: { target: 125 } });
  });
  it("asks for the R itself when there is no stop to measure by", () => {
    const bare = t({ stop: null });
    expect(winNeeds(bare)).toBe("r");
    expect(closePatch(bare, "win", 1.8, NOW)).toMatchObject({ status: "win", r: 1.8 });
  });
  it("closes with the default without asking when it can", () => {
    expect(closePatch(t(), "win", null, NOW)).toMatchObject({ status: "win", r: 3, exit: 130, closedAt: NOW });
    expect(closePatch(t(), "loss", null, NOW)).toMatchObject({ status: "loss", r: -1 });
    expect(closePatch(t(), "closed", null, NOW)).toEqual({ status: "closed", closedAt: NOW, closedBy: "reader", manual: true });
  });
});
