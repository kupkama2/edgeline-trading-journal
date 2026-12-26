import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { crossingAlerts, feedAlerts, openedAlerts } from "@shared/call-sheet-alerts";
import { lastBarOf } from "@shared/candle-delta";
import { withLivePrice } from "@shared/call-sheet-live";
import type { CandleDoc } from "@shared/call-sheet";
import type { CallCtx, CoachTrade } from "@shared/call-sheet-view";

const NOW = Date.parse("2026-03-10T12:00:00Z");
const T0 = NOW / 1000 - 900 * 4;
/** Four bars ending at `px`, the earlier ones far from it on both sides. */
const doc = (px: number, src = "hyperliquid"): CandleDoc =>
  ({ instrument: "X", tf: 900, t: [T0, T0 + 900, T0 + 1800, T0 + 2700], o: [1, 500, 1, px], h: [2, 600, 2, px], l: [1, 400, 1, px], c: [1, 500, 1, px], updatedAt: T0 + 3600, fetchedAt: T0 + 3000, src }) as CandleDoc;

describe("each symbol's last bar alone", () => {
  it("keeps the last bar and every other field, and leaves alone what has no bars to cut", () => {
    const d = doc(94);
    expect(lastBarOf(d)).toEqual({ ...d, t: [T0 + 2700], o: [94], h: [94], l: [94], c: [94] });
    // The document it was cut from is not touched.
    expect(d.t).toHaveLength(4);
    const line = { instrument: "L", tf: 900, t: [1, 2, 3], c: [5, 6, 7], line: true, updatedAt: 3, fetchedAt: 3 } as CandleDoc;
    expect(lastBarOf(line)).toEqual({ ...line, t: [3], c: [7] });
    const one = { ...d, t: [5], o: [1], h: [1], l: [1], c: [1] };
    expect(lastBarOf(one)).toBe(one);
    const odd = { note: "no bars" } as unknown as CandleDoc;
    expect(lastBarOf(odd)).toBe(odd);
  });

  it("rings for exactly what every bar would: at rest, and with the price now laid over it", () => {
    const trades = [
      { id: "t1", source: "c", instrument: "AAA", side: "long", status: "open", entry: 100, stop: 95, target: 110 },
      { id: "t2", source: "c", instrument: "BBB", side: "short", status: "open", entry: 100, stop: 105, target: 90 },
      { id: "t3", source: "c", instrument: "CCC", side: "long", status: "planned", entry: 100 },
      { id: "t4", source: "c", instrument: "DDD", side: "long", status: "open", entry: 100, stop: 95, target: 110 },
    ] as CoachTrade[];
    const all: Record<string, CandleDoc> = { AAA: doc(94), BBB: doc(101), CCC: doc(99, "yahoo"), DDD: doc(100) };
    const last = Object.fromEntries(Object.entries(all).map(([k, d]) => [k, lastBarOf(d)]));
    const ctx = (candles: Record<string, CandleDoc>) =>
      ({ calls: [], trades, candles, sources: { c: { name: "C" } }, hidden: new Set(), tiers: {}, untracked: { trades: new Set(), coaches: new Set() }, now: NOW }) as unknown as CallCtx;
    const rings = (c: Record<string, CandleDoc>) => [...feedAlerts(null, ctx(c), new Set()), ...openedAlerts(ctx(c)), ...crossingAlerts(ctx(c))];
    expect(rings(last)).toEqual(rings(all));
    expect(crossingAlerts(ctx(last)).map((a) => a.key)).toEqual(["cross|t1|stop|95", "cross|t3|fill|100"]);
    // A tick inside the bar still forming, then one that opens the next bar: the price now is the same either way.
    for (const nowSec of [T0 + 2700 + 60, T0 + 3600 + 60]) {
      const live = (c: Record<string, CandleDoc>) => Object.fromEntries(Object.entries(c).map(([k, d]) => [k, d.src === "hyperliquid" ? withLivePrice(d, k === "BBB" ? 89 : 111, nowSec) : d]));
      expect(rings(live(last))).toEqual(rings(live(all)));
      expect(crossingAlerts(ctx(live(last))).map((a) => a.key)).toEqual(["cross|t1|target|110", "cross|t2|target|90", "cross|t3|fill|100", "cross|t4|target|110"]);
    }
  });

  it("is what the alerts ask for, and what the Today page waits with until its card is used", () => {
    const read = (f: string) => readFileSync(new URL(`../client/src/${f}`, import.meta.url), "utf8");
    expect(read("components/call-alerts.tsx")).toContain('useCallSheet("last")');
    expect(read("components/call-sheet/today-calls.tsx")).toContain('useCallSheet(bars ? "all" : "none")');
  });
});

