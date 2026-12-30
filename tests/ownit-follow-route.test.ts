import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
    expect((await post({ do: "next", expiry: true, runner: "browser-1", snap })).status).toBe(409);
    expect((await post({ do: "start", runner: "browser-1", snap })).status).toBe(200);
    expect((await post({ do: "next", runner: "browser-1", snap })).status).toBe(409);
    expect((await post({ do: "next", expiry: true, runner: "browser-2", snap })).status).toBe(409);
    expect((await post({ do: "next", expiry: true, runner: "browser-1", snap })).body).toEqual({ step: null });
  });
  it("keeps a reading to be shown while nothing is followed, of one account, and changes nothing else", async () => {
    const at = async () => (await fetch(url)).json();
    const on = { ...snap, positions: [{ coin: "ABC", long: true, size: 1, entry: "10", mark: "11", stop: null, target: null }] };
    expect((await post({ do: "seen", snap: on })).status).toBe(200);
    expect(await at()).toMatchObject({ on: false, runner: null, readAt: null, trades: [], page: { account: snap.account, positions: on.positions, orders: [] }, own: { list: [{ coin: "ABC", open: true, entry: 10 }] } });
    expect((await post({ do: "seen", snap: { ...snap, account: "other 100000" } })).status).toBe(409);
    expect((await at()).page.positions).toHaveLength(1);
    // One that failed keeps the last reading and says why.
    expect((await post({ do: "missed", text: "No Ownit tab is open." })).status).toBe(200);
    expect(await at()).toMatchObject({ on: false, missed: { text: "No Ownit tab is open." }, page: { positions: on.positions } });
    // Started: the browser it was started in reads it, and no other.
    await post({ do: "start", runner: "browser-1", snap });
    expect((await at()).page.positions).toEqual([]);
    expect((await post({ do: "seen", snap: on })).status).toBe(409);
    await post({ do: "next", expiry: true, runner: "browser-1", snap: on });
    expect((await at()).page.positions).toHaveLength(1);
    await post({ do: "missed", text: "From another browser." });
    expect((await at()).missed.text).toBe("No Ownit tab is open.");
  });
  it("takes no reading to be shown while a followed trade still runs after Stop, and another account's once nothing is on the first", async () => {
    const { callSheetStore } = await import("../server/storage");
    const { emptyFollow } = await import("../shared/ownit-follow");
    const save = (over: object) => callSheetStore.set("meta", "ownitLive", JSON.stringify({ ...emptyFollow(), account: snap.account, ...over }), "now");
    await save({ trades: [{ id: "demo-1", at: 1, source: "demo", coin: "ABC", long: true, entry: 100, stop: 90, target: 130, size: 1, risk: 10, state: "open" }] });
    expect((await post({ do: "seen", snap })).status).toBe(409);
    await save({ page: { at: Date.now(), account: snap.account, positions: [], orders: [] } });
    expect((await post({ do: "seen", snap: { ...snap, account: "other 100000" } })).status).toBe(200);
  });
  it("saves a step as handed out before it gives it, and Propr's record stays as it was", async () => {
    const { callSheetStore } = await import("../server/storage");
    const before = await callSheetStore.get("meta", "proprLive", true);
    await post({ do: "start", runner: "browser-1", snap });
    await post({ do: "next", expiry: true, runner: "browser-1", snap });
    // As if that first look was a while ago.
    const doc = JSON.parse((await callSheetStore.get("meta", "ownitLive", true))!.body);
    for (const k of Object.keys(doc.wanted)) doc.wanted[k] -= 60_000;
    await callSheetStore.set("meta", "ownitLive", JSON.stringify(doc), "now");
    const got = await Promise.all([1, 2, 3].map(() => post({ do: "next", expiry: true, runner: "browser-1", snap })));
    const steps = got.flatMap((g) => (g.body.step ? [g.body.step] : []));
    expect(steps).toHaveLength(1);
    expect(steps[0].expiresAt).toBeGreaterThan(Date.now());
    expect(JSON.parse((await callSheetStore.get("meta", "ownitLive", true))!.body).step.id).toBe(steps[0].id);
    expect((await callSheetStore.get("meta", "proprLive", true))!.body).toBe(before!.body);
  });
  it("keeps the owner's own trades there to show, and gives no step for them", async () => {
    const { callSheetStore } = await import("../server/storage");
    const own = { ...snap, positions: [{ coin: "XYZ", long: true, size: 4, entry: "50", mark: "51", stop: "45", target: "70" }] };
    const kept = async () => JSON.parse((await callSheetStore.get("meta", "ownitLive", true))!.body).own.list.map((t: { coin: string; before?: true }) => [t.coin, t.before]);
    await post({ do: "start", runner: "browser-1", snap: own });
    expect(await kept()).toEqual([["XYZ", true]]);
    expect((await post({ do: "next", expiry: true, runner: "browser-1", snap: own })).body).toEqual({ step: null });
    expect(await kept()).toEqual([["XYZ", true]]);
    // Another account's are not his here.
    for (let i = 0; i < 4; i++) await post({ do: "next", expiry: true, runner: "browser-1", snap: { ...own, account: "other 1", positions: [] } });
    expect(await kept()).toEqual([["XYZ", true]]);
    await post({ do: "stop" });
    await post({ do: "start", runner: "browser-1", snap: { ...snap, account: "other 1" } });
    expect(await kept()).toEqual([]);
  });
  it("gives its steps though the owner's own trades cannot be told", async () => {
    const { callSheetStore } = await import("../server/storage");
    await post({ do: "start", runner: "browser-1", snap });
    await post({ do: "next", expiry: true, runner: "browser-1", snap });
    const doc = JSON.parse((await callSheetStore.get("meta", "ownitLive", true))!.body);
    for (const k of Object.keys(doc.wanted)) doc.wanted[k] -= 60_000;
    await callSheetStore.set("meta", "ownitLive", JSON.stringify({ ...doc, own: { at: Date.now(), list: {} } }), "now");
    expect((await post({ do: "next", expiry: true, runner: "browser-1", snap })).body.step.do).toBe("place");
  });
  it("outlives a drop of the lock's connection, and tells what came of the work", async () => {
    const { sql } = await import("../server/db");
    const crashed: unknown[] = [];
    const hear = (e: unknown) => void crashed.push(e);
    process.on("uncaughtExceptionMonitor", hear);
    try {
      expect((await post({ do: "start", runner: "browser-1", snap })).status).toBe(200);
      let stopped: ReturnType<typeof post> | undefined;
      await sql.begin(async (tx) => {
        // Holds the record, so the save under the lock waits while its connection is cut.
        await tx`SELECT 1 FROM call_sheet_docs WHERE collection = 'meta' AND id = 'ownitLive' FOR UPDATE`;
        stopped = post({ do: "stop", runner: "browser-1" });
        await vi.waitFor(async () => {
          expect((await sql`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 7205514`).length).toBe(1);
          expect((await sql`SELECT 1 FROM pg_locks WHERE NOT granted`).length).toBe(1);
        });
        await sql`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND objid = 7205514`;
        await new Promise((r) => setTimeout(r, 200));
      });
      expect((await stopped!).status).toBe(200);
      await new Promise((r) => setTimeout(r, 200));
      expect((await (await fetch(url)).json()).on).toBe(false);
      expect((await post({ do: "start", runner: "browser-1", snap })).status).toBe(200);
    } finally {
      process.off("uncaughtExceptionMonitor", hear);
    }
    expect(crashed).toEqual([]);
  });
  it("is written by nobody else", async () => {
    const { applyCallWrites } = await import("../server/call-sheet-api");
    await expect(applyCallWrites([{ op: "set", collection: "meta", id: "ownitLive", data: { on: true } }] as never)).rejects.toThrow(/cannot be written/);
  });
});
