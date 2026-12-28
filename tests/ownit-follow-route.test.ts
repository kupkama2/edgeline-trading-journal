import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

describe.skipIf(!process.env.DATABASE_URL)("the record of Propr's trades on Ownit", () => {
  let server: Server;
  let url = "";
  const snap = { account: "me 100000", size: 100_000, equity: 100_000, room: 3_000, positions: [], orders: [] };
  const post = async (body: unknown) => {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  beforeAll(async () => {
    const { initSchema } = await import("../server/storage");
    await initSchema();
    const { registerOwnitFollowRoutes } = await import("../server/ownit-follow");
    const app = express().use(express.json());
    registerOwnitFollowRoutes(app);
    server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/call-sheet/ownit/live`;
  });
  afterAll(() => server?.close());
  beforeEach(async () => {
    const { sql } = await import("../server/db");
    const { callSheetStore } = await import("../server/storage");
    await sql`DELETE FROM call_sheet_docs WHERE collection = 'meta' AND id IN ('ownitLive', 'proprLive')`;
    const at = Date.now() - 60_000;
    const trade = { id: "demo-1", source: "demo", instrument: "ABC", leverage: 2, sz: 2, at, posted: at, plan: { entry: 100, stop: 90 }, state: "resting", stop: 90, took: [], sends: [], n: 0, ticket: { coin: "ABC", side: "long", entry: 100, stop: 90, target: 130, size: 10, risk: 100 } };
    await callSheetStore.set("meta", "proprLive", JSON.stringify({ on: true, account: null, size: 0, from: 0, lookedAt: Date.now(), trades: [trade], decisions: [] }), "now");
  });

  it("gives nothing until it is started, and then only to the browser it was started in", async () => {
    expect((await (await fetch(url)).json()).on).toBe(false);
    expect((await post({ do: "next", runner: "browser-1", snap })).status).toBe(409);
    expect((await post({ do: "start", runner: "browser-1", snap })).status).toBe(200);
    expect((await post({ do: "next", runner: "browser-2", snap })).status).toBe(409);
    expect((await post({ do: "next", runner: "browser-1", snap })).body).toEqual({ step: null });
  });
  it("saves a step as handed out before it gives it, and Propr's record stays as it was", async () => {
    const { callSheetStore } = await import("../server/storage");
    const before = await callSheetStore.get("meta", "proprLive", true);
    await post({ do: "start", runner: "browser-1", snap });
    await post({ do: "next", runner: "browser-1", snap });
    // As if that first look was a while ago.
    const doc = JSON.parse((await callSheetStore.get("meta", "ownitLive", true))!.body);
    for (const k of Object.keys(doc.wanted)) doc.wanted[k] -= 60_000;
    await callSheetStore.set("meta", "ownitLive", JSON.stringify(doc), "now");
    const got = await Promise.all([1, 2, 3].map(() => post({ do: "next", runner: "browser-1", snap })));
    const steps = got.flatMap((g) => (g.body.step ? [g.body.step] : []));
    expect(steps).toHaveLength(1);
    expect(JSON.parse((await callSheetStore.get("meta", "ownitLive", true))!.body).step.id).toBe(steps[0].id);
    expect((await callSheetStore.get("meta", "proprLive", true))!.body).toBe(before!.body);
  });
  it("is written by nobody else", async () => {
    const { applyCallWrites } = await import("../server/call-sheet-api");
    await expect(applyCallWrites([{ op: "set", collection: "meta", id: "ownitLive", data: { on: true } }] as never)).rejects.toThrow(/cannot be written/);
  });
});
