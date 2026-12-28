import { beforeAll, describe, expect, it, vi } from "vitest";
import type { CandleDoc } from "../shared/call-sheet";
import type { PilotDoc } from "../shared/pilot";

/* The pilot's pass against a real database: the size the owner gave a coach reaches that coach's trades and no one else's. */
vi.mock("../server/hyperliquid", async (real) => ({ ...(await real<typeof import("../server/hyperliquid")>()), fetchHlFunding: async () => [] }));
vi.mock("../server/call-sheet-prices", async (real) => ({ ...(await real<typeof import("../server/call-sheet-prices")>()), hyperliquidCoin: async () => null, refreshSymbol: async () => ({ doc: null, error: "off" }) }));

describe.skipIf(!process.env.DATABASE_URL)("pilot: each coach's own size, through a pass", () => {
  let store: (typeof import("../server/storage"))["callSheetStore"];
  let api: typeof import("../server/call-sheet-api");
  let runPilot: (typeof import("../server/pilot"))["runPilot"];
  const T = Math.floor(Date.parse("2026-03-02T10:00:00Z") / 1000);
  const at = (min: number) => (T + min * 60) * 1000;
  const iso = (min: number) => new Date(at(min)).toISOString();
  const trade = (id: string, source: string, x: object = {}) => store.set("trades", id, JSON.stringify({ id, source, instrument: "ABC", status: "planned", side: "long", entry: 100, stop: 95, target: 115, postedAt: iso(0), ...x }), iso(0));
  /** Five-minute bars from minute 5 on, all of them over at `min`. */
  const bars = (min: number, lows: number[]) => {
    const n = lows.length;
    const doc = { symbol: "ABC", tf: 300, src: "binance", fetchedAt: at(min) / 1000, t: lows.map((_, i) => T + (i + 1) * 300), o: Array(n).fill(103), h: Array(n).fill(104), l: lows, c: Array(n).fill(103) };
    return store.set("candles", "ABC@5m", JSON.stringify(doc as unknown as CandleDoc), iso(min));
  };
  const size = (data: object) => api.applyCallWrites([{ op: "update", collection: "meta", id: "pilotRisk", data }] as never);
  const pos = async (id: string) => (JSON.parse((await store.get("meta", "pilot", true))!.body) as PilotDoc).positions.find((p) => p.id === id)!;

  beforeAll(async () => {
    const storage = await import("../server/storage");
    await storage.initSchema();
    store = storage.callSheetStore;
    await store.clear();
    api = await import("../server/call-sheet-api");
    ({ runPilot } = await import("../server/pilot"));
  });

  it("sizes the coach's waiting order anew, keeps the one that is on, and leaves the others alone", async () => {
    await trade("a1", "coach-a");
    await trade("b1", "coach-b");
    await bars(1, []);
    await runPilot(at(1));
    expect([(await pos("a1")).risk, (await pos("b1")).risk]).toEqual([100, 100]);

    await size({ "coach-a": 500 });
    await runPilot(at(2));
    expect([(await pos("a1")).risk, (await pos("b1")).risk]).toEqual([500, 100]);

    await bars(11, [99]);
    await runPilot(at(11));
    expect(await pos("a1")).toMatchObject({ state: "open", risk: 500, qty: 100 });
    expect(await pos("b1")).toMatchObject({ state: "open", risk: 100, qty: 20 });

    await size({ "coach-a": 50, "coach-b": 1000 });
    await trade("a2", "coach-a", { postedAt: iso(12), inferred: ["stop"] });
    await runPilot(at(12));
    expect(await pos("a1")).toMatchObject({ risk: 500, qty: 100 });
    expect(await pos("b1")).toMatchObject({ risk: 100, qty: 20 });
    expect(await pos("a2")).toMatchObject({ state: "waiting", risk: 25 });
  });

  it("takes a plan it had let go again once the coach says he is in", async () => {
    const plan = { postedAt: iso(20), expiresAt: iso(28) };
    await trade("c1", "coach-c", plan);
    await bars(26, [103, 103, 103, 103, 103]);
    await runPilot(at(26));
    await bars(36, [103, 103, 103, 103, 103, 103, 103]);
    await runPilot(at(36));
    expect(await pos("c1")).toMatchObject({ state: "done", how: "expired" });
    await trade("c1", "coach-c", { ...plan, status: "open", openedAt: iso(37) });
    await runPilot(at(38));
    await bars(46, [103, 103, 103, 103, 103, 103, 103, 103, 103]);
    await runPilot(at(46));
    expect(await pos("c1")).toMatchObject({ state: "open", entry: 103 });
  });
});
