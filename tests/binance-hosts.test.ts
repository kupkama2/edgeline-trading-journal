import { beforeEach, describe, expect, it, vi } from "vitest";

/** Which futures host is asked, and whose failure is reported, when the main one does not answer. */
let main: (() => Response)[] = [];
let mainCalls = 0;
vi.mock("undici", async (orig) => ({
  ...(await orig<typeof import("undici")>()),
  fetch: async (url: string) => {
    if (new URL(url).hostname !== "fapi.binance.com") return new Response("");
    mainCalls++;
    return main.shift()!();
  },
}));
const dropped = (): Response => {
  throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
};

describe("the futures book's hosts", () => {
  let feed: typeof import("../server/binance");
  beforeEach(async () => {
    vi.stubEnv("BINANCE_FUTURES_BASE", "");
    vi.stubEnv("BINANCE_ARCHIVE_BASE", "");
    vi.resetModules();
    feed = await import("../server/binance");
    mainCalls = 0;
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
});
