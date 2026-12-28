import { QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { usePaneMarket } from "../client/src/components/terminal/chart-pane";
import { queryClient, setTransport } from "../client/src/lib/queryClient";

const KEY = ["/api/terminal/hl-symbols"];
/** The market a chart pane of its own draws, as the page stands now. */
const drawn = () => {
  let at: unknown;
  const Pane = () => ((at = usePaneMarket({ link: false, symbol: "BTC", tf: "15m" } as any, { charted: null, feed: "binance" })), null);
  renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(Pane)));
  return at;
};
afterEach(() => queryClient.clear());

it("a chart keeps its market while Hyperliquid's list, which failed before, is asked for again", async () => {
  // Not answered yet: no market, as it may be Hyperliquid's.
  expect(drawn()).toEqual({ charted: null, feed: "binance" });
  setTransport(async () => new Response("no", { status: 502 }));
  await queryClient.fetchQuery({ queryKey: KEY, retry: false }).catch(() => null);
  expect(drawn()).toEqual({ charted: "BTCUSDT", feed: "binance" });
  let answer = (_r: Response) => {};
  setTransport(() => new Promise((r) => (answer = r)));
  const again = queryClient.fetchQuery({ queryKey: KEY, retry: false });
  expect(queryClient.getQueryState(KEY)).toMatchObject({ status: "pending", fetchStatus: "fetching" });
  expect(drawn()).toEqual({ charted: "BTCUSDT", feed: "binance" });
  answer(Response.json(["BTC"]));
  await again;
  expect(drawn()).toEqual({ charted: "BTC", feed: "hyperliquid" });
});
