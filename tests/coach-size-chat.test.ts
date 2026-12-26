import { beforeEach, describe, expect, it } from "vitest";

// Made-up coaches and results.
describe.skipIf(!process.env.DATABASE_URL)("coaches' sizes for the chat", () => {
  let m: typeof import("../server/coach-size-chat");
  let store: (typeof import("../server/storage"))["callSheetStore"];
  const put = (id: string, body: unknown) => store.set("meta", id, JSON.stringify(body), new Date().toISOString());
  const pos = (id: string, r: number) => ({ id, source: "coach-a", instrument: "ABC", side: "long", tier: 1, risk: 100, entry: 100, want: 100, stop0: 95, stop: 95, target: 115, qty: 20, state: "done", how: r > 0 ? "target" : "stop", seenAt: 1, filledAt: 2, closedAt: 3, checkedTo: 3, left: 0, realised: r * 100, r, took: [] });
  beforeEach(async () => {
    const storage = await import("../server/storage");
    await storage.initSchema();
    store = storage.callSheetStore;
    await store.clear();
    m = await import("../server/coach-size-chat");
    await put("sources", { sources: { "coach-a": { name: "Anna" }, "coach-b": { name: "Bert" } } });
    await put("pilot", { v: 2, start: 10_000, from: 0, positions: [pos("1", 2), pos("2", -1)] });
  });
  it("reads each coach's record and both sizes", async () => {
    await put("proprLive", { size: 25_000, coach: { "coach-a": 200 }, trades: [], decisions: [] });
    expect(((await m.coachSizes({})) as any).coaches).toMatchObject([
      { id: "coach-a", name: "Anna", paperRiskDollars: 100, proprRiskDollars: 200, paperRecord: { finished: 2, won: 1, r: 1, dollars: 100 } },
      { id: "coach-b", name: "Bert", paperRiskDollars: 100, proprRiskDollars: 100, paperRecord: { finished: 0 } },
    ]);
  });
  it("sets one coach's paper size and leaves the others and Propr alone", async () => {
    await put("proprLive", { size: 25_000, trades: [], decisions: [] });
    await put("pilotRisk", { "coach-b": 50 });
    const live = (await store.get("meta", "proprLive"))!.body;
    expect(await m.coachSizes({ coach: "anna", paper: 500 })).toMatchObject({ saved: true, coaches: [{ id: "coach-a", paperRiskDollars: 500, proprRiskDollars: 100 }] });
    expect(JSON.parse((await store.get("meta", "pilotRisk"))!.body)).toEqual({ "coach-a": 500, "coach-b": 50 });
    expect((await store.get("meta", "proprLive"))!.body).toBe(live);
  });
  it("saves nothing for a coach it cannot tell, or a size out of range", async () => {
    for (const x of [{ paper: 500 }, { coach: "coach", paper: 500 }, { coach: "carl", paper: 500 }, { coach: "anna", paper: 5000 }]) expect(await m.coachSizes(x)).toMatchObject({ error: expect.any(String) });
    expect(await store.get("meta", "pilotRisk")).toBeFalsy();
  });
});
