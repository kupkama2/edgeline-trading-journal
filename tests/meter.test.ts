import { describe, expect, it, beforeEach } from "vitest";
import { Response as UndiciResponse } from "undici";
import { kindOf, meterLine, meterReport, metered, noteEgress, registerCache, resetMeter, takeWindow } from "../server/meter";

describe("the meter", () => {
  beforeEach(() => resetMeter());

  it("counts a response's body as it is read, and leaves the response as it was", async () => {
    const body = JSON.stringify({ mids: { BTC: "100000.5" } });
    const res = metered("hl:allMids", new UndiciResponse(body, { status: 200, headers: { "content-type": "application/json" } }));
    expect(res.ok).toBe(true);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual({ mids: { BTC: "100000.5" } });
    const r = meterReport();
    expect(r.requests).toBe(1);
    expect(r.bytes).toBe(Buffer.byteLength(body));
    expect(r.kinds[0]).toMatchObject({ kind: "hl:allMids", requests: 1 });
  });

  it("keeps a refusal's status for the caller", async () => {
    const res = metered("binance:/fapi/v1/klines", new UndiciResponse("{}", { status: 451 }));
    expect(res.ok).toBe(false);
    expect(res.status).toBe(451);
  });

  it("counts a socket's frames as bytes without requests", () => {
    noteEgress("hl-ws:candle", 300, 0);
    noteEgress("hl-ws:candle", 200, 0);
    const r = meterReport();
    expect(r.requests).toBe(0);
    expect(r.bytes).toBe(500);
  });

  it("starts a new window each time the line is written, and keeps the running total", () => {
    noteEgress("hl:allMids", 25_000);
    const first = takeWindow();
    expect(first.bytes).toBe(25_000);
    noteEgress("hl:allMids", 25_000);
    expect(takeWindow().bytes).toBe(25_000);
    expect(meterReport().bytes).toBe(50_000);
  });

  it("writes one line with the biggest kinds, the memory and the caches", () => {
    registerCache("test-bars", () => 42);
    noteEgress("hl:candleSnapshot", 3 * 1024 * 1024);
    noteEgress("hl:allMids", 25_000);
    const line = meterLine(takeWindow());
    expect(line).toMatch(/^\[meter\] \d+m out 2 req 3\.0 MB \(hl:candleSnapshot 1\/3\.0MB, hl:allMids 1\/0\.0MB\)/);
    expect(line).toMatch(/mem rss \d+/);
    expect(line).toContain("test-bars 42");
  });

  it("names a URL by venue and path, never by its query", () => {
    expect(kindOf("binance", "https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&signature=abc")).toBe("binance:/fapi/v1/klines");
    expect(kindOf("binance", "not a url")).toBe("binance");
  });
});
