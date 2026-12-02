import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import {
  MAX_PLAN_LEVELS,
  MAX_PLAN_SYMBOLS,
  cleanPlanLevels,
  currentPlan,
  defaultPlanSymbol,
  guessPlanKind,
  nearestPlanLevel,
  planCoin,
  planLevelTitle,
  roundPlanPrice,
  savePlanSchema,
  type PlanLevel,
} from "../shared/plan-levels";

/**
 * The day's plan as levels on a chart: what a level is called, how the
 * levels are kept, which line a pointer is on, and that each account's plan
 * is its own, a day and a symbol at a time.
 */
const lv = (id: string, price: number, kind: PlanLevel["kind"] = "watch", label?: string): PlanLevel => ({ id, price, kind, ...(label != null ? { label } : {}) });

describe("a level's words", () => {
  it("are the owner's own when given, else the kind's", () => {
    expect(planLevelTitle(lv("a", 1, "long-above"))).toBe("long above");
    expect(planLevelTitle(lv("a", 1, "invalid", "  weekly low  "))).toBe("weekly low");
    expect(planLevelTitle(lv("a", 1, "target", "   "))).toBe("target");
  });
});

describe("the levels as kept", () => {
  it("stand highest first, one to an id, with an empty label dropped", () => {
    const kept = cleanPlanLevels([lv("a", 100), lv("b", 300, "target", " "), lv("a", 200, "invalid", "new"), lv("c", 50)]);
    expect(kept.map((l) => l.id)).toEqual(["b", "a", "c"]);
    // The later of two with one id is the one kept.
    expect(kept[1]).toEqual({ id: "a", price: 200, kind: "invalid", label: "new" });
    expect(kept[0]).toEqual({ id: "b", price: 300, kind: "target" });
  });
  it("hold no more than the cap, keeping the newest, and no price that is not one", () => {
    const many = Array.from({ length: MAX_PLAN_LEVELS + 5 }, (_, i) => lv(`l${i}`, i + 1));
    const kept = cleanPlanLevels(many);
    expect(kept).toHaveLength(MAX_PLAN_LEVELS);
    expect(kept.some((l) => l.id === "l0")).toBe(false);
    expect(kept.some((l) => l.id === `l${MAX_PLAN_LEVELS + 4}`)).toBe(true);
    expect(cleanPlanLevels([lv("x", 0), lv("y", -3), lv("z", Number.NaN), lv("ok", 2)]).map((l) => l.id)).toEqual(["ok"]);
  });
});

describe("which line the pointer is on", () => {
  const levels = [lv("a", 100), lv("b", 110), lv("c", 150)];
  // One pixel a point, the price read straight off as its height.
  const y = (l: PlanLevel) => l.price;
  it("is the nearest within reach, and none when nothing is that close", () => {
    expect(nearestPlanLevel(levels, 104, y, 7)?.id).toBe("a");
    expect(nearestPlanLevel(levels, 106, y, 7)?.id).toBe("b");
    expect(nearestPlanLevel(levels, 130, y, 7)).toBeNull();
  });
  it("passes over a level the chart cannot place", () => {
    expect(nearestPlanLevel(levels, 100, (l) => (l.id === "a" ? null : l.price), 12)?.id).toBe("b");
  });
});

describe("a new level", () => {
  it("is guessed from the side of price it was clicked on", () => {
    expect(guessPlanKind(105, 100)).toBe("long-above");
    expect(guessPlanKind(95, 100)).toBe("invalid");
    expect(guessPlanKind(95, null)).toBe("watch");
  });
  it("is rounded to what a chart can show", () => {
    expect(roundPlanPrice(97234.5678)).toBe(97235);
    expect(roundPlanPrice(0.41237891)).toBe(0.41238);
  });
});

describe("the symbol the plan opens on", () => {
  it("is what is open, else what was traded most of late, else BTC", () => {
    expect(defaultPlanSymbol([])).toBe("BTC");
    expect(defaultPlanSymbol([{ symbol: "ethusdt", status: "closed", entryTime: "2026-11-01T10:00:00Z" }, { symbol: "SOL-PERP", status: "open", entryTime: "2026-10-01T10:00:00Z" }])).toBe("SOL");
    const closed = (symbol: string, d: number) => ({ symbol, status: "closed", entryTime: `2026-11-${String(d).padStart(2, "0")}T10:00:00Z` });
    expect(defaultPlanSymbol([closed("ETH", 1), closed("NQ", 2), closed("ETHUSDT", 3)])).toBe("ETH");
  });
  it("reads a pair as its coin", () => {
    expect(planCoin(" btcusdt ")).toBe("BTC");
    expect(planCoin("USDT")).toBe("USDT");
  });
  it("is the plan touched last when the day has several", () => {
    expect(currentPlan([])).toBeNull();
    expect(currentPlan([{ symbol: "BTC", levels: [], updatedAt: "2026-11-02T08:00:00Z" }, { symbol: "ETH", levels: [], updatedAt: "2026-11-02T09:00:00Z" }])?.symbol).toBe("ETH");
  });
});

