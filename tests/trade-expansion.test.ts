import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TradeExpansion } from "../client/src/components/trade-expansion";
import { PendingTradeRow } from "../client/src/components/trade-rows";
import { trade } from "./helpers";

const layout = vi.hoisted(() => ({ version: "v5" }));
vi.mock("../client/src/lib/layout", () => ({ useLayout: () => layout }));
beforeEach(() => {
  layout.version = "v5";
  vi.stubGlobal("React", React);
});
afterEach(() => vi.unstubAllGlobals());

const noop = () => {};
const panel = () => createElement(TradeExpansion, {
  symbol: "BTC", onClose: noop, children: createElement("canvas"),
});

it("keeps the chart in the list between the selected trade and the following row", () => {
  const html = renderToStaticMarkup(createElement("div", null, "row-one", panel(), "row-two"));
  expect(html).toMatch(/row-one<section aria-label="BTC trade details"[^>]*><canvas><\/canvas><\/section>row-two/);
  expect(html).not.toMatch(/role="dialog"|\bfixed\b/);
});

it("leaves older layouts' own chart placement intact", () => {
  layout.version = "v3";
  expect(renderToStaticMarkup(panel())).toBe("<canvas></canvas>");
});

it("keeps the waiting trade toggle separate from buttons that change its status", () => {
  const row = createElement(PendingTradeRow, {
    t: trade({ status: "pending", symbol: "BTC", exitTime: null, exitPrice: null }),
    expanded: true, onSelect: noop, onEdit: noop, onResolve: noop,
  });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, row));
  const [toggle, ...actions] = html.split("</button>");
  expect(toggle).toContain('aria-expanded="true"');
  expect(toggle).toContain("BTC");
  expect(actions.join("")).toContain("Mark filled");
});
