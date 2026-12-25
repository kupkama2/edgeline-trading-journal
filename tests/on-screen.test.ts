import { QueryClientProvider } from "@tanstack/react-query";
import React, { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

/** What the page put on screen: layout effects are run here as they are met, as there is no browser. */
let leave: (() => void)[] = [];
vi.mock("react", async (real) => {
  const react = await real<typeof import("react")>();
  const useLayoutEffect = (run: () => void | (() => void)) => void leave.push(run() ?? (() => {}));
  return { ...react, useLayoutEffect, default: { ...(react as any).default, useLayoutEffect } };
});
import { Compare } from "../client/src/components/chart/compare";
import { queryClient, setTransport } from "../client/src/lib/queryClient";
import { candlesQuery, useLiveKlines } from "../client/src/lib/terminal";

const show = (node: ReactNode) => renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, node));
/** What a read of this market's bars says it is for. */
const readFor = async (symbol: string, tf = "15m") => {
  let why = "";
  setTransport(async (_url, init) => ((why = (init?.headers as any)["X-Read-For"]), Response.json({ candles: [] })));
  await queryClient.fetchQuery({ ...candlesQuery(symbol, tf, "hyperliquid"), staleTime: 0 });
  return why;
};
afterEach(() => {
  leave.forEach((f) => f());
  leave = [];
  queryClient.clear();
  vi.unstubAllGlobals();
});

it("a live chart's market is read as the chart on screen, until it goes", async () => {
  show(createElement(() => (useLiveKlines("SOL", "15m", [], "hyperliquid"), null)));
  expect(await readFor("SOL")).toBe("chart");
  leave.splice(0).forEach((f) => f());
  expect(await readFor("SOL")).toBe("ahead");
});

it("a market compared over the chart is read as beside it, not as one nobody opened", async () => {
  // The components are compiled for a page that has React at hand.
  vi.stubGlobal("React", React);
  vi.stubGlobal("localStorage", { getItem: (k: string) => (k.includes("compare.v1") ? '["ETH"]' : null), setItem: () => {} });
  queryClient.setQueryData(["/api/terminal/hl-symbols"], ["SOL", "ETH", "DOGE"]);
  show(createElement(Compare, { api: { current: null }, host: { current: null }, candles: [], symbol: "SOL", interval: "15m", epoch: 0 }));
  expect(await readFor("ETH")).toBe("beside");
  expect(await readFor("DOGE")).toBe("ahead");
});