describe.skipIf(!process.env.DATABASE_URL)("the last bars from the server", () => {
  const store = async () => (await import("../server/storage")).callSheetStore;
  const page = async () => {
    const express = (await import("express")).default;
    const { registerCallSheetRoutes } = await import("../server/call-sheet-api");
    const app = express();
    app.use((req: any, _res, next) => ((req.account = { isOwner: true }), next()));
    registerCallSheetRoutes(app);
    const server = app.listen(0);
    const url = `http://127.0.0.1:${(server.address() as any).port}/api/call-sheet/candles`;
    const ask = async (query = "?bars=last", tag?: string) => {
      const r = await fetch(url + query, { headers: tag ? { "if-none-match": tag } : {} });
      return { status: r.status, tag: r.headers.get("etag"), text: await r.text() };
    };
    // Compressed, as a browser asks for it; fetch unpacks it.
    const fetchText = async (query: string) => (await fetch(url + query, { headers: { "accept-encoding": "br" } })).text();
    return { ask, fetchText, close: () => server.close() };
  };

  beforeEach(async () => {
    const { initSchema } = await import("../server/storage");
    await initSchema();
    const s = await store();
    await s.clear();
    for (const [id, px] of [["AAA", 94], ["BBB", 101]] as const) await s.set("candles", id, JSON.stringify({ ...doc(px), instrument: id }), "2026-03-10T12:00:00.000Z");
    // Another timeframe of a symbol is not one of the page's candles.
    await s.set("candles", "AAA@1h", JSON.stringify(doc(7)), "2026-03-10T12:00:00.000Z");
  });

  it("answers with the last bar of every symbol, and never an old one after a write", async () => {
    const s = await store();
    const { ask, fetchText, close } = await page();
    try {
      const a = await ask();
      const all = JSON.parse((await ask("")).text) as { candles: Record<string, CandleDoc>; prices: unknown };
      expect(Object.keys(all.candles)).toEqual(["AAA", "BBB"]);
      expect(JSON.parse(a.text)).toEqual({ candles: { AAA: lastBarOf(all.candles.AAA), BBB: lastBarOf(all.candles.BBB) }, prices: all.prices });
      expect(a.text.length).toBeLessThan(JSON.stringify(all).length);
      // The two answers never pass for each other, by tag or by the compressed copy kept.
      expect((await ask("", a.tag!)).status).toBe(200);
      expect(await fetchText("?bars=last")).toBe(a.text);
      expect(JSON.parse(await fetchText(""))).toEqual(all);
      expect(await fetchText("?bars=last")).toBe(a.text);
      // The same state again is not sent again.
      expect((await ask("?bars=last", a.tag!)).status).toBe(304);
      // A price run moves the last bar and adds one: the next answer has it, under another tag.
      const next = doc(120);
      next.t.push(T0 + 3600);
      for (const k of ["o", "h", "l", "c"] as const) next[k]!.push(121);
      await s.set("candles", "AAA", JSON.stringify({ ...next, instrument: "AAA" }), "2026-03-10T12:15:00.000Z");
      const b = await ask("?bars=last", a.tag!);
      expect(b.status).toBe(200);
      expect(b.tag).not.toBe(a.tag);
      const got = JSON.parse(b.text).candles;
      expect(got.AAA).toMatchObject({ t: [T0 + 3600], c: [121], instrument: "AAA" });
      expect(got.BBB).toEqual(lastBarOf(all.candles.BBB));
      // A symbol taken away is gone from it.
      await s.remove("candles", "BBB");
      expect(Object.keys(JSON.parse((await ask()).text).candles)).toEqual(["AAA"]);
    } finally {
      close();
    }
  });
});
