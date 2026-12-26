import { expect, it } from "vitest";
import { recentResults, streakOf, tradeReading } from "../shared/trade-reading";
import { withOwn } from "../shared/call-sheet-trades";

const base = { id: "x", source: "pierre", instrument: "TEST", status: "planned", side: "long", entry: 100, stop: 90, target: 120 };
it("says what is worked out or missing, and nothing of a complete call", () => {
  expect(tradeReading(base).label).toBe("");
  expect(tradeReading({ ...base, source: "other", note: "stop inferred", target: null }).label).toBe("Inferred stop · Missing target");
  expect(tradeReading({ ...base, entry: null, ladders: [101, 99], target: null, targets: [105, 115] }).label).toBe("");
});
it("does not call a range or a ladder the coach gave worked out", () => {
  expect(tradeReading({ ...base, entryZone: [98, 102], entryImplied: true }).label).toBe("");
  expect(tradeReading({ ...base, ladders: [101, 99], inferred: ["entry"] }).label).toBe("");
  expect(tradeReading({ ...base, inferred: ["entry"] }).label).toBe("Inferred entry");
});
it("shows the rule that is checked, and whether its timeframe is the usual one", () => {
  const t = { ...base, trigger: "reclaim trend", triggerPrice: 100, triggerDir: "above", inferred: ["trigger"] };
  expect(tradeReading(t)).toMatchObject({ label: "Inferred condition", conditional: true, fallback: true, check: expect.stringContaining("1h above its 200 EMA") });
  expect(tradeReading({ ...t, trigger: "4h reclaim trend" }).fallback).toBe(false);
  expect(tradeReading({ ...t, triggerDir: "below" })).toMatchObject({ check: "", conditional: false });
  expect(tradeReading({ ...base, side: "short", stop: 110, target: 80, trigger: "lose 95", triggerPrice: 95, triggerDir: "below", firstPrice: 105, firstDir: "above" }).check).toMatch(/^first above 105.*, then .*below 95/);
});
it("calls words without a price no condition: the call trades as a limit", () => {
  expect(tradeReading({ ...base, trigger: "after a sweep of the lows" })).toMatchObject({ conditional: false, check: "", trigger: "after a sweep of the lows" });
});
it("leaves the condition out once the call is filled or done", () => {
  const t = { ...base, trigger: "4h close above 100", triggerPrice: 100, triggerDir: "above", inferred: ["trigger", "tf"] };
  for (const status of ["open", "win"]) expect(tradeReading({ ...t, status })).toMatchObject({ label: "", conditional: false, check: "", trigger: "" });
});
it("does not pass the coach's condition off as the one waited for when the owner's does not read", () => {
  const t = { ...base, trigger: "4h close above 100", triggerPrice: 100, triggerDir: "above", firstPrice: 95, firstDir: "below", inferred: ["trigger"], condBad: true };
  expect(tradeReading(t)).toMatchObject({ label: "", unread: true, conditional: true, check: "", trigger: "" });
});
it("credits the owner's changes to the owner", () => {
  expect(tradeReading(withOwn({ ...base, inferred: ["stop", "target"], own: { stop: 95 } })).label).toBe("Inferred target · Your stop");
});
it("lists settled trades by when they ended, also one done with a known R", () => {
  const t = { ...base, status: "win", closedAt: "2026-03-01T10:00Z" };
  const done = { ...t, id: "c", status: "closed", closedAt: "2026-03-01T14:00Z" };
  expect(recentResults([t, base, { ...t, source: "y" }, { ...t, status: "cancelled" }, done, { ...done, id: "d", r: -1 }, { ...t, id: "b", status: "be", closedAt: "2026-03-01T13:00Z" }], "pierre").map((r) => r.id)).toEqual(["d", "b", "x"]);
});
it("counts a streak from three, broken by anything else", () => {
  const as = (...s: string[]) => s.map((status) => ({ ...base, status }));
  expect(streakOf(as("win", "win"))).toBeNull();
  expect(streakOf(as("loss", "loss", "loss", "win"))).toEqual({ n: 3, latest: "loss" });
  expect(streakOf(as("win", "win", "closed", "win"))).toBeNull();
  expect(streakOf([])).toBeNull();
});
