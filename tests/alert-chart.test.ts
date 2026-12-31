import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chartPath, marketAsked } from "../shared/chart-link";
import { newsOf } from "../shared/ownit-follow";

/** A message about a market carries a link to its chart at once, and the picture a moment later in the same message. */
describe("the address of a chart", () => {
  it("comes back as the market it names, whose prices with it", () => {
    for (const [coin, feed, path] of [["xyz:ANT", "hyperliquid", "/terminal/xyz:ANT@hyperliquid"], ["BTCUSDT", "binance", "/terminal/BTCUSDT@binance"], ["ES", "sheet", "/terminal/ES@sheet"], ["@107", "hyperliquid", "/terminal/@107@hyperliquid"]] as const) {
      expect(chartPath(coin, feed)).toBe(path);
      expect(marketAsked(decodeURIComponent(path.slice("/terminal/".length)))).toEqual({ symbol: coin.toUpperCase(), exact: true });
    }
    expect(chartPath("a/b?c#d")).toBe("/terminal/a%2Fb%3Fc%23d@hyperliquid");
  });
  it("leaves the plain addresses as they were", () => {
    expect(marketAsked("btc")).toEqual({ symbol: "BTC", exact: false });
    expect(marketAsked("xyz:ANT")).toEqual({ symbol: "XYZ:ANT", exact: false });
  });
});

