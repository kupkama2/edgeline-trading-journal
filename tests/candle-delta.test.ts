import { describe, expect, it } from "vitest";
import { buildCandleDoc, type Bar, type CandleDoc } from "../shared/call-sheet";
import { WHOLE, changedFrom, changedSince, cutDoc, mergeCandles, noteChange, type CandleDelta, type Changes } from "../shared/candle-delta";

const T0 = 1_800_000_000;
const bar = (i: number, c = 100 + (i % 7)): Bar => ({ t: (T0 + i * 900) * 1000, o: c - 1, h: c + 2, l: c - 2, c });
const bars = (from: number, to: number, c?: number) => Array.from({ length: to - from }, (_, i) => bar(from + i, c));
const doc = (list: Bar[], prev: CandleDoc | null = null, src = "hyperliquid", now = 1) => buildCandleDoc("BTC", list, src, prev, now)!;
/** One document through a chain of writes: what a tab holding version `at` ends up with after the change since then. */
function through(versions: CandleDoc[], at = 0): { merged: CandleDoc; sent: number; from: number } {
  const log: Changes = [];
  versions.forEach((v, i) => i && noteChange(log, i, changedFrom(versions[i - 1], v)));
  const last = versions[versions.length - 1];
  const from = changedSince(log, at)!;
  const delta = JSON.parse(JSON.stringify({ gen: versions.length - 1, changed: { BTC: cutDoc(last, from) }, removed: [] })) as CandleDelta;
  return { merged: mergeCandles({ BTC: versions[at] }, delta)!.BTC, sent: delta.changed.BTC.doc.t.length, from };
}

describe("one symbol's candles, from what changed", () => {
  const a = doc(bars(0, 900));
  it("sends the last bars after a normal run, though an hour was read again", () => {
    const b = doc([...bars(895, 899), bar(899, 200), bar(900, 201)], a, "hyperliquid", 2);
    const r = through([a, b]);
    expect(r.merged).toEqual(b);
    expect(r.sent).toBe(2);
  });
  it("sends from a revised old bar on", () => {
    const b = doc([bar(400, 55), bar(900)], a, "hyperliquid", 2);
    const r = through([a, b]);
    expect(r.merged).toEqual(b);
    expect(r.from).toBe(T0 + 400 * 900);
  });
  it("drops the bars trimmed off the front", () => {
    const full = doc(bars(0, 961));
    const b = doc(bars(960, 970), full, "hyperliquid", 2);
    expect(b.t[0]).toBeGreaterThan(full.t[0]);
    const r = through([full, b]);
    expect(r.merged).toEqual(b);
    expect(r.sent).toBeLessThan(12);
  });
  it("sends the whole document when the source changed, and a field dropped is gone", () => {
    const b = doc(bars(700, 905, 90), a, "binance", 2);
    expect(through([a, b])).toMatchObject({ merged: b, sent: 205 });
    const c: CandleDoc = { ...b, fetchedAt: 9 };
    delete c.by;
    const r = through([b, c]);
    expect(r.sent).toBe(0);
    expect(r.merged).toEqual(c);
    expect("by" in r.merged).toBe(false);
  });
  it("covers bars taken off the end, a bar missing in the middle, closes only, and shapes it does not know", () => {
    const without = (d: CandleDoc, i: number): CandleDoc => ({ ...d, t: d.t.filter((_, j) => j !== i), o: d.o!.filter((_, j) => j !== i), h: d.h!.filter((_, j) => j !== i), l: d.l!.filter((_, j) => j !== i), c: d.c.filter((_, j) => j !== i) });
    for (const i of [0, 450, 899]) {
      expect(through([a, without(a, i)]).merged).toEqual(without(a, i));
      expect(through([without(a, i), a]).merged).toEqual(a);
    }
    const line: CandleDoc = { instrument: "BTC", tf: 900, t: a.t, c: a.c, line: true, updatedAt: 1, fetchedAt: 1 };
    expect(through([a, line])).toMatchObject({ merged: line, from: WHOLE });
    expect(through([line, { ...line, c: [...line.c.slice(0, -1), 7] }]).sent).toBe(1);
    const odd = { ...a, c: a.c.slice(5) };
    expect(through([a, odd, { ...odd, fetchedAt: 3 }], 1).merged).toEqual({ ...odd, fetchedAt: 3 });
  });
  it("is right from any version held, however many writes were missed, in a dozen numbers", () => {
    const versions = [doc(bars(0, 940))];
    // A pseudo-random history: bars added, old ones revised, the front trimmed, once another source.
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 1; i <= 60; i++) {
      const end = 940 + i;
      const list = bars(end - 1, end + 1, 100 + rnd(50));
      if (i % 9 === 0) list.push(bar(end - 1 - rnd(800), rnd(90) + 1));
      versions.push(doc(list, versions[i - 1], i < 30 ? "hyperliquid" : "binance", i));
    }
    for (let at = 0; at < 60; at++) expect(through(versions, at).merged).toEqual(versions[60]);
    const log: Changes = [];
    for (let i = 1; i <= 100; i++) noteChange(log, i, i);
    expect(log.length).toBeLessThanOrEqual(12);
    expect(changedSince(log, 0)).toBe(1);
    expect(changedSince(log, 99)).toBe(100);
    expect(changedSince(log, 100)).toBeNull();
  });
});

