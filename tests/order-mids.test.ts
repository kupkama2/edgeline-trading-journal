import { afterEach, expect, it, vi } from "vitest";
import { orderMids } from "../server/call-sheet-prices";
import { fetchAllMids } from "../server/hyperliquid";

vi.mock("../server/storage", () => ({}));
vi.mock("../server/hyperliquid", () => ({ fetchAllMids: vi.fn() }));
afterEach(() => vi.unstubAllEnvs());

it("reads each supported order book once and keeps execution prices separate", async () => {
  vi.stubEnv("CALL_SHEET_PRICES", "on");
  vi.mocked(fetchAllMids).mockImplementation(async dex => dex ? { BTC: 98, GOLD: 77 } : { BTC: 100, GOLD: 1 });
  const result = await orderMids(["BTC", "xyz:BTC", "xyz:GOLD", "unknown:BTC", "missing", "BTC"], 100);
  expect(result.last).toEqual({ BTC: 100, "xyz:BTC": 98, "xyz:GOLD": 77 });
  expect(fetchAllMids).toHaveBeenCalledTimes(2);
  vi.stubEnv("CALL_SHEET_PRICES", "off");
  expect((await orderMids(["BTC"], 101)).last).toEqual({});
});
