import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { trade } from "./helpers";
import { TradeBody } from "@/pages/trade-view";
import { ownsTradePaste } from "@/lib/close-paste";
import { queryClient } from "@/lib/queryClient";

const noop = () => {};
const display = (fields: Parameters<typeof trade>[0]) => renderToStaticMarkup(
  createElement(QueryClientProvider, { client: queryClient }, createElement(TradeBody, {
    trade: trade(fields), onEdit: noop, onResolve: noop, onFill: noop, onDeleted: noop,
  })),
);

beforeEach(() => {
  vi.stubGlobal("React", React);
});
afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

it("shows a pending plan without a fictitious position or a zero risk reading", () => {
  const html = display({ status: "pending", initialStop: null, exitTime: null, exitPrice: null });
  expect(html).toContain("Risk if filled");
  expect(html).toContain("No stop recorded");
  expect(html).toContain("What would trigger or invalidate the setup?");
  expect(html).not.toMatch(/still running|view-pnl|view-actual-r|view-mfe|view-mae|One entry, one exit|record a partial fill/);
});

it("distinguishes an open trade without a quote from a closed result", () => {
  const open = display({ status: "open", exitTime: null, exitPrice: null });
  expect(open).toContain("Price unavailable");
  expect(open).toContain('data-testid="view-pnl">—');
  expect(open).toContain("record a partial fill");
  expect(open).not.toContain("One entry, one exit");
  expect(display({ status: "closed" })).toContain('data-testid="view-pnl">+$20');
});

it("offers one way into the editor and only offers fill actions on an open position", () => {
  const open = display({ status: "open", exitTime: null, exitPrice: null });
  expect(open).toContain("Close or edit");
  expect(open).not.toContain('data-testid="button-view-edit"');
  expect(open).toContain('data-testid="button-view-add"');
  expect(open).toContain('data-testid="button-view-partial"');
  for (const status of ["pending", "closed"] as const) {
    const html = display({ status });
    expect(html).toContain('data-testid="button-view-edit"');
    expect(html).not.toMatch(/Close or edit|button-view-add|button-view-partial/);
  }
});

it("only the top trade gets a pasted screenshot, even when both are mounted", () => {
  class Target {
    constructor(private kind: "trade" | "other" | "chat" | null, public hidden = false) {}
    closest(selector: string) { return selector.includes("aria-hidden") ? (this.hidden ? this : null) : this.kind ? this : null; }
    matches(selector: string) { return this.kind === "trade" ? selector === "[data-trade-sheet]" : this.kind === "chat" && selector.includes("chat-dock"); }
    getClientRects() { return [{}]; }
  }
  const other = new Target("other", true);
  vi.stubGlobal("Element", Target);
  vi.stubGlobal("getComputedStyle", () => ({ visibility: "visible" }));
  vi.stubGlobal("document", { querySelectorAll: () => [other, new Target("chat")] });
  const targets = (target: Target) =>
    (["panel", "dialog"] as const).filter((surface) => ownsTradePaste(surface, target as unknown as Element));
  expect(targets(new Target(null))).toEqual(["panel"]);
  expect(targets(new Target("trade"))).toEqual(["dialog"]);
  expect(targets(new Target("trade", true))).toEqual([]);
  expect(targets(new Target("other"))).toEqual([]);
  expect(targets(new Target("chat"))).toEqual([]);
  other.hidden = false;
  expect(targets(new Target(null))).toEqual([]);
});
