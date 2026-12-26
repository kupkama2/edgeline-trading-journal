import { describe, expect, it } from "vitest";
import { buildCandleDoc, pageMayWrite, priceSources, sourceName, wantedSymbols } from "../shared/call-sheet";

const DB = !!process.env.DATABASE_URL;
const HL = new Set(["BTC", "ETH", "SOL"]);

describe("where a Call Sheet symbol's price comes from", () => {
  it("asks Hyperliquid first for a coin, then Binance", () => {
    expect(priceSources("BTC", HL).map(sourceName)).toEqual(["hyperliquid", "binance-perp", "binance"]);
  });
  it("reads a listed stock, gold and the listed pairs from Hyperliquid's builder book", () => {
    expect(priceSources("NVDA", HL)).toEqual([{ venue: "hyperliquid", coin: "xyz:NVDA" }]);
    expect(priceSources("XAU", HL)).toEqual([{ venue: "hyperliquid", coin: "xyz:GOLD" }]);
    expect(priceSources("EURUSD", HL)).toEqual([{ venue: "hyperliquid", coin: "xyz:EUR" }]);
  });
  it("reads index futures from Yahoo alone: the venue's index perps follow cash, not the contract", () => {
    expect(priceSources("ES", HL)).toEqual([{ venue: "yahoo", ticker: "ES=F" }]);
    expect(priceSources("NQ", HL)).toEqual([{ venue: "yahoo", ticker: "NQ=F" }]);
  });
  it("tries an unknown symbol as a coin and then as a ticker, and never asks for one with no feed", () => {
    expect(priceSources("ELF", HL).map(sourceName)).toEqual(["binance-perp", "binance", "yahoo"]);
    // The cash indices and the dollar index: Hyperliquid's perp of them first, Yahoo behind it; only a symbol with no market has no feed.
    expect(priceSources("SPX", HL)).toEqual([{ venue: "hyperliquid", coin: "xyz:SP500" }, { venue: "yahoo", ticker: "^GSPC" }]);
    expect(priceSources("DXY", HL)).toEqual([{ venue: "hyperliquid", coin: "xyz:DXY" }, { venue: "yahoo", ticker: "DX-Y.NYB" }]);
    expect(priceSources("SPACEX", HL)).toEqual([]);
    expect(priceSources("ZZZ", HL, { nofeed: ["ZZZ"] })).toEqual([]);
    expect(priceSources("not a symbol", HL)).toEqual([]);
  });
  it("reads a one-letter symbol as a stock ticker, straight from Yahoo", () => {
    expect(priceSources("U", HL)).toEqual([{ venue: "yahoo", ticker: "U" }]);
    expect(wantedSymbols([], [{ status: "open", instrument: "U" }], [], "2026-03-12")).toEqual(["U"]);
  });
});

describe("a candle document", () => {
  const bar = (min: number, c: number) => ({ t: 1_800_000_000_000 + min * 60_000, o: c - 1, h: c + 2, l: c - 2, c });
  it("merges fresh bars into what was kept, the newest winning", () => {
    const a = buildCandleDoc("BTC", [bar(0, 100), bar(15, 101)], "hyperliquid", null, 1)!;
    const b = buildCandleDoc("BTC", [bar(15, 105), bar(30, 106)], "hyperliquid", a, 2)!;
    expect(b.c).toEqual([100, 105, 106]);
    expect(b.t.length).toBe(3);
    expect(b.updatedAt).toBe(b.t[2] + 900);
    expect(b.src).toBe("hyperliquid");
  });
  it("starts again when the source changes: two venues' prices do not join", () => {
    const a = buildCandleDoc("BTC", [bar(0, 100)], "binance", null, 1)!;
    expect(buildCandleDoc("BTC", [bar(15, 105)], "hyperliquid", a, 2)!.c).toEqual([105]);
  });
  it("is nothing when no bar is usable, and keeps ten days of quarter hours", () => {
    expect(buildCandleDoc("BTC", [{ t: NaN, o: 1, h: 1, l: 1, c: 1 }], "yahoo", null, 1)).toBeNull();
    const d = buildCandleDoc("BTC", [bar(0, 100), bar(60 * 24 * 12, 110)], "yahoo", null, 1)!;
    expect(d.c).toEqual([110]);
  });
});

