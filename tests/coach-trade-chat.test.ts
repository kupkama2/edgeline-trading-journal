import { beforeEach, describe, expect, it } from "vitest";

// Made-up coach, coin and prices.
describe.skipIf(!process.env.DATABASE_URL)("a coach's call for the chat", () => {
  let m: typeof import("../server/coach-trade-chat");
  let store: (typeof import("../server/storage"))["callSheetStore"];
  const call = { id: "c1", source: "coach-a", instrument: "ABC", status: "planned", side: "long", entry: 100, stop: 95, target: 115, inferred: ["stop"], trigger: "must reclaim the H4 trend", tf: "H4", triggerPrice: 104, triggerDir: "above", note: "His words.", postedAt: "2026-03-02T10:00:00Z" };
  beforeEach(async () => {
    const storage = await import("../server/storage");
    await storage.initSchema();
    store = storage.callSheetStore;
    await store.clear();
    m = await import("../server/coach-trade-chat");
    await store.set("trades", call.id, JSON.stringify(call), new Date().toISOString());
  });
  it("says how the call was read: what he gave, what was worked out, how its condition is checked", async () => {
    const got = (await m.callOf("c1")) as any;
    expect(got.call).toMatchObject({ entry: 100, note: "His words." });
    expect(got.reading).toMatchObject({ confidence: 76, workedOut: ["stop"], waitsFor: "must reclaim the H4 trend", checkedAs: "4h close above 104" });
    expect(got.propr).toBeNull();
    expect(await m.callOf("nope")).toBeNull();
    expect(await m.callsOn("abc")).toMatchObject([{ id: "c1", side: "long" }]);
  });
  it("saves the owner's corrections as his own, leaves the coach's beside them, and takes them back", async () => {
    const got = (await m.editCall({ id: "c1", stop: 96, comment: "Stop under the wick.", checked: true })) as any;
    expect(got).toMatchObject({ saved: true, yours: { stop: 96, comment: "Stop under the wick." }, asThePageShowsIt: { stop: 96, entry: 100 } });
    // A part he set himself is no longer a guess.
    expect(got.reading.confidence).toBe(100);
    const kept = JSON.parse((await store.get("trades", "c1"))!.body);
    expect(kept).toMatchObject({ stop: 95, own: { stop: 96, stopInitial: 95 } });
    const back = (await m.editCall({ id: "c1", stop: null, checked: false })) as any;
    expect(back.yours).toMatchObject({ stop: null, comment: "Stop under the wick.", checked: null });
    expect(back.reading.confidence).toBe(76);
    expect(await m.editCall({ id: "nope", stop: 1 })).toMatchObject({ error: expect.any(String) });
  });
});
