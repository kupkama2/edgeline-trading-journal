import { describe, expect, it } from "vitest";
import { initialStop, livePnl, ownLevelsPatch, withOwn } from "../shared/call-sheet-trades";
import { defaultCoach } from "../shared/call-sheet-desk";
import type { CoachTrade } from "../shared/call-sheet-view";
import type { CandleDoc } from "../shared/call-sheet";

// Made-up coaches and prices: nothing here is anyone real.
const base: CoachTrade = { id: "2026-03-10-zz-1", source: "zz-alba", instrument: "BTC", status: "open", side: "long", entry: 100, openedAt: "2026-03-10T10:00:00Z" };
const candles = { BTC: { t: [1, 2], c: [104, 106], tf: 900 } as unknown as CandleDoc };
const apply = (t: CoachTrade, patch: { own: unknown }) => withOwn({ ...t, ...patch });

describe("the reader's own stop and target on a coach's trade", () => {
  it("sets a first stop where the coach gave none, and measures R from it", () => {
    const t1 = apply(base, ownLevelsPatch(withOwn(base), "stop", 95, "2026-03-10T11:00:00Z"));
    expect(t1.stop).toBe(95);
    expect(t1.stopInitial).toBe(95);
    expect(livePnl(t1, candles)?.R).toBeCloseTo(6 / 5);
  });

  it("keeps the first stop when the stop is moved, records each move, and R still uses the first stop", () => {
    const t1 = apply(base, ownLevelsPatch(withOwn(base), "stop", 95, "2026-03-10T11:00:00Z"));
    const t2 = apply(t1, ownLevelsPatch(t1, "stop", 101, "2026-03-10T12:00:00Z"));
    expect(t2.stop).toBe(101);
    expect(initialStop(t2)).toBe(95);
    expect((t2.own as any).stops.map((s: any) => [s.price, s.by])).toEqual([[95, "you"], [101, "you"]]);
    expect(livePnl(t2, candles)?.R).toBeCloseTo(6 / 5);
  });

  it("starts the history from the coach's stop when they gave one, and taking the reader's stop away goes back to it", () => {
    const coach = { ...base, stop: 90 };
    const t1 = apply(coach, ownLevelsPatch(withOwn(coach), "stop", 98, "2026-03-10T11:00:00Z"));
    expect(t1.stop).toBe(98);
    expect(t1.coachStop).toBe(90);
    expect(initialStop(t1)).toBe(90);
    expect((t1.own as any).stops.map((s: any) => s.by)).toEqual(["coach", "you"]);
    const back = apply(coach, ownLevelsPatch(t1, "stop", null, "2026-03-10T12:00:00Z"));
    expect(back.stop).toBe(90);
  });

  it("sets and clears a target without touching the stop", () => {
    const t1 = apply(base, ownLevelsPatch(withOwn(base), "target", 120, "2026-03-10T11:00:00Z"));
    expect(t1.target).toBe(120);
    expect(t1.stop ?? null).toBeNull();
    expect(apply(base, ownLevelsPatch(t1, "target", null, "x")).target).toBeUndefined();
  });
});

describe("which coach a symbol's chart opens on", () => {
  const row = (src: string, at: string) => ({ src, call: { date: at.slice(0, 10), at }, it: {}, levels: [], stale: false, lvStale: false, lvDate: "", fresh: true }) as any;
  const rows = [row("zz-alba", "2026-03-10T08:00:00Z"), row("zz-borek", "2026-03-10T12:00:00Z")];
  it("is the one picked last time when they still have levels, else the latest to post", () => {
    expect(defaultCoach(rows, ["zz-alba", "zz-borek"], "zz-alba")).toBe("zz-alba");
    expect(defaultCoach(rows, ["zz-alba", "zz-borek"], "zz-gone")).toBe("zz-borek");
    expect(defaultCoach(rows, ["zz-alba", "zz-borek"])).toBe("zz-borek");
    expect(defaultCoach(rows, [])).toBeNull();
  });
});

describe.skipIf(!process.env.DATABASE_URL)("a task rewriting a trade", () => {
  it("keeps the stop and target the reader set on it", async () => {
    const { initSchema, callSheetStore } = await import("../server/storage");
    await initSchema();
    const { applyCallWrites } = await import("../server/call-sheet-api");
    const id = "2026-03-10-zz-own-1";
    await applyCallWrites([{ op: "set", collection: "trades", id, data: { source: "zz-alba", instrument: "BTC", status: "open", entry: 100 } }]);
    await applyCallWrites([{ op: "update", collection: "trades", id, data: { own: { stop: 95, stopInitial: 95, stops: [{ price: 95, at: "x", by: "you" }] } } }]);
    // The copy from the old page writes the whole trade again, without `own`.
    await applyCallWrites([{ op: "set", collection: "trades", id, data: { source: "zz-alba", instrument: "BTC", status: "open", entry: 100, note: "update" } }]);
    const body = JSON.parse((await callSheetStore.get("trades", id))!.body);
    expect(body.note).toBe("update");
    expect(body.own.stop).toBe(95);
    await callSheetStore.remove("trades", id);
  });
});

describe("a limit the reader marks as filled", () => {
  it("runs as an open trade from the fill time, and taking it back makes it a limit again", async () => {
    const { fillPatch } = await import("../shared/call-sheet-trades");
    const limit = { ...base, status: "planned" };
    const filled = withOwn({ ...limit, ...fillPatch(withOwn(limit), "2026-03-10T13:00:00Z") });
    expect(filled.status).toBe("open");
    expect(filled.openedAt).toBe("2026-03-10T13:00:00Z");
    expect(filled.filledBy).toBe("you");
    const back = withOwn({ ...limit, ...fillPatch(filled, null) });
    expect(back.status).toBe("planned");
    // A trade the coach already reports as open or closed is left as the coach has it.
    expect(withOwn({ ...base, status: "win", own: { filledAt: "x" } }).status).toBe("win");
  });
});