describe("which symbols are priced", () => {
  it("takes recent levels with a number, open trades and what is already kept", () => {
    const calls = [
      { date: "2026-03-10", items: [{ instrument: "ES", levels: [{ price: 5000 }] }, { instrument: "GOLDTALK", levels: [{ price: "around the highs" }] }] },
      { date: "2026-01-01", items: [{ instrument: "OLD", levels: [{ price: 1 }] }] },
    ];
    expect(wantedSymbols(calls, [{ status: "open", instrument: "SOL" }, { status: "closed", instrument: "XRP" }], ["BTC", "BTC@1h"], "2026-03-12")).toEqual(["BTC", "ES", "SOL"]);
  });
});

describe("what the page may write", () => {
  it("is the reader's own choices, never a coach's words or a price", () => {
    expect(pageMayWrite("meta", "coachPrefs")).toBe(true);
    expect(pageMayWrite("videos", "abc")).toBe(true);
    expect(pageMayWrite("meta", "feed")).toBe(false);
    expect(pageMayWrite("calls", "2026-03-10__someone")).toBe(false);
    expect(pageMayWrite("candles", "BTC")).toBe(false);
  });
});

describe.skipIf(!DB)("the Call Sheet's two doors", () => {
  it("takes the task's writes by token, serves them back, and gives the page only its own", async () => {
    const { initSchema, callSheetStore } = await import("../server/storage");
    await initSchema();
    await callSheetStore.clear();
    process.env.CALL_SHEET_PRICES = "off";
    const express = (await import("express")).default;
    const { registerCallSheetPush, registerCallSheetRoutes } = await import("../server/call-sheet-api");
    const app = express();
    registerCallSheetPush(app);
    app.use(express.json({ limit: "5mb" }));
    app.use((req: any, _res, next) => {
      req.account = req.headers["x-owner"] ? { isOwner: true } : { isOwner: false };
      req.userId = 1;
      next();
    });
    registerCallSheetRoutes(app);
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    const TOKEN = "a-long-personal-token-for-the-test";
    const owner = { "Content-Type": "application/json", "x-owner": "1" };
    const push = (writes: unknown, token?: string) => fetch(`${base}/api/call-sheet/push`, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ writes }) });
    const pull = (q: string, token = TOKEN) => fetch(`${base}/api/call-sheet/pull?${q}`, { headers: { Authorization: `Bearer ${token}` } });
    const call = { date: "2026-03-10", source: "coach-a", headline: "Range day", items: [{ instrument: "ES", bias: "neutral", levels: [{ kind: "resistance", price: 5000 }] }] };
    try {
      delete process.env.CALL_SHEET_TOKEN;
      expect((await push([{ op: "set", collection: "calls", id: "x", data: {} }], "anything")).status).toBe(404);
      process.env.CALL_SHEET_TOKEN = TOKEN;
      expect((await push([{ op: "set", collection: "calls", id: "x", data: {} }], "wrong")).status).toBe(401);
      expect((await push([{ op: "set", collection: "calls", id: "x", data: {} }])).status).toBe(401);
      expect((await pull("collection=calls", "wrong")).status).toBe(401);
      expect((await push([{ op: "set", collection: "elsewhere", id: "x", data: {} }], TOKEN)).status).toBe(400);
      expect((await push([{ op: "set", collection: "calls", id: "bad id/with slash", data: {} }], TOKEN)).status).toBe(400);

      const ok = await push(
        [
          { op: "set", collection: "calls", id: "2026-03-10__coach-a", data: call },
          { op: "set", collection: "meta", id: "feed", data: { items: [{ t: "one" }], lastRunAt: 1 } },
          { op: "set", collection: "trades", id: "t1", data: { source: "coach-a", instrument: "SOL", status: "open", entry: 100 } },
        ],
        TOKEN,
      );
      expect(ok.status).toBe(200);
      expect((await ok.json()).written.map((w: any) => w.version)).toEqual([1, 1, 1]);

      // The documents that hold code take a token of their own; the everyday one is refused, whatever it sends beside them.
      const CODE = "another-long-token-for-the-code";
      const pinegen = { op: "set", collection: "meta", id: "pinegen", data: { big: "working document" } };
      expect((await push([pinegen], CODE)).status).toBe(401);
      process.env.CALL_SHEET_CODE_TOKEN = TOKEN;
      expect((await push([pinegen], TOKEN)).status).toBe(403);
      process.env.CALL_SHEET_CODE_TOKEN = CODE;
      for (const id of ["pinegen", "pinepost", "pinepatch", "tools", "addon"])
        for (const op of ["set", "update", "delete"])
          expect((await push([{ op: "set", collection: "meta", id: "feed", data: { lastRunAt: 9 } }, { op, collection: "meta", id, data: {} }], TOKEN)).status, `${op} ${id}`).toBe(403);
      expect((await (await pull("collection=meta&id=feed")).json()).version).toBe(1);
      expect((await push([pinegen], CODE)).status).toBe(200);

      // An update merges top-level fields and drops the ones sent as null.
      await push([{ op: "update", collection: "meta", id: "feed", data: { lastRunAt: 2, lastChangeAt: 2, items: null } }], TOKEN);
      const feed = await (await pull("collection=meta&id=feed")).json();
      expect(feed).toMatchObject({ version: 2, data: { lastRunAt: 2, lastChangeAt: 2 } });
      expect(feed.data.items).toBeUndefined();
      expect((await pull("collection=meta&id=nothing")).status).toBe(404);
      expect((await (await pull("collection=calls")).json()).docs).toHaveLength(1);
      expect((await (await pull("collection=calls&since=2999-01-01T00:00:00.000Z")).json()).docs).toHaveLength(0);
      expect((await (await pull("collection=meta&ids=1")).json()).docs.map((d: any) => d.id).sort()).toEqual(["feed", "pinegen"]);

      {
        // A position's value moves with its price every five minutes and no page shows it: the page's copy stays good.
        const page = (tag?: string) => fetch(`${base}/api/call-sheet`, { headers: { ...owner, ...(tag ? { "If-None-Match": tag } : {}) } });
        const wallet = (data: object) => push([{ op: "update", collection: "trades", id: "t1", data }], TOKEN);
        await wallet({ unrealizedUsd: 10, positionUsd: 1000 });
        const seen = await page();
        expect((await seen.json()).trades[0]).toEqual({ id: "t1", source: "coach-a", instrument: "SOL", status: "open", entry: 100 });
        await wallet({ unrealizedUsd: 25, positionUsd: 1015 });
        expect((await page(seen.headers.get("etag")!)).status).toBe(304);
        // It is still kept for the tasks, and anything the page does show is a new sheet.
        expect((await (await pull("collection=trades&id=t1")).json()).data).toMatchObject({ unrealizedUsd: 25, positionUsd: 1015 });
        await wallet({ unrealizedUsd: 30, sizeUsd: 2000 });
        const next = await page(seen.headers.get("etag")!);
        expect([next.status, (await next.json()).trades[0].sizeUsd]).toEqual([200, 2000]);
        await wallet({ unrealizedUsd: null, positionUsd: null, sizeUsd: null });
      }

      // What the reading left undone, for the task alone, until it is settled.
      const gaps = (token = TOKEN) => fetch(`${base}/api/call-sheet/gaps`, { headers: { Authorization: `Bearer ${token}` } });
      expect((await gaps("wrong")).status).toBe(401);
      const bare = { source: "coach-a", instrument: "SOL", status: "open", side: "long", entry: 100, date: new Date().toISOString().slice(0, 10) };
      await push([{ op: "set", collection: "trades", id: "t2", data: bare }], TOKEN);
      expect((await (await gaps()).json()).gaps).toEqual([
        { key: "trade:t1", kind: "trade", source: "coach-a", what: "SOL open: no side, no stop" },
        { key: "trade:t2", kind: "trade", source: "coach-a", what: "SOL long open: no stop" },
      ]);
      await push([{ op: "update", collection: "meta", id: "gapsDone", data: { "trade:t1": "a test", "trade:t2": "he gave none" } }], TOKEN);
      expect((await (await gaps()).json()).gaps).toEqual([]);
      await push([{ op: "delete", collection: "trades", id: "t2" }, { op: "delete", collection: "meta", id: "gapsDone" }], TOKEN);

      // The page: the owner's alone, and without the indicator's working document.
      expect((await fetch(`${base}/api/call-sheet`)).status).toBe(404);
      const first = await fetch(`${base}/api/call-sheet`, { headers: owner });
      const page = await first.json();
      expect(page.calls[0]).toMatchObject({ id: "2026-03-10__coach-a", headline: "Range day" });
      // Unchanged since: answered with a 304 and nothing sent.
      const tag = first.headers.get("etag")!;
      expect(tag).toBeTruthy();
      expect((await fetch(`${base}/api/call-sheet`, { headers: { ...owner, "If-None-Match": tag } })).status).toBe(304);
      // The same sheet to a page that takes brotli and to one that does not, and the new one after a write.
      const sheetAs = async (encoding: string) => {
        const r = await fetch(`${base}/api/call-sheet`, { headers: { ...owner, "Accept-Encoding": encoding } });
        return { encoding: r.headers.get("content-encoding"), body: await r.json() };
      };
      expect(await sheetAs("br")).toEqual({ encoding: "br", body: page });
      expect(await sheetAs("identity")).toEqual({ encoding: null, body: page });
      await push([{ op: "update", collection: "trades", id: "t1", data: { entry: 101 } }], TOKEN);
      expect((await sheetAs("br")).body.trades[0].entry).toBe(101);
      expect(page.trades[0]).toMatchObject({ id: "t1", instrument: "SOL" });
      expect(Object.keys(page.meta)).toEqual(["feed"]);
      expect(page.tokenSet).toBe(true);

      const put = (c: string, id: string, body: unknown) => fetch(`${base}/api/call-sheet/docs/${c}/${id}`, { method: "PUT", headers: owner, body: JSON.stringify(body) });
      expect((await put("meta", "coachPrefs", { data: { tiers: { "coach-a": "core" } } })).status).toBe(200);
      const saved = await put("trades", "t1", { data: { status: "closed" }, merge: true });
      expect(saved.status).toBe(200);
      // The save says which state of the sheet it made, and the old tag no longer matches.
      expect((await saved.json()).gen).toEqual(expect.any(Number));
      const after = await fetch(`${base}/api/call-sheet`, { headers: { ...owner, "If-None-Match": tag } });
      expect(after.status).toBe(200);
      expect((await after.json()).trades[0]).toMatchObject({ id: "t1", status: "closed" });
      expect((await (await pull("collection=trades&id=t1")).json()).data).toMatchObject({ status: "closed", instrument: "SOL" });
      expect((await put("calls", "2026-03-10__coach-a", { data: { headline: "mine" } })).status).toBe(400);
      expect((await put("meta", "feed", { data: {} })).status).toBe(400);

      await push([{ op: "delete", collection: "trades", id: "t1" }], TOKEN);
      expect((await pull("collection=trades&id=t1")).status).toBe(404);

      // The history, brought over in one piece.
      const imp = await fetch(`${base}/api/call-sheet/import`, { method: "POST", headers: owner, body: JSON.stringify({ replace: true, collections: { calls: { "2026-03-09__coach-b": { ...call, date: "2026-03-09", source: "coach-b" } }, candles: { ES: { instrument: "ES", tf: 900, t: [1], c: [5000] } } } }) });
      // Nothing is emptied: the call written before is still there beside the imported one.
      expect(await imp.json()).toMatchObject({ imported: { calls: 2, candles: 1 } });
      // Run again with a newer export: same ids, no duplicates; the reader's choices made here are merged, not replaced.
      await put("meta", "coachPrefs", { data: { roles: { daily: ["coach-a"] } }, merge: true });
      const again = await fetch(`${base}/api/call-sheet/import`, { method: "POST", headers: owner, body: JSON.stringify({ collections: { calls: { "2026-03-09__coach-b": { ...call, date: "2026-03-09", source: "coach-b", headline: "newer" } }, meta: { coachPrefs: { tiers: { "coach-b": "t1" } } } } }) });
      expect((await again.json()).imported).toMatchObject({ calls: 2 });
      expect((await (await pull("collection=calls&id=2026-03-09__coach-b")).json()).data.headline).toBe("newer");
      expect((await (await pull("collection=meta&id=coachPrefs")).json()).data).toMatchObject({ tiers: { "coach-b": "t1" }, roles: { daily: ["coach-a"] } });
      // The owner's own import may carry the documents that hold code.
      expect((await fetch(`${base}/api/call-sheet/import`, { method: "POST", headers: owner, body: JSON.stringify({ collections: { meta: { pinegen: { big: "imported" } } } }) })).status).toBe(200);
      expect((await fetch(`${base}/api/call-sheet/import`, { method: "POST", headers: owner, body: JSON.stringify({ collections: { nope: { a: {} } } }) })).status).toBe(400);
      const candles = await (await fetch(`${base}/api/call-sheet/candles`, { headers: owner })).json();
      expect(candles.candles.ES.c).toEqual([5000]);
    } finally {
      delete process.env.CALL_SHEET_TOKEN;
      delete process.env.CALL_SHEET_CODE_TOKEN;
      delete process.env.CALL_SHEET_PRICES;
      await callSheetStore.clear();
      await new Promise((r) => server.close(r));
    }
  }, 60_000);

  it("sends the sheet again only when something on it changed", async () => {
    const { initSchema, callSheetGen, callSheetStore } = await import("../server/storage");
    const { refreshCallSheetPrices } = await import("../server/call-sheet-prices");
    const { applyCallWrites, registerCallSheetRoutes } = await import("../server/call-sheet-api");
    await initSchema();
    await callSheetStore.clear();
    const app = (await import("express")).default();
    app.use((req: any, _res, next) => {
      req.account = { isOwner: true };
      next();
    });
    registerCallSheetRoutes(app);
    const server = app.listen(0);
    const read = (path = "", tag = "") => fetch(`http://127.0.0.1:${(server.address() as any).port}/api/call-sheet${path}`, { headers: { "If-None-Match": tag } });
    try {
      // Nothing here has a price to read, so the price run asks no venue.
      await applyCallWrites([{ op: "set", collection: "videos", id: "v1", data: { title: "One" } }]);
      const tag = (await read()).headers.get("etag")!;
      const status = async () => (await read("", tag)).status;
      expect(await status()).toBe(304);
      const at = "2026-03-10T12:00:00.000Z";
      await refreshCallSheetPrices(Date.parse(at));
      expect((await (await read("/candles")).json()).prices).toMatchObject({ at });
      expect(await status()).toBe(304);
      // A document the page is not given.
      await applyCallWrites([{ op: "set", collection: "meta", id: "pinegen", data: { big: "working document" } }], undefined, true);
      expect(await status()).toBe(304);
      // Another server's numbering, as after a restart.
      callSheetGen.docs += 1_000_000;
      expect(await status()).toBe(304);
      // What stands beside the documents counts too.
      process.env.CALL_SHEET_TOKEN = "a-long-personal-token-for-the-test";
      expect(await status()).toBe(200);
      delete process.env.CALL_SHEET_TOKEN;
      await applyCallWrites([{ op: "set", collection: "videos", id: "v1", data: { title: "Two" } }]);
      const now = await read("", tag);
      expect(now.status).toBe(200);
      expect((await now.json()).videos).toEqual([{ id: "v1", title: "Two" }]);
      // Every kind of document the page is given, come, changed by one letter and gone: never answered as the same.
      let last = now.headers.get("etag")!;
      const moved = async (what: string, write: any) => {
        await applyCallWrites([write]);
        const r = await read("", last);
        expect(r.status, what).toBe(200);
        last = r.headers.get("etag")!;
        expect((await read("", last)).status, `after ${what}`).toBe(304);
        return r.json();
      };
      const empty = (await (await read()).json()) as Record<string, any>;
      for (const collection of ["calls", "days", "trades", "videos", "meta"]) {
        const id = "2026-03-10__one";
        const text = async (data: object) => JSON.stringify((await moved(`${collection} written`, { op: "set", collection, id, data }))[collection]);
        expect(await text({ note: "a" })).toContain('"note":"a"');
        expect(await text({ note: "b" })).toContain('"note":"b"');
        expect((await moved(`${collection} deleted`, { op: "delete", collection, id }))[collection]).toEqual(empty[collection]);
      }
      // Of the copy's own document the page is given only when it last ran.
      expect((await moved("the copy ran", { op: "set", collection: "meta", id: "artifactSync", data: { lastRunAt: at } })).copy.lastRunAt).toBe(at);
    } finally {
      delete process.env.CALL_SHEET_TOKEN;
      await callSheetStore.clear();
      await new Promise((r) => server.close(r));
    }
  }, 60_000);
});