describe("the candles held, with a change laid over them", () => {
  const a = doc(bars(0, 100));
  const b = doc([bar(100)], a, "hyperliquid", 2);
  const delta = (changed: CandleDelta["changed"], removed: string[] = []): CandleDelta => ({ gen: 2, changed, removed });
  it("adds and removes symbols, and leaves the others the very objects they were", () => {
    const held = { AAA: a, ETH: a, SOL: a };
    const out = mergeCandles(held, delta({ BTC: { from: WHOLE, doc: b }, SOL: cutDoc(b, changedFrom(a, b)) }, ["AAA"]))!;
    expect(out).toEqual({ BTC: b, ETH: a, SOL: b });
    expect(Object.keys(out)).toEqual(["BTC", "ETH", "SOL"]);
    expect(out.ETH).toBe(held.ETH);
    expect(held.SOL).toBe(a);
  });
  it("says so when the change does not fit what is held", () => {
    const cut = cutDoc(b, changedFrom(a, b));
    expect(mergeCandles({}, delta({ BTC: cut }))).toBeNull();
    expect(mergeCandles({ BTC: doc(bars(0, 90)) }, delta({ BTC: cut }))).toBeNull();
    expect(mergeCandles({ BTC: { ...a, o: undefined } }, delta({ BTC: cut }))).toBeNull();
  });
});