describe("a message about a market", () => {
  const calls: { method: string; body: any }[] = [];
  const asked: unknown[][] = [];
  let candles: { t: number; o: number; h: number; l: number; c: number }[] | null = null;
  let refuseUrl = false;
  let tg: typeof import("../server/telegram");
  let chart: typeof import("../server/alert-chart");
  const errors = vi.fn();
  beforeEach(async () => {
    calls.length = asked.length = 0;
    refuseUrl = false;
    candles = Array.from({ length: 140 }, (_, i) => ({ t: Date.now() - (140 - i) * 900_000, o: 100, h: 103, l: 99, c: 101 }));
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "test-token");
    vi.stubEnv("TELEGRAM_CHAT_ID", "7");
    vi.stubEnv("PUBLIC_URL", "");
    vi.stubEnv("RENDER_EXTERNAL_URL", "https://edgeline.test");
    vi.resetModules();
    errors.mockClear();
    vi.spyOn(console, "error").mockImplementation(errors);
    vi.doMock("undici", async (orig) => ({
      ...(await orig<typeof import("undici")>()),
      fetch: async (url: string, init: any) => {
        const body = typeof init.body === "string" ? JSON.parse(init.body) : Object.fromEntries(init.body.entries());
        calls.push({ method: url.split("/").pop()!, body });
        if (refuseUrl && JSON.stringify(body.reply_markup ?? "").includes("url")) return new Response("{}", { status: 400 });
        return new Response(JSON.stringify({ ok: true, result: { message_id: 55 } }));
      },
    }));
    vi.doMock("../server/hl-trade", () => ({ hlMarket: async (coin: string) => ({ coin }) }));
    vi.doMock("../server/hyperliquid", async (orig) => ({
      ...(await orig<typeof import("../server/hyperliquid")>()),
      readHlCandles: async (...a: unknown[]) => {
        asked.push(a);
        if (!candles) throw new Error("down");
        return { candles };
      },
    }));
    tg = await import("../server/telegram");
    chart = await import("../server/alert-chart");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    for (const m of ["undici", "../server/hl-trade", "../server/hyperliquid"]) vi.doUnmock(m);
    vi.resetModules();
  });
  const settled = (n: number) => vi.waitFor(() => expect(calls.length).toBe(n));
  const link = [[{ text: "Open chart", url: "https://edgeline.test/#/terminal/xyz:ANT@hyperliquid" }]];

  it("has the link at once and the picture after, with the same words and link", async () => {
    expect(await tg.sendTelegram("ANT up to 155", { chart: { coin: "xyz:ANT", draw: () => ({ lines: [{ price: 155, color: "#ffffff", label: "new high" }], now: 155.1 }) } })).toBe(true);
    expect(calls[0]).toMatchObject({ method: "sendMessage", body: { text: "ANT up to 155", reply_markup: { inline_keyboard: link } } });
    await settled(2);
    expect(calls[1].method).toBe("editMessageMedia");
    expect(calls[1].body.message_id).toBe("55");
    expect(JSON.parse(calls[1].body.media)).toMatchObject({ type: "photo", caption: "ANT up to 155" });
    expect(JSON.parse(calls[1].body.reply_markup)).toEqual({ inline_keyboard: link });
    expect(calls[1].body.photo.size).toBeGreaterThan(1000);
    // Behind what trades wait for.
    expect(asked[0][5]).toBe("chart");
  });
  it("stands as words with the link when there is no picture to be had", async () => {
    const send = (text: string, draw?: () => never) => tg.sendTelegram(text, { chart: { coin: "xyz:ANT", draw } });
    candles = null;
    expect(await send("a")).toBe(true);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    candles = [];
    expect(await send("b")).toBe(true);
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    expect(await send("c", () => { throw new Error("bad drawing"); })).toBe(true);
    // Longer than Telegram takes under a picture: never cut for it.
    candles = [{ t: Date.now(), o: 1, h: 1, l: 1, c: 1 }];
    expect(await send("d".repeat(1025))).toBe(true);
    await vi.waitFor(() => expect(errors).toHaveBeenCalledTimes(2));
    expect(calls.map((c) => c.method)).toEqual(Array(4).fill("sendMessage"));
  });
  it("goes out without the link when Telegram will not have it, its other buttons kept", async () => {
    refuseUrl = true;
    const own = [[{ text: "x", callback_data: "pp" }]];
    expect(await tg.sendTelegram("no stop", { buttons: own, chart: { coin: "BTC" } })).toBe(true);
    expect(calls.slice(0, 2).map((c) => c.body.reply_markup.inline_keyboard.length)).toEqual([2, 1]);
    await settled(3);
    expect(JSON.parse(calls[2].body.reply_markup)).toEqual({ inline_keyboard: own });
  });
  it("offers a link only to a public address", () => {
    const row = () => chart.chartRow({ coin: "BTC" });
    expect(row()[0][0].url).toBe("https://edgeline.test/#/terminal/BTC@hyperliquid");
    vi.stubEnv("PUBLIC_URL", "https://own.example.com/");
    expect(row()[0][0].url).toBe("https://own.example.com/#/terminal/BTC@hyperliquid");
    vi.stubEnv("RENDER_EXTERNAL_URL", "");
    for (const bad of ["", "http://own.example.com", "https://localhost:5000", "own.example.com"]) {
      vi.stubEnv("PUBLIC_URL", bad);
      expect(row()).toEqual([]);
    }
  });
  it("reaches back to where the matter began", () => {
    const now = Date.now();
    const H = 3_600_000;
    expect([null, now - 10 * H, now - 30 * H, now - 200 * H, now - 9000 * H].map((s) => chart.tfSince(s, now))).toEqual(["15m", "15m", "1h", "4h", "4h"]);
  });
  it("charts a journal trade on the market its prices are from, and none it cannot chart", () => {
    const t = { symbol: "ANT", direction: "long", entryPrice: 10, initialStop: 9, entryTime: new Date().toISOString() };
    expect(tg.journalChart({ ...t, pricePair: "hyperliquid:xyz:ANT" })).toMatchObject({ coin: "xyz:ANT", feed: "hyperliquid" });
    expect(tg.journalChart({ ...t, pricePair: "binance:BTCUSDT:futures" })).toMatchObject({ coin: "BTCUSDT", feed: "binance" });
    expect(tg.journalChart({ ...t, pricePair: "binance:BTCUSDT:spot" })).toBeUndefined();
    expect(tg.journalChart(t)).toBeUndefined();
    // Hyperliquid's main book: no pair written down, the tracker's note or the order's own id says it.
    expect(tg.journalChart({ ...t, terminal: JSON.stringify({ venue: "hyperliquid", env: "live", account: "A", symbol: "BTC", positionSide: "LONG" }) })).toMatchObject({ coin: "BTC", feed: "hyperliquid" });
    expect(tg.journalChart({ ...t, externalId: "hl-order:A:12" })).toMatchObject({ coin: "ANT", feed: "hyperliquid" });
    expect(tg.journalChart({ ...t, pricePair: "hyperliquid:xyz:ANT" })!.draw!().lines!.map((l) => l.label)).toEqual(["ENTRY", "STOP"]);
  });
});

it("finds the Ownit trade a piece of news is about: the latest of its name", () => {
  const t = (id: string, coin: string, long: boolean, at: number) => ({ id, coin, long, at });
  const doc = { trades: [t("old", "xyz:GOLD", true, 1), t("new", "xyz:GOLD", true, 2), t("short", "xyz:GOLD", false, 3)] } as never;
  expect(newsOf(doc, "GOLD long: the stop is not there")?.id).toBe("new");
  expect(newsOf(doc, "GOLD short: closed")?.id).toBe("short");
  expect(newsOf(doc, "switched off, too many errors")).toBeUndefined();
});
