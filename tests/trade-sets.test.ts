import { describe, expect, it } from "vitest";
import { restingRisk } from "../shared/exposure";
import { waitingSets } from "../shared/trade-sets";
import { splitIfDone } from "../server/tracker";
import { sheetFeed } from "../client/src/lib/terminal";

const t = (x: Record<string, unknown>) => ({ id: 1, symbol: "AAA", direction: "short", size: 1, pointValue: 1, entryPrice: 40, initialStop: 43.5, status: "pending", entryTime: "2026-12-08T10:00:00Z", fills: [], setId: null, ...x }) as any;

describe("limits placed together as one trade", () => {
  const ladder = [t({ id: 1, setId: "set:a", entryPrice: 40, size: 1 }), t({ id: 2, setId: "set:a", entryPrice: 41, size: 2 }), t({ id: 3, setId: "set:a", entryPrice: 42, size: 3 })];

  it("is one waiting trade: its size-weighted entry and its risk added up", () => {
    const sets = waitingSets([...ladder, t({ id: 9, entryPrice: 50, initialStop: 52 })]);
    expect(sets).toHaveLength(2);
    expect(sets[0].trades.map((x) => x.id)).toEqual([1, 2, 3]);
    expect(sets[0].entry).toBeCloseTo((40 + 82 + 126) / 6, 9);
    expect(sets[0].risk).toBeCloseTo(3.5 + 2 * 2.5 + 3 * 1.5, 9);
    expect(sets[1].key).toBe("t9");
  });

  it("counts once in the risk waiting for a fill, its dollars all counted", () => {
    expect(restingRisk(ladder)).toEqual({ trades: 1, dollars: 3.5 + 5 + 4.5, r: 1, unpriced: 0 });
  });

  it("a limit filling after the set's trade closed starts a set of its own, with the limits still waiting", async () => {
    const rows = [t({ id: 1, setId: "set:a", status: "closed" }), t({ id: 2, setId: "set:a" }), t({ id: 3, setId: "set:a" }), t({ id: 4, setId: "set:b" })];
    const s = { listTrades: async () => rows, updateTrade: async (id: number, v: any) => Object.assign(rows.find((r) => r.id === id), v) } as any;
    const next = await splitIfDone(s, rows[1]);
    expect(next).toMatch(/^set:a~/);
    expect(rows.map((r) => r.setId)).toEqual(["set:a", next, next, "set:b"]);
    // While the set's trade is still on, a fill is an add to it: nothing changes.
    const open = [t({ id: 1, setId: "set:c", status: "open" }), t({ id: 2, setId: "set:c" })];
    expect(await splitIfDone({ listTrades: async () => open, updateTrade: async () => null } as any, open[1])).toBeNull();
  });
});

describe("a Call Sheet market on a builder book", () => {
  it("is found by its name after the book's", () => {
    expect(sheetFeed("ANT", ["BTC", "flx:ANT", "xyz:ANT"], false)).toEqual({ feed: "hyperliquid", symbol: "xyz:ANT" });
    expect(sheetFeed("BTC", ["BTC", "xyz:BTC"], false)).toEqual({ feed: "hyperliquid", symbol: "BTC" });
  });
});

import { editable } from "../client/src/components/today-edit";
describe("editing several trades at once on Today", () => {
  const w = (x: Record<string, unknown>) => t({ account: "main", ...x });
  it("merges only the same market and side, and pauses, resumes or pulls only waiting limits", () => {
    expect(editable([w({ id: 1 }), w({ id: 2 }), w({ id: 3 })])).toEqual({ merge: 3, pause: 3, resume: 0, pull: 3 });
    expect(editable([w({ id: 1 }), w({ id: 2, direction: "long" })]).merge).toBe(0);
    expect(editable([w({ id: 1 }), w({ id: 2, symbol: "BBB" })]).merge).toBe(0);
    // Already one set: nothing to merge.
    expect(editable([w({ id: 1, setId: "set:a" }), w({ id: 2, setId: "set:a" })]).merge).toBe(0);
    expect(editable([w({ id: 1, pausedAt: "2026-12-14T10:00:00Z" }), w({ id: 2, status: "open" })])).toEqual({ merge: 2, pause: 0, resume: 1, pull: 1 });
  });
});