describe.skipIf(!process.env.DATABASE_URL)("asking the server what changed in the candles", () => {
  it("brings a tab to exactly what the full answer says, whatever was written, and answers in full when it cannot tell", async () => {
    const { initSchema, callSheetStore, callSheetGen } = await import("../server/storage");
    await initSchema();
    await callSheetStore.clear();
    const express = (await import("express")).default;
    const { registerCallSheetRoutes, applyCallWrites } = await import("../server/call-sheet-api");
    const app = express();
    app.use((req: any, _res, next) => {
      req.account = { isOwner: true };
      next();
    });
    registerCallSheetRoutes(app);
    const server = app.listen(0);
    const url = `http://127.0.0.1:${(server.address() as any).port}/api/call-sheet/candles`;
    const put = (id: string, d: CandleDoc) => callSheetStore.set("candles", id, JSON.stringify(d), "2026-01-01T00:00:00.000Z");
    const full = async () => {
      const r = await fetch(url);
      return { body: await r.json(), tag: r.headers.get("etag")!, gen: Number(/"cc-(\d+)-/.exec(r.headers.get("etag")!)![1]) };
    };
    const since = async (gen: number) => (await fetch(`${url}?since=${gen}`)).json();
    // The page's own reading, over this server: in Node a path needs a host in front.
    const realFetch = globalThis.fetch;
    const asked: string[] = [];
    try {
      const docs: Record<string, CandleDoc> = {};
      for (const k of ["BTC", "ETH", "SOL"]) await put(k, (docs[k] = doc(bars(0, 961))));
      const first = await full();
      expect(first.gen).toBe(callSheetGen.candles);
      expect((await fetch(url, { headers: { "If-None-Match": first.tag } })).status).toBe(304);
      expect(Object.keys(first.body)).toEqual(["candles", "prices"]);

      globalThis.fetch = ((u: any, init?: any) => {
        if (typeof u !== "string" || !u.startsWith("/")) return realFetch(u, init);
        asked.push(u);
        return realFetch(new URL(u, url), init);
      }) as typeof fetch;
      const { readCandles } = await import("../client/src/lib/call-sheet");
      let tab = await readCandles(undefined);
      const sync = async (whole = false) => {
        asked.length = 0;
        const next = await readCandles(tab);
        const now = await full();
        expect(next.candles).toEqual(now.body.candles);
        expect(next.gen).toBe(now.gen);
        expect(asked).toEqual([`/api/call-sheet/candles?since=${tab.gen}`]);
        expect("changed" in (await since(tab.gen!))).toBe(!whole);
        const before = tab;
        tab = next;
        return before;
      };

      // Nothing new, then a normal run on one symbol: the others keep their objects.
      await sync();
      await put("BTC", (docs.BTC = doc([bar(960, 5), bar(961, 6)], docs.BTC)));
      expect(JSON.stringify(await since(tab.gen!)).length).toBeLessThan(600);
      const before = await sync();
      expect(tab.candles.ETH).toBe(before.candles.ETH);
      expect(tab.candles.BTC.c.slice(-2)).toEqual([5, 6]);
      // Two runs missed, one of them revising an old bar, the other a change of source.
      await put("BTC", (docs.BTC = doc([bar(300, 9)], docs.BTC)));
      await put("BTC", (docs.BTC = doc([bar(962, 8)], docs.BTC)));
      await put("ETH", (docs.ETH = doc(bars(500, 962, 70), docs.ETH, "binance")));
      await sync();
      // Pushed by a task: one added, one deleted, one deleted and back; another timeframe is nobody's business here.
      await applyCallWrites([
        { op: "set", collection: "candles", id: "ADA", data: doc(bars(0, 5)) as any },
        { op: "delete", collection: "candles", id: "SOL" },
        { op: "delete", collection: "candles", id: "ETH" },
        { op: "set", collection: "candles", id: "ETH", data: doc(bars(0, 30, 3)) as any },
        { op: "set", collection: "candles", id: "BTC@1h", data: doc(bars(0, 5)) as any },
      ]);
      await sync();
      expect(Object.keys(tab.candles)).toEqual(["ADA", "BTC", "ETH"]);

      // A write in the middle of a build: what is labelled the older number may hold the newer bars, and the next answer still fits.
      const get = callSheetStore.get;
      const during = async (write: () => Promise<unknown>) => {
        let once = false;
        callSheetStore.get = async (c, id) => {
          const got = await get.call(callSheetStore, c, id);
          if (c === "candles" && !once) {
            once = true;
            await write();
          }
          return got;
        };
        try {
          tab = await readCandles(tab);
        } finally {
          callSheetStore.get = get;
        }
        await sync();
      };
      await put("ADA", (docs.ADA = doc([bar(5, 1)], doc(bars(0, 5)))));
      await during(async () => {
        await put("ADA", (docs.ADA = doc([bar(2, 44), bar(6, 2)], docs.ADA)));
        await put("BTC", (docs.BTC = doc([bar(963, 3)], docs.BTC)));
      });
      tab = { candles: {}, prices: null };
      await during(() => put("ETH", doc([bar(31, 4)], doc(bars(0, 30, 3)))));

      // What was never read here cannot be compared, a number from another process or a far too large change: all of it.
      const wide = tab;
      for (const gen of [1, callSheetGen.candles + 1]) {
        const answer = await since(gen);
        expect(answer).toEqual((await full()).body);
        tab = { ...wide, gen };
        await sync(true);
      }
      const old = doc(bars(0, 961));
      for (let i = 0; i < 32; i++) await put(`X${i}`, old);
      await sync(true);

      // What the tab holds does not fit: it asks once more, for everything.
      await put("BTC", doc([bar(964, 3)], docs.BTC));
      asked.length = 0;
      const mended = await readCandles({ ...tab, candles: { ...tab.candles, BTC: doc(bars(0, 3)) } });
      expect(mended.candles).toEqual((await full()).body.candles);
      expect(asked).toEqual([`/api/call-sheet/candles?since=${tab.gen}`, "/api/call-sheet/candles"]);

      // An emptied store is not something a tab can be brought to by changes.
      await callSheetStore.clear();
      await sync(true);
    } finally {
      globalThis.fetch = realFetch;
      await callSheetStore.clear();
      await new Promise((r) => server.close(r));
    }
  }, 60_000);
});
