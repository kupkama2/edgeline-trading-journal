import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PilotPos } from "../shared/pilot";
import type { CandleDoc } from "../shared/call-sheet";
import { callSheetStore, initSchema } from "../server/storage";
import { publicReplay, registerTourReplays, tourReplays } from "../server/tour-replays";

const now = Date.parse("2026-03-16T00:00:00Z");
const fill = now / 1000 - 6 * 86400;
const pos: PilotPos = {
  id: "tour-private-id", source: "private-name", instrument: "BTC", side: "long", tier: 1,
  state: "done", left: 0, filledAt: fill, closedAt: fill + 7 * 300, seenAt: fill - 600, checkedTo: fill + 7 * 300,
  entry: 10000, stop0: 9900, stop: 10000, target: 10200, exit: 10200, r: 1.923, how: "target",
  risk: 12345, qty: 123.45, realised: 24690, took: ["private-time"],
};
const updatedAt = new Date(pos.closedAt! * 1000).toISOString();
const trade = {
  id: pos.id, source: pos.source, instrument: "BTC", side: "long", status: "win", closedAt: updatedAt,
  text: "private-message", image: "https://private.invalid/image", own: { comment: "private-note" },
};
const source = { trade, updatedAt };
function candles(): CandleDoc {
  const t = Array.from({ length: 1210 }, (_, i) => fill + (i - 1200) * 300);
  const c = t.map((_, i) => 10000 + Math.sin(i / 10) * 25 + (i >= 1200 ? (i - 1200) * 25 : 0));
  return {
    instrument: "BTC", t, c, o: c.map(v => v - 4), h: c.map(v => v + 30), l: c.map(v => v - 30),
    tf: 300, updatedAt: fill + 3000, fetchedAt: fill + 4000, note: "private-feed",
  };
}

