import express from "express";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { registerChartPage } from "../server/chart-page";
import { exportChart, importChart } from "../client/src/lib/chart-backup";
import { publicMarket } from "../client/src/lib/public-market";

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("the shared chart's prices", () => {
  it("asks this site for nothing: anything but markets and candles is answered here", async () => {
    const out = vi.fn(async () => answer([]));
    const { transport } = publicMarket(out);
    for (const url of ["/api/trades", "/api/terminal/rules", "/api/chart-state", "/api/call-sheet", "/api/user"]) expect((await transport(url)).status).toBe(404);
    expect((await transport("/api/terminal/candles?symbol=BTC&interval=1h&venue=hyperliquid", { method: "POST" })).status).toBe(404);
    expect((await transport("/api/terminal/candles?symbol=ES&interval=1h&venue=futures")).status).toBe(404);
    expect((await transport("/api/terminal/candles?symbol=BTC&interval=9x&venue=hyperliquid")).status).toBe(404);
    expect(out).not.toHaveBeenCalled();
  });

  it("reads Hyperliquid's bars, without cookies, and only those before the page asked for", async () => {
    const out = vi.fn(async (_u: string, _i?: RequestInit) => answer([{ t: 1000, o: "1", h: "3", l: "0.5", c: "2", v: "10" }, { t: 5000, o: "2", h: "2", l: "2", c: "2", v: "1" }]));
    const r = await publicMarket(out).transport("/api/terminal/candles?symbol=BTC&interval=1h&venue=hyperliquid&before=5000");
    expect((await r.json()).candles).toEqual([{ t: 1000, o: 1, h: 3, l: 0.5, c: 2, v: 10 }]);
    const [url, init] = out.mock.calls[0];
    expect(url).toBe("https://api.hyperliquid.xyz/info");
    expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
  });

  it("reads Binance's bars with the taker buys", async () => {
    const out = vi.fn(async (_u: string) => answer([[1000, "1", "3", "0.5", "2", "10", 1999, "0", 5, "6"]]));
    const r = await publicMarket(out).transport("/api/terminal/candles?symbol=SOLUSDT&interval=15m&venue=binance");
    expect((await r.json()).candles).toEqual([{ t: 1000, o: 1, h: 3, l: 0.5, c: 2, v: 10, tb: 6 }]);
    expect(out.mock.calls[0][0]).toBe("https://fapi.binance.com/fapi/v1/klines?symbol=SOLUSDT&interval=15m&limit=1000");
  });

  it("lists live markets, and leaves out a builder's book that does not answer", async () => {
    const out = async (_u: string, i?: RequestInit) => {
      const b = JSON.parse(String(i?.body));
      if (b.type === "perpDexs") return answer([null, { name: "xyz" }, { name: "dead" }]);
      if (b.dex === "dead") return answer({}, 500);
      return answer({ universe: b.dex ? [{ name: "xyz:GOLD" }] : [{ name: "BTC" }, { name: "OLD", isDelisted: true }] });
    };
    expect(await (await publicMarket(out).transport("/api/terminal/hl-symbols")).json()).toEqual(["BTC", "xyz:GOLD"]);
  });

  it("says so when the exchange asks for a pause", async () => {
    const r = await publicMarket(async () => answer({}, 429)).transport("/api/terminal/candles?symbol=BTC&interval=1h&venue=hyperliquid");
    expect(r.status).toBe(502);
    expect((await r.json()).message).toBe("The exchange asks for a pause.");
  });
});

/** A browser's storage, as far as the file needs it. */
function shelf(rows: Record<string, string> = {}) {
  const m = new Map(Object.entries(rows));
  return { m, get length() { return m.size; }, key: (i: number) => Array.from(m.keys())[i] ?? null, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe("the shared chart's file", () => {
  it("carries the chart's own entries and nothing else of the browser's", () => {
    const probe = shelf();
    importChart(JSON.stringify({ edgelineChart: 1, data: { x: "1" } }), probe);
    const prefix = Array.from(probe.m.keys())[0].slice(0, -1);
    const raw = exportChart(shelf({ [`${prefix}drawings.v1.BTC`]: "[1]", "other-site-key": "secret" }));
    expect(raw).not.toContain("secret");
    const to = shelf();
    expect(importChart(raw, to)).toBe(1);
    expect(to.m.get(`${prefix}drawings.v1.BTC`)).toBe("[1]");
  });
  it("refuses any other file and leaves out entries that are not text", () => {
    expect(importChart("not json", shelf())).toBeNull();
    expect(importChart('{"data":{"a":"1"}}', shelf())).toBeNull();
    expect(importChart(JSON.stringify({ edgelineChart: 1, data: { a: 1, "no spaces": "x", ok: "y" } }), shelf())).toBe(1);
  });
});

it("serves /chart to anyone, with no cookie", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chart-"));
  fs.writeFileSync(path.join(dir, "chart.html"), "<!doctype html><title>Chart</title>");
  const app = express();
  registerChartPage(app, dir);
  app.use((_q, r) => void r.status(401).end());
  const srv = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/chart`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<title>Chart</title>");
    expect(res.headers.get("set-cookie")).toBeNull();
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true });
  }
});
