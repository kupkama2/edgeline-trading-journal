import { beforeEach, describe, expect, it, vi } from "vitest";

/** Every read of the Call Sheet's documents, and every compression, counted. */
const seen = vi.hoisted(() => ({ asked: [] as string[], packed: 0 }));
vi.mock("../server/db", async (original) => {
  const real = await original<typeof import("../server/db")>();
  const sql = new Proxy(real.sql, {
    apply(target, self, args) {
      const text = Array.isArray(args[0]?.raw) ? args[0].join("?") : "";
      if (/^\s*SELECT[\s\S]*FROM call_sheet_docs/.test(text)) seen.asked.push(text);
      return Reflect.apply(target as any, self, args);
    },
  });
  return { ...real, sql };
});
vi.mock("node:zlib", async (original) => {
  const real = await original<typeof import("node:zlib")>();
  const brotliCompress = (...args: any[]) => (seen.packed++, (real.brotliCompress as any)(...args));
  return { ...real, default: { ...real, brotliCompress }, brotliCompress };
});

describe.skipIf(!process.env.DATABASE_URL)("the Call Sheet's answers are ready before the first page asks", () => {
  const page = async () => {
    const express = (await import("express")).default;
    const { registerCallSheetRoutes } = await import("../server/call-sheet-api");
    const app = express();
    app.use((req: any, _res, next) => ((req.account = { isOwner: true }), next()));
    registerCallSheetRoutes(app);
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as any).port}/api/call-sheet`;
    // fetch unpacks a compressed answer itself.
    const ask = async (path: string, headers: Record<string, string> = {}) => {
      const r = await fetch(base + path, { headers: { "accept-encoding": "identity", ...headers } });
      const raw = Buffer.from(await r.arrayBuffer());
      return { status: r.status, tag: r.headers.get("etag"), encoding: r.headers.get("content-encoding"), raw };
    };
    return { ask, close: () => server.close() };
  };
  const br = { "accept-encoding": "br" };
  const text = (a: { raw: Buffer }) => a.raw.toString();

  beforeEach(async () => {
    vi.resetModules();
    const { initSchema, callSheetStore } = await import("../server/storage");
    await initSchema();
    await callSheetStore.clear();
    const at = "2026-01-01T00:00:00.000Z";
    await callSheetStore.set("calls", "2026-01-01__a", JSON.stringify({ date: "2026-01-01", source: "a", headline: "x".repeat(2000) }), at);
    await callSheetStore.set("trades", "t1", JSON.stringify({ instrument: "BTC", side: "long", entry: 90000 }), at);
    await callSheetStore.set("meta", "coachPrefs", JSON.stringify({ a: true }), at);
    for (const id of ["BTC", "ETH", "BTC@1h"]) await callSheetStore.set("candles", id, JSON.stringify({ instrument: id, tf: 900, t: [1, 2, 3], c: [5, 6, 7] }), at);
  });

  it("the first page after a start reads nothing from the database and compresses nothing", async () => {
    // A server that has just started: nothing built, nothing kept.
    vi.resetModules();
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet();
    const { ask, close } = await page();
    try {
      seen.asked.length = 0;
      seen.packed = 0;
      const [sheet, candles] = await Promise.all([ask("", br), ask("/candles", br)]);
      expect([sheet.status, candles.status, sheet.encoding, candles.encoding]).toEqual([200, 200, "br", "br"]);
      // One look each at the versions; no document is read.
      expect(seen.asked.length).toBe(2);
      expect(seen.asked.every((q) => /md5\(/.test(q) && !/\bbody\b/.test(q))).toBe(true);
      expect(seen.packed).toBe(0);
      // And only the first ask looks.
      await Promise.all([ask("", br), ask("/candles", br)]);
      expect(seen.asked.length).toBe(2);
      expect(seen.packed).toBe(0);
      expect(JSON.parse(text(sheet)).trades).toEqual([{ instrument: "BTC", side: "long", entry: 90000, id: "t1" }]);
      expect(Object.keys(JSON.parse(text(candles)).candles).sort()).toEqual(["BTC", "ETH"]);
    } finally {
      close();
    }
  });

  it("answers byte for byte what a server that was not warmed answers, under the same tags but the candles' own count", async () => {
    const cold = await page();
    const coldSheet = await cold.ask("");
    const coldCandles = await cold.ask("/candles");
    cold.close();
    vi.resetModules();
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet();
    const warm = await page();
    try {
      const [sheet, candles] = [await warm.ask(""), await warm.ask("/candles")];
      const gen = (s: Buffer) => s.toString().replace(/,"gen":\d+\}$/, "}");
      expect(gen(sheet.raw)).toBe(gen(coldSheet.raw));
      expect(sheet.tag).toBe(coldSheet.tag);
      expect(candles.raw.equals(coldCandles.raw)).toBe(true);
      // A page that holds the sheet from before the restart is told it still has it.
      expect((await warm.ask("", { "if-none-match": coldSheet.tag! })).status).toBe(304);
    } finally {
      warm.close();
    }
  });

  it("what the server being replaced wrote after the warming is in the first answer", async () => {
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet();
    // Another process: straight into the database, past everything this one keeps.
    const { sql } = await import("../server/db");
    await sql`UPDATE call_sheet_docs SET body = ${JSON.stringify({ instrument: "BTC", side: "short", entry: 1 })}, version = version + 1 WHERE collection = 'trades' AND id = 't1'`;
    await sql`UPDATE call_sheet_docs SET body = ${JSON.stringify({ instrument: "ETH", tf: 900, t: [1, 2, 3, 4], c: [5, 6, 7, 8] })}, version = version + 1 WHERE collection = 'candles' AND id = 'ETH'`;
    await sql`DELETE FROM call_sheet_docs WHERE collection = 'calls'`;
    const { ask, close } = await page();
    try {
      const [sheet, candles] = await Promise.all([ask("", br), ask("/candles", br)]);
      expect(JSON.parse(text(sheet)).trades).toEqual([{ instrument: "BTC", side: "short", entry: 1, id: "t1" }]);
      expect(JSON.parse(text(sheet)).calls).toEqual([]);
      expect(JSON.parse(text(candles)).candles.ETH.c).toEqual([5, 6, 7, 8]);
      // The kept candle document went with it: the next price run extends what is in the database.
      const { callSheetStore } = await import("../server/storage");
      expect(JSON.parse((await callSheetStore.get("candles", "ETH"))!.body).c).toEqual([5, 6, 7, 8]);
    } finally {
      close();
    }
  });

  it("with nobody asking, the candles kept are still the database's before the first price run", async () => {
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet(20);
    const { sql } = await import("../server/db");
    await sql`UPDATE call_sheet_docs SET body = ${JSON.stringify({ instrument: "ETH", tf: 900, t: [1, 2, 3, 4], c: [5, 6, 7, 8] })}, version = version + 1 WHERE collection = 'candles' AND id = 'ETH'`;
    const { callSheetStore } = await import("../server/storage");
    await vi.waitFor(async () => expect(JSON.parse((await callSheetStore.get("candles", "ETH"))!.body).c).toEqual([5, 6, 7, 8]), { timeout: 3000 });
  });

  it("a record this server keeps for itself, written meanwhile, does not undo the warming", async () => {
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet();
    const { sql } = await import("../server/db");
    await sql`INSERT INTO call_sheet_docs (collection, id, body, version, updated_at) VALUES ('meta', 'proprLive', '{}', 1, 'now'), ('meta', 'pilot', '{}', 1, 'now'), ('posts', 'p1', '{}', 1, 'now')`;
    const { ask, close } = await page();
    try {
      seen.asked.length = 0;
      seen.packed = 0;
      expect((await ask("", br)).status).toBe(200);
      expect(seen.asked.length).toBe(1);
      expect(seen.packed).toBe(0);
    } finally {
      close();
    }
  });

  it("a write after the warming is in the next answer", async () => {
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet();
    const { callSheetStore } = await import("../server/storage");
    await callSheetStore.set("trades", "t2", JSON.stringify({ instrument: "ETH" }), "2026-01-02T00:00:00.000Z");
    await callSheetStore.set("candles", "SOL", JSON.stringify({ instrument: "SOL", tf: 900, t: [1], c: [9] }), "2026-01-02T00:00:00.000Z");
    const { ask, close } = await page();
    try {
      seen.packed = 0;
      expect(JSON.parse(text(await ask("", br))).trades.map((t: any) => t.id).sort()).toEqual(["t1", "t2"]);
      expect(Object.keys(JSON.parse(text(await ask("/candles", br))).candles).sort()).toEqual(["BTC", "ETH", "SOL"]);
      // Both were built and compressed again: the count in the first test is a count of something.
      expect(seen.packed).toBe(2);
    } finally {
      close();
    }
  });
});