describe("public paper call projection", () => {
  it("only releases the approved fields, rounded to R, even for an annotated call", () => {
    const row = publicReplay(pos, source, candles(), now)!;
    expect(row).toEqual({
      symbol: "BTC", side: "long", inferred: false, chase: false, reason: "target",
      net: 1.92, target: 2, exit: 2,
      chart: { points: expect.any(Array), minutes: 5, entryIndex: 32, reads: expect.any(Array) },
    });
    expect(row.chart!.points).toHaveLength(40);
    for (const point of row.chart!.points) {
      expect(point).toHaveLength(4);
      expect(point.every(x => Math.abs(x) < 3 && Number.isInteger(x * 20))).toBe(true);
    }
    expect(row.chart!.reads.map(r => r.minutes)).toEqual([5, 15, 60]);
    for (const read of row.chart!.reads) {
      expect(Object.keys(read).sort()).toEqual(["levels", "minutes", "score"]);
      expect(read.levels).toHaveLength(3);
    }
    expect(JSON.stringify(row)).not.toMatch(/private|source|coach|text|image|2026|10000|10200|9900|12345|24690|https|17\d{8}/);
  });

  it.each(["ZEC", "ES", "NQ"])("leaves out %s, not on the public list", (instrument) => {
    expect(publicReplay({ ...pos, instrument }, { ...source, trade: { ...trade, instrument } }, null, now)).toBeNull();
    expect(publicReplay({ ...pos, instrument: "ETH" }, { ...source, trade: { ...trade, instrument: "ETH" } }, null, now)).not.toBeNull();
  });
  it("preserves price orientation for shorts, with the result in trade direction", () => {
    const short = { ...pos, side: "short", stop0: 10100, target: 9800, exit: 9800, tier: 2, chased: true } as const;
    expect(publicReplay(short, { ...source, trade: { ...trade, side: "short" } }, null, now))
      .toMatchObject({ side: "short", exit: -2, target: -2, net: 1.92, chart: null, inferred: true, chase: true });
  });

  it("requires both legs to be closed for 72 hours and rejects untrusted or non-coach records", () => {
    const cutoff = now / 1000 - 72 * 3600;
    expect(publicReplay({ ...pos, closedAt: cutoff }, source, null, now)).not.toBeNull();
    expect(publicReplay(pos, undefined, null, now)).toBeNull();
    for (const patch of [
      { state: "open" }, { state: "waiting" }, { left: 0.1 }, { id: "lv:private" }, { strategy: "limit" },
      { closedAt: cutoff + 1 }, { filledAt: 0 }, { filledAt: cutoff }, { stop0: 10000 }, { r: NaN },
      { instrument: "private-name" }, { how: "private" }, { source: "different" }, { side: "short" },
    ]) expect(publicReplay({ ...pos, ...patch } as PilotPos, source, null, now)).toBeNull();
    for (const patch of [
      { id: "other" }, { side: "short" }, { instrument: "ETH" }, { source: "other" }, { status: "open" },
      { status: "planned" }, { closedAt: new Date((cutoff + 1) * 1000).toISOString() }, { closedAt: "invalid" },
      { keptOpen: "win" }, { filledBy: "you" }, { manual: true }, { closedBy: "reader" },
      { own: { running: updatedAt } }, { own: { filledAt: updatedAt } }, { own: { entry: 10000 } },
    ]) expect(publicReplay(pos, { ...source, trade: { ...trade, ...patch } }, null, now)).toBeNull();
  });

  it("never uses the entry bar or future price action for Market Read", () => {
    const doc = candles();
    const before = publicReplay(pos, source, doc, now)!.chart!;
    doc.h![1200] += 500;
    doc.c[1200] += 400;
    const after = publicReplay(pos, source, doc, now)!.chart!;
    expect(after.points).not.toEqual(before.points);
    expect(after.reads).toEqual(before.reads);
  });

  it("keeps the result without inventing a chart when candles are stale, missing or broken", () => {
    const doc = candles();
    const gap = [ ...doc.t ];
    gap.splice(1202, 1);
    for (const patch of [
      { t: gap }, { instrument: "ETH" }, { tf: 900 }, { line: true }, { fetchedAt: pos.closedAt },
      { t: doc.t.slice(0, 1207) }, { h: [] }, { l: undefined },
    ]) expect(publicReplay(pos, source, { ...doc, ...patch }, now)).toMatchObject({ net: 1.92, chart: null });
    const long = publicReplay({ ...pos, filledAt: fill - 900 * 300 }, source, doc, now)!;
    expect(long.chart!.minutes).toBeGreaterThan(5);
    expect(long.chart!.points.length).toBeLessThanOrEqual(100);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("Pilot archive lookup", () => {
  it("joins by stored trade id, counts losses too and drops reopened trades", async () => {
    await initSchema();
    const keys = [["meta", "pilot"], ["candles", "BTC@5m"], ["trades", pos.id], ["trades", pos.id + "-loss"]];
    const saved = await Promise.all(keys.map(([kind, key]) => callSheetStore.get(kind, key, true)));
    try {
      const loss = { ...pos, id: pos.id + "-loss", how: "stop", r: -1.02, exit: 9900 };
      await callSheetStore.set("meta", "pilot", JSON.stringify({ positions: [pos, loss, { ...pos, id: "missing" }] }), updatedAt);
      await callSheetStore.set("candles", "BTC@5m", JSON.stringify(candles()), updatedAt);
      await callSheetStore.set("trades", pos.id, JSON.stringify(trade), updatedAt);
      await callSheetStore.set("trades", loss.id, JSON.stringify({ ...trade, id: undefined, status: "loss" }), updatedAt);
      const rows = await tourReplays(now);
      expect(rows.map(p => p.net)).toEqual([1.92, -1.02]);
      expect(rows[0].chart?.points).toHaveLength(40);
      await callSheetStore.set("trades", pos.id, JSON.stringify({ ...trade, status: "open" }), updatedAt);
      expect((await tourReplays(now)).map(p => p.net)).toEqual([-1.02]);
    } finally {
      for (const [i, [kind, key]] of keys.entries()) {
        const original = saved[i];
        if (original) await callSheetStore.set(kind, key, original.body, original.updatedAt);
        else await callSheetStore.remove(kind, key);
      }
    }
  });
});

describe("anonymous tour read", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("has no request selectors, ignores the Host header, shares one cached read and respects both switches", async () => {
    let enabled = true;
    const load = vi.fn(async () => [publicReplay(pos, source, null, now)!]);
    vi.stubEnv("TOUR_REPLAYS", "off");
    const app = express();
    registerTourReplays(app, () => enabled, load);
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/tour/replays.json";
      // Off when the owner says so, on by itself.
      vi.stubEnv("RENDER_EXTERNAL_HOSTNAME", "edgeline-sizb.onrender.com");
      expect((await fetch(url, { headers: { Host: "edgeline-sizb.onrender.com" } })).status).toBe(404);
      vi.stubEnv("TOUR_REPLAYS", undefined);
      expect((await fetch(url + "?id=other")).status).toBe(404);
      expect((await fetch(url, { method: "POST" })).status).toBe(404);
      expect(load).not.toHaveBeenCalled();
      const responses = await Promise.all([fetch(url), fetch(url, { headers: { Cookie: "example=private" } })]);
      for (const response of responses) {
        expect(response.headers.get("set-cookie")).toBeNull();
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.json()).toEqual({ examples: [publicReplay(pos, source, null, now)] });
      }
      expect(load).toHaveBeenCalledTimes(1);
      vi.stubEnv("TOUR_REPLAYS", "off");
      expect((await fetch(url)).status).toBe(404);
      vi.stubEnv("TOUR_REPLAYS", "on");
      enabled = false;
      expect((await fetch(url)).status).toBe(404);
    } finally {
      server.close();
    }
  });

  it("returns an empty collection on storage failure without forwarding details", async () => {
    vi.stubEnv("TOUR_REPLAYS", "on");
    const app = express();
    registerTourReplays(app, () => true, async () => { throw Error("private"); });
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/tour/replays.json";
      expect(await (await fetch(url)).json()).toEqual({ examples: [] });
    } finally {
      server.close();
    }
  });
});
