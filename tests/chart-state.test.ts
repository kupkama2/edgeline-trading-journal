import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import { CHART_KEY } from "../server/chart-state";
import { liveKey, syncedKey } from "../client/src/lib/chart-sync";
import { orderGroups } from "../client/src/components/coach-picker";

/** Everything on the charts, the same on every device: which keys, and that each account's are its own. */
const DB = !!process.env.DATABASE_URL;

describe("which settings travel", () => {
  it("drawings per market and the terminal's setup, not where panels sit", () => {
    expect(syncedKey("drawings.v1.BTC")).toBe(true);
    expect(syncedKey("terminal.favourites.v1")).toBe(true);
    expect(syncedKey("terminal.market-read.pins.v2")).toBe(true);
    expect(syncedKey("terminal.market-read.place.v3")).toBe(false);
    expect(syncedKey("terminal.floating-bar.v1")).toBe(false);
    expect(syncedKey("draft.trade.4")).toBe(false);
    expect(CHART_KEY.test("terminal.indicators.v1")).toBe(true);
    expect(CHART_KEY.test("riskBudget")).toBe(false);
  });
});

describe("which changes redraw the terminal", () => {
  it("not a chart opened or a drawing made on another device, but the setup it reads when it opens", () => {
    for (const k of ["terminal.recent.v1", "terminal.chart-habits.v1", "terminal.favourites.v1", "drawings.v1.BTC"]) expect(syncedKey(k) && liveKey(k)).toBe(true);
    for (const k of ["terminal.indicators.v1", "terminal.pins.v1", "terminal.timeframes.v1", "terminal.layout.v1", "terminal.coaches-off.v1"]) expect(liveKey(k)).toBe(false);
  });
});

describe("coach groups named by the Call Sheet", () => {
  const c = (id: string, group: string) => ({ id, name: id, color: "#fff", on: true, here: true, group, tier: "other" as const });
  it("gives the named groups their sections in that order and puts the rest under Others", () => {
    const all = [c("a", "g-x"), c("b", "g-last"), c("d", "g-first"), c("e", "g-y")];
    const g = orderGroups(all, [], ["g-first", "Others", "g-last"]);
    expect(g.map((x) => x.name)).toEqual(["g-first", "Others", "g-last"]);
    expect(g[1].coaches.map((x) => x.id)).toEqual(["a", "e"]);
  });
});

let server: Server;
let base: string;
let currentUser = 0;
const send = (method: string, path: string, body?: unknown) =>
  fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

describe.skipIf(!DB)("chart state, over the wire", () => {
  let me = 0;
  let other = 0;
  beforeAll(async () => {
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const { initSchema, accounts } = await import("../server/storage");
    const { registerRoutes } = await import("../server/routes");
    await initSchema();
    me = (await accounts.create({ googleSub: `cs-${stamp}`, email: `cs-${stamp}@x.test` })).id;
    other = (await accounts.create({ googleSub: `cs2-${stamp}`, email: `cs2-${stamp}@x.test` })).id;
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

  it("keeps a setting, replaces it, and lists only what changed since", async () => {
    const first = await (await send("GET", "/api/chart-state")).json();
    expect(first.items).toEqual([]);
    expect((await send("PUT", "/api/chart-state", { key: "drawings.v1.BTC", body: '{"d":1}' })).status).toBe(200);
    const put = await (await send("PUT", "/api/chart-state", { key: "drawings.v1.BTC", body: '{"d":2}' })).json();
    const all = await (await send("GET", "/api/chart-state")).json();
    expect(all.items).toEqual([{ key: "drawings.v1.BTC", body: '{"d":2}', updatedAt: put.updatedAt }]);
    expect((await (await send("GET", `/api/chart-state?since=${encodeURIComponent(all.now)}`)).json()).items).toEqual([]);
    await send("PUT", "/api/chart-state", { key: "terminal.favourites.v1", body: "" });
    const since = await (await send("GET", `/api/chart-state?since=${encodeURIComponent(all.now)}`)).json();
    expect(since.items.map((i: { key: string }) => i.key)).toEqual(["terminal.favourites.v1"]);
  });

  it("refuses keys that are not the chart's", async () => {
    expect((await send("PUT", "/api/chart-state", { key: "draft.trade.1", body: "x" })).status).toBe(400);
  });

  it("is each account's own", async () => {
    currentUser = other;
    expect((await (await send("GET", "/api/chart-state")).json()).items).toEqual([]);
    currentUser = me;
  });
});