describe("what may be saved", () => {
  it("takes a ticker and its levels, and upper-cases the ticker", () => {
    const ok = savePlanSchema.safeParse({ symbol: " btc ", levels: [{ id: "a1", price: 97000, kind: "long-above" }] });
    expect(ok.success && ok.data.symbol).toBe("BTC");
  });
  it("refuses a price that is not one, a kind it does not know, a long label and too many levels", () => {
    const one = (over: Record<string, unknown>) => savePlanSchema.safeParse({ symbol: "BTC", levels: [{ id: "a", price: 1, kind: "watch", ...over }] }).success;
    expect(one({ price: 0 })).toBe(false);
    expect(one({ price: -5 })).toBe(false);
    expect(one({ price: "97000" })).toBe(false);
    expect(one({ kind: "moon" })).toBe(false);
    expect(one({ label: "x".repeat(25) })).toBe(false);
    expect(one({ id: "<script>" })).toBe(false);
    expect(savePlanSchema.safeParse({ symbol: "BTC", levels: Array.from({ length: MAX_PLAN_LEVELS + 1 }, (_, i) => ({ id: `l${i}`, price: i + 1, kind: "watch" })) }).success).toBe(false);
    expect(savePlanSchema.safeParse({ symbol: "not a ticker!", levels: [] }).success).toBe(false);
  });
});

const DB = process.env.DATABASE_URL;
let server: Server;
let base: string;
let currentUser = 0;
let other = 0;
let me = 0;

const send = (method: string, path: string, body?: unknown) =>
  fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

describe.skipIf(!DB)("the day's plan, over the wire", () => {
  beforeAll(async () => {
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const { initSchema, accounts } = await import("../server/storage");
    const { registerRoutes } = await import("../server/routes");
    await initSchema();
    me = (await accounts.create({ googleSub: `plan-${stamp}`, email: `plan-${stamp}@x.test` })).id;
    other = (await accounts.create({ googleSub: `plan2-${stamp}`, email: `plan2-${stamp}@x.test` })).id;
    currentUser = me;
    const app = express();
    app.use(express.json({ limit: "1mb" }));
    app.use((req, _res, next) => {
      (req as any).userId = currentUser;
      next();
    });
    server = createServer(app);
    await registerRoutes(server, app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  }, 60_000);
  afterAll(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

  const DAY = "2026-11-02";

  it("begins with no plan", async () => {
    expect(await (await send("GET", `/api/plan-levels/${DAY}`)).json()).toEqual({ day: DAY, plans: [] });
  });

  it("keeps a symbol's levels for the day, highest first, and replaces them whole", async () => {
    const put = await send("PUT", `/api/plan-levels/${DAY}`, { symbol: "btc", levels: [lv("a", 95900, "invalid"), lv("b", 98450, "target", "weekly high")] });
    expect(put.status).toBe(200);
    expect((await put.json()).levels.map((l: PlanLevel) => l.id)).toEqual(["b", "a"]);
    await send("PUT", `/api/plan-levels/${DAY}`, { symbol: "BTC", levels: [lv("a", 96000, "invalid")] });
    const got = await (await send("GET", `/api/plan-levels/${DAY}`)).json();
    expect(got.plans).toHaveLength(1);
    expect(got.plans[0]).toMatchObject({ symbol: "BTC", levels: [{ id: "a", price: 96000, kind: "invalid" }] });
  });

  it("keeps each symbol's plan apart, the one touched last first, and each day apart", async () => {
    await send("PUT", `/api/plan-levels/${DAY}`, { symbol: "ETH", levels: [] });
    const got = await (await send("GET", `/api/plan-levels/${DAY}`)).json();
    expect(got.plans.map((p: { symbol: string }) => p.symbol)).toEqual(["ETH", "BTC"]);
    expect((await (await send("GET", "/api/plan-levels/2026-11-03")).json()).plans).toEqual([]);
  });

  it("is each account's own", async () => {
    currentUser = other;
    expect((await (await send("GET", `/api/plan-levels/${DAY}`)).json()).plans).toEqual([]);
    await send("PUT", `/api/plan-levels/${DAY}`, { symbol: "BTC", levels: [lv("z", 1, "watch")] });
    currentUser = me;
    const mine = await (await send("GET", `/api/plan-levels/${DAY}`)).json();
    expect(mine.plans.find((p: { symbol: string }) => p.symbol === "BTC").levels[0].id).toBe("a");
  });

  it("refuses a day that is not one, a plan that is not one, and a ninth symbol", async () => {
    expect((await send("GET", "/api/plan-levels/today")).status).toBe(400);
    expect((await send("PUT", `/api/plan-levels/${DAY}`, { symbol: "BTC", levels: [{ id: "a", price: -1, kind: "watch" }] })).status).toBe(400);
    expect((await send("PUT", `/api/plan-levels/${DAY}`, { symbol: "BTC" })).status).toBe(400);
    const day = "2026-11-09";
    for (let i = 0; i < MAX_PLAN_SYMBOLS; i++) expect((await send("PUT", `/api/plan-levels/${day}`, { symbol: `C${i}`, levels: [] })).status).toBe(200);
    expect((await send("PUT", `/api/plan-levels/${day}`, { symbol: "ONEMORE", levels: [] })).status).toBe(400);
    // One already on the day can still be changed.
    expect((await send("PUT", `/api/plan-levels/${day}`, { symbol: "C0", levels: [lv("a", 5)] })).status).toBe(200);
  });

  it("takes a symbol off the day", async () => {
    expect((await send("DELETE", `/api/plan-levels/${DAY}/eth`)).status).toBe(204);
    const got = await (await send("GET", `/api/plan-levels/${DAY}`)).json();
    expect(got.plans.map((p: { symbol: string }) => p.symbol)).toEqual(["BTC"]);
  });
});
