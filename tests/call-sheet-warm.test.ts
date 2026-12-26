import { beforeEach, describe, expect, it, vi } from "vitest";

/** A look for another server's writes: the sheet's versions as one hash, the candles' as a list. No document is read. */
const isLook = (q: string) => (/md5\(/.test(q) || /^\s*SELECT id, version, updated_at FROM call_sheet_docs WHERE collection = 'candles'\s*$/.test(q)) && !/\bbody\b/.test(q);
/** Every read of the Call Sheet's documents, and every compression, counted. */
const seen = vi.hoisted(() => ({ asked: [] as string[], packed: 0, told: [] as string[], failLook: false, afterRead: null as null | (() => Promise<unknown>), holdWrite: null as null | (() => Promise<unknown>) }));
vi.mock("../server/db", async (original) => {
  const real = await original<typeof import("../server/db")>();
  const sql = new Proxy(real.sql, {
    apply(target, self, args) {
      const text = Array.isArray(args[0]?.raw) ? args[0].join("?") : "";
      if (/^\s*SELECT[\s\S]*FROM call_sheet_docs/.test(text)) seen.asked.push(text);
      if (seen.failLook && isLook(text)) return Promise.reject(new Error("no database"));
      // `afterRead`: run once, between a read of whole documents coming back and its caller seeing it.
      if (seen.afterRead && /^\s*SELECT id, body/.test(text)) {
        const then = seen.afterRead;
        seen.afterRead = null;
        return (async () => {
          const rows = await Reflect.apply(target as any, self, args);
          await then();
          return rows;
        })();
      }
      // `holdWrite`: run once, between a write being saved and its writer hearing so.
      if (seen.holdWrite && /^\s*INSERT INTO call_sheet_docs/.test(text)) {
        const then = seen.holdWrite;
        seen.holdWrite = null;
        return (async () => {
          const rows = await Reflect.apply(target as any, self, args);
          await then();
          return rows;
        })();
      }
      return Reflect.apply(target as any, self, args);
    },
  });
  return { ...real, sql };
});
vi.mock("../server/events", async (original) => {
  const real = await original<typeof import("../server/events")>();
  return { ...real, notifyAll: (kind: string, extra?: () => Record<string, unknown>) => (seen.told.push(kind), real.notifyAll(kind as any, extra)) };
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
      expect(seen.asked.every(isLook)).toBe(true);
      expect(seen.packed).toBe(0);
      // While the server being replaced may still write, every ask looks, and still reads no document.
      await Promise.all([ask("", br), ask("/candles", br)]);
      expect(seen.asked.length).toBe(4);
      expect(seen.asked.every(isLook)).toBe(true);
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
  /** Another process: straight into the database, past everything this one keeps. */
  const other = async (id: string, body: Record<string, unknown>, collection = "trades") => {
    const { sql } = await import("../server/db");
    await sql`INSERT INTO call_sheet_docs (collection, id, body, version, updated_at) VALUES (${collection}, ${id}, ${JSON.stringify(body)}, 1, 'then')
      ON CONFLICT (collection, id) DO UPDATE SET body = EXCLUDED.body, version = call_sheet_docs.version + 1`;
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const trades = async (ask: (path: string) => Promise<{ raw: Buffer }>) => (JSON.parse(text(await ask(""))).trades as { id: string; entry?: number }[]).map((t) => `${t.id}:${t.entry ?? ""}`);

  it("nobody asked before the server's own look: what the replaced server writes after it is in the first page", async () => {
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet(20);
    await wait(150);
    await other("t1", { instrument: "BTC", side: "long", entry: 5 });
    await other("ETH", { instrument: "ETH", tf: 900, t: [1, 2, 3, 4], c: [5, 6, 7, 8] }, "candles");
    const { ask, close } = await page();
    try {
      expect(await trades(ask)).toEqual(["t1:5"]);
      expect(JSON.parse(text(await ask("/candles"))).candles.ETH.c).toEqual([5, 6, 7, 8]);
      // That was the last look: from here on the answers come without one.
      seen.asked.length = 0;
      await ask("");
      await ask("/candles");
      expect(seen.asked).toEqual([]);
    } finally {
      close();
    }
  });

  it("a page asked already: what the replaced server writes after that is seen by the next ask, and by the server's own look", async () => {
    await wait(450);
    seen.told.length = 0;
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet(300);
    const { ask, close } = await page();
    try {
      expect(await trades(ask)).toEqual(["t1:90000"]);
      await other("t1", { instrument: "BTC", side: "long", entry: 6 });
      expect(await trades(ask)).toEqual(["t1:6"]);
      // Nobody asks now: the server looks itself, lets go of what it built, and tells the open pages.
      await other("t9", { instrument: "SOL", side: "long", entry: 7 });
      seen.asked.length = 0;
      await vi.waitFor(() => expect(seen.told).toEqual(["callsheet"]), { timeout: 3000 });
      expect(seen.asked.every(isLook)).toBe(true);
      expect(await trades(ask)).toEqual(["t1:6", "t9:7"]);
    } finally {
      close();
    }
  });

  it("an ask while the answers are still being built sees what the replaced server has just written", async () => {
    const { warmCallSheet } = await import("../server/call-sheet-api");
    const { sql } = await import("../server/db");
    const { ask, close } = await page();
    try {
      for (const [path, collection, id, find] of [
        ["", "trades", "t1", (d: any) => d.trades[0].entry],
        ["/candles", "candles", "ETH", (d: any) => d.candles.ETH.c[0]],
      ] as const) {
        const body = { instrument: "ETH", side: "long", entry: 1, tf: 900, t: [1], c: [1] };
        // Written, and asked for, after the build has read the documents and before it is done.
        seen.packed = 0;
        const warm = warmCallSheet();
        while (seen.packed < (path === "" ? 1 : 2)) await wait(1);
        await sql`UPDATE call_sheet_docs SET body = ${JSON.stringify(body)}, version = version + 1 WHERE collection = ${collection} AND id = ${id}`;
        const got = find(JSON.parse(text(await ask(path))));
        await warm;
        expect(got, path).toBe(1);
        expect(find(JSON.parse(text(await ask(path)))), path).toBe(1);
      }
    } finally {
      close();
    }
  });

  it("what a page read before the first look is not taken for what the look saw", async () => {
    const { warmCallSheet } = await import("../server/call-sheet-api");
    const { sql } = await import("../server/db");
    const { ask, close } = await page();
    try {
      await ask("/candles");
      await sql`UPDATE call_sheet_docs SET body = ${JSON.stringify({ instrument: "ETH", tf: 900, t: [1], c: [1] })}, version = version + 1 WHERE collection = 'candles' AND id = 'ETH'`;
      await warmCallSheet();
      expect(JSON.parse(text(await ask("/candles"))).candles.ETH.c).toEqual([1]);
    } finally {
      close();
    }
  });

  it("the ask that finds a change tells the other pages; one that could not look tells none", async () => {
    const { warmCallSheet } = await import("../server/call-sheet-api");
    const { sql } = await import("../server/db");
    await warmCallSheet();
    const { ask, close } = await page();
    try {
      await ask("");
      await wait(450);
      seen.told.length = 0;
      await sql`UPDATE call_sheet_docs SET version = version + 1 WHERE collection = 'trades' AND id = 't1'`;
      await ask("");
      await wait(450);
      expect(seen.told.length).toBe(1);
      seen.failLook = true;
      await ask("");
      await ask("");
      await wait(450);
      expect(seen.told.length).toBe(1);
    } finally {
      seen.failLook = false;
      close();
    }
  });

  it("the server's own look tells no page when nothing was written", async () => {
    // Whatever an earlier test's server still had to say has been said.
    await wait(450);
    seen.told.length = 0;
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet(20);
    await wait(600);
    expect(seen.told).toEqual([]);
  });

  it("the versions are looked at before the documents are read: a write between the two is not taken for nothing", async () => {
    const { warmCallSheet } = await import("../server/call-sheet-api");
    // Lands after the warming read the documents and before it is done.
    seen.afterRead = () => other("t1", { instrument: "BTC", side: "long", entry: 8 });
    await warmCallSheet();
    expect(seen.afterRead).toBeNull();
    const { ask, close } = await page();
    try {
      expect(await trades(ask)).toEqual(["t1:8"]);
    } finally {
      close();
    }
  });

  it("the copy task's bookkeeping, written by the replaced server, is in the first answer", async () => {
    await other("artifactSync", { lastRunAt: "2026-01-01T00:00:00.000Z" }, "meta");
    vi.resetModules();
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet();
    await other("artifactSync", { lastRunAt: "2026-01-01T01:00:00.000Z" }, "meta");
    const { ask, close } = await page();
    try {
      expect(JSON.parse(text(await ask(""))).copy.lastRunAt).toBe("2026-01-01T01:00:00.000Z");
    } finally {
      close();
    }
  });

  it("letting go of the candles lets go of what was known to have changed: a tab's number from before gets them all", async () => {
    const { callSheetStore, callSheetGen, candlesChangedAfter } = await import("../server/storage");
    const held = callSheetGen.candles;
    await callSheetStore.get("candles", "ETH");
    await callSheetStore.set("candles", "BTC", JSON.stringify({ instrument: "BTC", tf: 900, t: [1, 2, 3, 4], c: [5, 6, 7, 9] }), "2026-01-02T00:00:00.000Z");
    expect(candlesChangedAfter(held)).toEqual(["BTC"]);
    await other("ETH", { instrument: "ETH", tf: 900, t: [1, 2, 3, 4], c: [5, 6, 7, 8] }, "candles");
    callSheetStore.reread("candles");
    // Not "only BTC": ETH changed too, and this server never heard of it.
    expect(candlesChangedAfter(held)).toBeNull();
    expect(candlesChangedAfter(callSheetGen.candles)).toEqual([]);
    expect(JSON.parse((await callSheetStore.get("candles", "ETH"))!.body).c).toEqual([5, 6, 7, 8]);
  });

  /** The number of the candles a tab holds after reading all of them: it is in the answer's tag. */
  const held = (a: { tag: string | null }) => Number(/"cc-(\d+)-/.exec(a.tag ?? "")![1]);
  const since = async (ask: (path: string) => Promise<{ raw: Buffer }>, gen: number) => JSON.parse(text(await ask(`/candles?since=${gen}`))) as { gen?: number; changed?: Record<string, { from: number; doc: any }>; removed?: string[]; candles?: Record<string, any> };

  it("this server's own candle writes, while the replaced one may still write, are not taken for another's: a tab is sent what changed, nothing is read again, no page is told", async () => {
    await wait(450);
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet();
    const { callSheetStore } = await import("../server/storage");
    const { ask, close } = await page();
    try {
      const tab = held(await ask("/candles"));
      seen.told.length = 0;
      // A chart read one symbol at another timeframe, and a price run moved the last bar of another.
      await callSheetStore.set("candles", "BTC@1h", JSON.stringify({ instrument: "BTC", tf: 3600, t: [1, 2], c: [5, 6] }), "2026-01-02T00:00:00.000Z");
      await callSheetStore.set("candles", "BTC", JSON.stringify({ instrument: "BTC", tf: 900, t: [1, 2, 3, 4], c: [5, 6, 7.5, 8] }), "2026-01-02T00:00:00.000Z");
      seen.asked.length = 0;
      const got = await since(ask, tab);
      // Only BTC, from the bar that moved: not every symbol again.
      expect(got.candles).toBeUndefined();
      expect(Object.keys(got.changed!)).toEqual(["BTC"]);
      expect(got.changed!.BTC).toMatchObject({ from: 3, doc: { t: [3, 4], c: [7.5, 8] } });
      expect(got.removed).toEqual([]);
      // The alerts' last bars and the whole answer are built from what is kept: one look each, no document read.
      await ask("/candles?bars=last");
      const all = await ask("/candles");
      expect(JSON.parse(text(all)).candles.BTC.c).toEqual([5, 6, 7.5, 8]);
      // Looks, and the list of names: no document is read from the database again.
      expect(seen.asked.filter(isLook).length).toBeGreaterThan(0);
      expect(seen.asked.filter((q) => /\bbody\b/.test(q))).toEqual([]);
      await wait(450);
      expect(seen.told).toEqual([]);
    } finally {
      close();
    }
  });

  it("what the replaced server wrote to the candles is seen beside this server's own writes: those documents alone go to a tab, whole", async () => {
    await wait(450);
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet();
    const { callSheetStore } = await import("../server/storage");
    const { ask, close } = await page();
    try {
      const tab = held(await ask("/candles"));
      seen.told.length = 0;
      // This server writes BTC; the other one then writes it too, changes ETH, adds SOL, and reads BTC at another timeframe.
      await callSheetStore.set("candles", "BTC", JSON.stringify({ instrument: "BTC", tf: 900, t: [1, 2, 3, 4], c: [5, 6, 7, 8] }), "2026-01-02T00:00:00.000Z");
      await other("BTC", { instrument: "BTC", tf: 900, t: [1, 2, 3, 4, 5], c: [5, 6, 7, 8.5, 9] }, "candles");
      await other("ETH", { instrument: "ETH", tf: 900, t: [1, 2, 3], c: [5, 6, 7.25] }, "candles");
      await other("SOL", { instrument: "SOL", tf: 900, t: [1], c: [3] }, "candles");
      await other("BTC@1h", { instrument: "BTC", tf: 3600, t: [1, 2], c: [1, 2] }, "candles");
      const got = await since(ask, tab);
      expect(got.candles).toBeUndefined();
      expect(Object.keys(got.changed!).sort()).toEqual(["BTC", "ETH", "SOL"]);
      expect(got.changed!.BTC).toMatchObject({ from: 0, doc: { c: [5, 6, 7, 8.5, 9] } });
      expect(got.changed!.ETH).toMatchObject({ from: 0, doc: { c: [5, 6, 7.25] } });
      expect(got.changed!.SOL).toMatchObject({ from: 0, doc: { c: [3] } });
      // What is kept is the other server's: a price run extends that, a chart at one hour draws that.
      expect(JSON.parse((await callSheetStore.get("candles", "BTC"))!.body).c).toEqual([5, 6, 7, 8.5, 9]);
      expect(JSON.parse((await callSheetStore.get("candles", "BTC@1h"))!.body).c).toEqual([1, 2]);
      expect(Object.keys(JSON.parse(text(await ask("/candles"))).candles).sort()).toEqual(["BTC", "ETH", "SOL"]);
      // The other open pages are told, once.
      await wait(450);
      expect(seen.told).toEqual(["callsheetprices"]);
      // A document the other server took away is said to be gone.
      const { sql } = await import("../server/db");
      const tab2 = held(await ask("/candles"));
      await sql`DELETE FROM call_sheet_docs WHERE collection = 'candles' AND id = 'ETH'`;
      const gone = await since(ask, tab2);
      expect(gone.removed).toEqual(["ETH"]);
      expect(gone.changed).toEqual({});
      expect(await callSheetStore.get("candles", "ETH")).toBeNull();
    } finally {
      close();
    }
  });

  it("a write of this server's own that lands on top of the other server's does not hide it from the next look", async () => {
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet();
    const { callSheetStore } = await import("../server/storage");
    const { ask, close } = await page();
    try {
      const tab = held(await ask("/candles"));
      await other("ETH", { instrument: "ETH", tf: 900, t: [1, 2, 3], c: [1, 1, 1] }, "candles");
      await callSheetStore.set("candles", "BTC", JSON.stringify({ instrument: "BTC", tf: 900, t: [1, 2, 3, 4], c: [5, 6, 7, 8] }), "2026-01-02T00:00:00.000Z");
      const got = await since(ask, tab);
      expect(got.changed!.ETH).toMatchObject({ from: 0, doc: { c: [1, 1, 1] } });
      expect(got.changed!.BTC).toMatchObject({ doc: { t: [4], c: [8] } });
    } finally {
      close();
    }
  });

  it("this server's own write made from the other server's document does not hide what that one changed", async () => {
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet();
    const { callSheetStore } = await import("../server/storage");
    const { ask, close } = await page();
    const btc = (c: number[]) => ({ instrument: "BTC", tf: 900, t: c.map((_, i) => i + 1), c });
    try {
      // The tab reads BTC while this server saves another symbol: BTC is sent and not kept.
      callSheetStore.reread("candles");
      seen.afterRead = () => callSheetStore.set("candles", "ETH", JSON.stringify({ instrument: "ETH", tf: 900, t: [1], c: [9] }), "2026-01-02T00:00:00.000Z");
      const first = await ask("/candles");
      expect(seen.afterRead).toBeNull();
      const tab = held(first);
      expect(JSON.parse(text(first)).candles.BTC.c).toEqual([5, 6, 7]);
      // The other server ends the third bar and begins a fourth; this one reads that and moves the fourth alone.
      await other("BTC", btc([5, 6, 8, 9]), "candles");
      expect(JSON.parse((await callSheetStore.get("candles", "BTC"))!.body).c).toEqual([5, 6, 8, 9]);
      await callSheetStore.set("candles", "BTC", JSON.stringify(btc([5, 6, 8, 10])), "2026-01-02T00:00:01.000Z");
      const got = await since(ask, tab);
      const all = got.candles?.BTC ?? got.changed!.BTC.doc;
      expect(all.c).toEqual([5, 6, 8, 10]);
    } finally {
      close();
    }
  });

  describe("a tab ends with what the database holds", () => {
    const btc = (c: number[]) => JSON.stringify({ instrument: "BTC", tf: 900, t: c.map((_, i) => i + 1), c });
    const at = (n: number) => `2026-01-02T00:00:0${n}.000Z`;
    /** What a tab shows for BTC after `then`, having read it before. `kept`: whether this server kept what it sent. */
    const after = async (kept: boolean, then: (store: typeof import("../server/storage").callSheetStore) => Promise<unknown>) => {
      const { warmCallSheet } = await import("../server/call-sheet-api");
      await warmCallSheet();
      const { callSheetStore } = await import("../server/storage");
      const { mergeCandles } = await import("../shared/candle-delta");
      const { ask, close } = await page();
      try {
        if (kept) await callSheetStore.get("candles", "BTC");
        else {
          callSheetStore.reread("candles");
          seen.afterRead = () => callSheetStore.set("candles", "ETH", JSON.stringify({ instrument: "ETH", tf: 900, t: [1], c: [9] }), at(0));
        }
        const first = await ask("/candles");
        expect(seen.afterRead).toBeNull();
        const tab = held(first);
        await then(callSheetStore);
        expect(seen.holdWrite).toBeNull();
        const got: any = await since(ask, tab);
        const all: any = got.changed ? mergeCandles(JSON.parse(text(first)).candles, got) : got.candles;
        return all.BTC.c;
      } finally {
        seen.holdWrite = null;
        close();
      }
    };

    it("when the other server deleted the symbol and made it again, and this one wrote on top", async () => {
      const c = await after(false, async (store) => {
        const { sql } = await import("../server/db");
        await sql`DELETE FROM call_sheet_docs WHERE collection = 'candles' AND id = 'BTC'`;
        await sql`INSERT INTO call_sheet_docs (collection, id, body, version, updated_at) VALUES ('candles', 'BTC', ${btc([5, 60, 7])}, 1, ${at(1)})`;
        await store.get("candles", "BTC");
        await store.set("candles", "BTC", btc([5, 60, 8]), at(2));
      });
      expect(c).toEqual([5, 60, 8]);
    });

    it("when this server's write was read back before it was answered", async () => {
      const c = await after(false, async (store) => {
        seen.holdWrite = () => store.get("candles", "BTC");
        await store.set("candles", "BTC", btc([5, 60, 8]), at(1));
      });
      expect(c).toEqual([5, 60, 8]);
    });

    it("when two writes of one symbol were answered in the other order", async () => {
      const c = await after(true, async (store) => {
        seen.holdWrite = () => store.set("candles", "BTC", btc([5, 6, 9]), at(2));
        await store.set("candles", "BTC", btc([5, 6, 8]), at(1));
        expect(JSON.parse((await store.get("candles", "BTC"))!.body).c).toEqual([5, 6, 9]);
      });
      expect(c).toEqual([5, 6, 9]);
    });
  });

  it("a look at the candles that failed lets go of all of them, as before: a tab gets every symbol", async () => {
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet();
    const { ask, close } = await page();
    try {
      const tab = held(await ask("/candles"));
      await other("ETH", { instrument: "ETH", tf: 900, t: [1, 2, 3], c: [2, 2, 2] }, "candles");
      seen.failLook = true;
      const got = await since(ask, tab);
      expect(got.changed).toBeUndefined();
      expect(got.candles!.ETH.c).toEqual([2, 2, 2]);
    } finally {
      seen.failLook = false;
      close();
    }
  });

  it("a tab that only ever takes what changed holds the database's candles, whoever wrote them and in whatever order", async () => {
    const { warmCallSheet } = await import("../server/call-sheet-api");
    await warmCallSheet();
    const { callSheetStore } = await import("../server/storage");
    const { mergeCandles } = await import("../shared/candle-delta");
    const { sql } = await import("../server/db");
    const { ask, close } = await page();
    let r = 5;
    const rnd = (n: number) => ((r = (r * 48271) % 2147483647) % n);
    const ids = ["BTC", "ETH", "SOL", "XAU"];
    const docOf = (id: string, n: number) => ({ instrument: id, tf: 900, t: Array.from({ length: n }, (_, i) => i + 1), c: Array.from({ length: n }, () => rnd(1000)) });
    try {
      const first = await ask("/candles");
      let tab = { gen: held(first), candles: JSON.parse(text(first)).candles as Record<string, any> };
      let fulls = 0;
      const read = async () => {
        const got = await since(ask, tab.gen);
        const merged = got.changed ? mergeCandles(tab.candles, got as any) : null;
        if (merged) return void (tab = { gen: got.gen!, candles: merged });
        fulls++;
        const all = await ask("/candles");
        tab = { gen: held(all), candles: JSON.parse(text(all)).candles };
      };
      for (let step = 0; step < 120; step++) {
        const id = ids[rnd(ids.length)];
        const what = rnd(10);
        if (what < 4) await callSheetStore.set("candles", id, JSON.stringify(docOf(id, 3 + rnd(4))), new Date(1e12 + step).toISOString());
        else if (what < 7) await other(id, docOf(id, 3 + rnd(4)), "candles");
        else if (what === 7) await sql`DELETE FROM call_sheet_docs WHERE collection = 'candles' AND id = ${id}`;
        else if (what === 8) await callSheetStore.remove("candles", id);
        else await read();
        if (rnd(3) === 0) {
          await read();
          const rows = await sql<{ id: string; body: string }[]>`SELECT id, body FROM call_sheet_docs WHERE collection = 'candles' AND id NOT LIKE '%@%'`;
          expect(tab.candles, `step ${step}`).toEqual(Object.fromEntries(rows.map((x) => [x.id, JSON.parse(x.body)])));
        }
      }
      // And by what changed, not by everything again each time.
      expect(fulls).toBe(0);
    } finally {
      close();
    }
  });

  it("the server warms once it listens", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../server/index.ts", import.meta.url), "utf8");
    const listen = src.slice(src.indexOf("httpServer.listen("));
    expect(listen.slice(0, listen.indexOf("});"))).toMatch(/import\("\.\/call-sheet-api"\)\.then\(\(m\) => m\.warmCallSheet\(\)\)/);
  });
});
