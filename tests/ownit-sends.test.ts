import { describe, expect, it } from "vitest";
import { mergeSends, ownitOnly, sendsFromLog, twinOf } from "../shared/ownit-sends";

const log = [
  { at: "2026-01-02T10:00:00.000Z", coin: "AAA", long: true, entry: 100, results: [{ venue: "HL", ok: true, text: "resting 2 at 100" }, { venue: "Ownit", ok: true, text: "placed 14.5" }] },
  { at: "2026-01-02T11:00:00.000Z", coin: "AAA", long: true, entry: 90, results: [{ venue: "Ownit", ok: true, text: "form filled, 7: press its button" }] },
  { at: "2026-01-02T12:00:00.000Z", coin: "BBB", long: false, entry: 5, results: [{ venue: "HL", ok: true, text: "resting" }, { venue: "Ownit", ok: false, text: "no tab" }] },
];

describe("what was sent to Ownit", () => {
  const sends = sendsFromLog(log);
  it("reads the log: only what Ownit took, with its size", () => {
    expect(sends.map((s) => [s.coin, s.size, s.hl])).toEqual([["AAA", 14.5, true], ["AAA", 7, false]]);
  });
  it("finds a Hyperliquid trade's twin by entry, or by time once the entry has moved", () => {
    const t = { id: 1, direction: "long", entryPrice: 100, entryTime: "2026-01-01T00:00:00.000Z" };
    expect(twinOf(t, "AAA", sends)?.size).toBe(14.5);
    expect(twinOf({ ...t, entryPrice: 104, entryTime: "2026-01-02T10:01:00.000Z" }, "AAA", sends)?.size).toBe(14.5);
    expect(twinOf({ ...t, entryPrice: 104 }, "AAA", sends)).toBeNull();
    expect(twinOf({ ...t, direction: "short" }, "AAA", sends)).toBeNull();
    expect(twinOf(t, "BBB", sends)).toBeNull();
  });
  it("a bound twin stays with its trade and is not given to another", () => {
    const bound = sends.map((s) => (s.hl ? { ...s, tradeId: 1 } : s));
    expect(twinOf({ id: 1, direction: "long", entryPrice: 300, entryTime: "2026-03-01T00:00:00.000Z" }, "AAA", bound)?.size).toBe(14.5);
    expect(twinOf({ id: 2, direction: "long", entryPrice: 100, entryTime: "2026-01-02T10:00:00.000Z" }, "AAA", bound)).toBeNull();
  });
  it("lists the tickets that went to Ownit alone", () => {
    expect(ownitOnly("AAA", sends).map((s) => s.entry)).toEqual([90]);
    expect(ownitOnly("BBB", sends)).toEqual([]);
  });
  it("keeps a stored send over the log's copy", () => {
    const stored = [{ ...sends[0], stop: 95 }];
    expect(mergeSends(stored, sends).map((s) => s.stop ?? null)).toEqual([95, null]);
  });
});
