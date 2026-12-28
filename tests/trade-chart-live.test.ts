import { QueryClientProvider } from "@tanstack/react-query";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

/** No browser here: the chart is rendered once, its stores read as they stand. */
vi.mock("react", async (real) => {
  const react = await real<typeof import("react")>();
  const own = { useLayoutEffect: () => {}, useSyncExternalStore: (_on: unknown, get: () => unknown) => get() };
  return { ...react, ...own, default: { ...(react as any).default, ...own } };
});
const bar = (t: number, c: number) => ({ t, o: c, h: c, l: c, c });
/** The bars the chart was given to draw, and the market it follows. */
let drawn: { t: number; c: number }[] = [];
let followed: unknown[] = [];
vi.mock("@/components/chart/measure", async (real) => ({ ...(await real<object>()), Measure: (p: any) => ((drawn = p.candles), null) }));
vi.mock("@/lib/terminal", async (real) => ({
  ...(await real<object>()),
  // The stream, one bar further than what was read.
  useLiveBars: (symbol: string | null, interval: string, history: any[], feed: string) => (followed.push([symbol, interval, feed]), symbol ? [...history, bar(history.at(-1).t + 300_000, 7)] : history),
}));
import { TradeChart } from "../client/src/components/trade-chart";
import { queryClient } from "../client/src/lib/queryClient";
import { ThemeProvider } from "../client/src/lib/theme";

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

it.each([["open", 7], ["pending", 7], ["closed", 1]])("a trade that is %s: its chart's last bar", (status, close) => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  vi.stubGlobal("window", { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} });
  followed = [];
  const now = Date.now();
  queryClient.setQueryData(["/api/trades/7/candles"], { pair: "SOL", venue: "hyperliquid", market: "futures", interval: "5m", source: "api", coveredTo: now, candles: [bar(now - 600_000, 1), bar(now - 300_000, 1)] });
  const trade = { id: 7, symbol: "SOL", status, direction: "long", entryPrice: 1, entryTime: new Date(now - 900_000).toISOString(), exitTime: status === "closed" ? new Date(now).toISOString() : null, tags: [], fills: [], stops: [] } as any;
  renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(ThemeProvider, null, createElement(TradeChart, { trade }))));
  expect(drawn.at(-1)!.c).toBe(close);
  expect(followed[0]).toEqual([status === "closed" ? null : "SOL", "5m", status === "closed" ? "binance" : "hyperliquid"]);
});
