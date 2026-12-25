import { beforeEach, describe, expect, it, vi } from "vitest";

/** Which futures host is asked, and whose failure is reported, when the main one does not answer. */
let main: (() => Response)[] = [];
/** The spot book's two hosts, the main one and the mirror that answers where it is blocked. */
let spotMain: (() => Response)[] = [];
let mirror: (() => Response)[] = [];
let mainCalls = 0;
let asked: string[] = [];
vi.mock("undici", async (orig) => ({
  ...(await orig<typeof import("undici")>()),
  fetch: async (url: string) => {
    asked.push(url);
    const host = new URL(url).hostname;
    if (host === "api.binance.com") return (spotMain.shift() ?? (() => new Response("")))();
    if (host === "data-api.binance.vision") return (mirror.shift() ?? (() => new Response("")))();
    if (host !== "fapi.binance.com") return new Response("");
    mainCalls++;
    return main.shift()!();
  },
}));
const failing = (code: string) => (): Response => {
  throw Object.assign(new TypeError("fetch failed"), { cause: { code } });
};
const dropped = failing("ECONNRESET");
const said = (status: number, msg: string) => () => new Response(JSON.stringify({ msg }), { status });

describe("the futures book's hosts", () => {
  let feed: typeof import("../server/binance");
  beforeEach(async () => {
    vi.stubEnv("BINANCE_FUTURES_BASE", "");
    vi.stubEnv("BINANCE_ARCHIVE_BASE", "");
    vi.stubEnv("BINANCE_BASE", "");
    spotMain = [];
    mirror = [];
    vi.resetModules();
    feed = await import("../server/binance");
    mainCalls = 0;
    asked = [];
  });
  const read = () => feed.readCandles({ symbol: "BTCUSDT", market: "futures" }, "1h", Date.now() - 7_200_000, Date.now(), 10);

  it("asks the main host once more when its connection dropped and the spares answered with nothing", async () => {
    const t = Date.now() - 3_600_000;
    main = [dropped, () => new Response(JSON.stringify([[t, "1", "2", "0.5", "1.5", "9"]]))];
    expect((await read()).candles.map((k) => k.c)).toEqual([1.5]);
    expect(mainCalls).toBe(2);
  });
  it("reports what the main host said, not a spare host's empty body, and does not ask a refusal again", async () => {
    main = [() => new Response("{}", { status: 503 })];
    await expect(read()).rejects.toThrow(/fapi\.binance\.com → HTTP 503/);
    expect(mainCalls).toBe(1);
  });
  it("passes on what Binance said was wrong with the question", async () => {
    main = [() => new Response(JSON.stringify({ code: -1121, msg: "Invalid symbol." }), { status: 400 })];
    await expect(read()).rejects.toThrow(/HTTP 400 on \/fapi\/v1\/klines — Invalid symbol\./);
  });
  it("asks for the spot list without its permission lists, which are most of its size", async () => {
    main = [() => new Response(JSON.stringify({ symbols: [{ symbol: "BTCUSDT", baseAsset: "BTC", quoteAsset: "USDT", status: "TRADING", contractType: "PERPETUAL" }] }))];
    await feed.fetchCatalogue();
    const spot = asked.filter((u) => u.includes("/api/v3/exchangeInfo"));
    expect(spot.length).toBeGreaterThan(0);
    expect(spot.every((u) => new URL(u).searchParams.get("showPermissionSets") === "false")).toBe(true);
  });
  it("does not ask again after a connection that timed out", async () => {
    main = [failing("UND_ERR_CONNECT_TIMEOUT")];
    await expect(read()).rejects.toThrow(/fetch failed/);
    expect(mainCalls).toBe(1);
  });
  it("still says geo-block when the spares have nothing to say", async () => {
    main = [said(451, "restricted")];
    await expect(read()).rejects.toThrow(/fapi\.binance\.com → HTTP 451/);
  });
  it("reports the spot mirror's reason, not the main host's geo-block, also once that is remembered", async () => {
    spotMain = [said(451, "restricted")];
    mirror = [said(400, "Invalid symbol."), said(400, "Invalid symbol.")];
    for (let i = 0; i < 2; i++) await expect(feed.spotGet("/api/v3/klines?symbol=X")).rejects.toThrow(/data-api\.binance\.vision → HTTP 400 .*Invalid symbol/);
  });
  it("asks the spot mirror again when its connection dropped behind a geo-block", async () => {
    spotMain = [said(451, "restricted")];
    mirror = [dropped, () => new Response("[1]")];
    expect(await feed.spotGet("/api/v3/klines?symbol=X")).toEqual([1]);
  });
});
