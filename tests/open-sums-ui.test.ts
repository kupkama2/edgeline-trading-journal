import React, { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OpenSums } from "@/components/open-sums";
import { openCoverage, openPnl, openRisk } from "@/lib/open-risk";

beforeEach(() => void vi.stubGlobal("React", React));
afterEach(() => vi.unstubAllGlobals());

const row = (more: object) => ({ key: "a", refs: ["a"], market: "TEST", venue: "hl", source: "Main", side: "long", price: 100, size: 10, stop: 90, unit: 100, pnl: 50, ...more }) as never;
const shown = (rows: never[], missing: string[] = []) => renderToStaticMarkup(h(OpenSums, { loading: false, sums: [
  { money: "real", missing, coverage: openCoverage(rows, "real", missing.length > 0), risk: openRisk(rows, "real"), pnl: openPnl(rows, "real") },
] }));

it("calls a total partial only when money is missing from it, not when a trade has no first stop to measure by", () => {
  expect(shown([row({})])).not.toContain("Partial");
  const noStart = shown([row({}), row({ market: "OTHER", unit: undefined })]);
  expect(noStart).toContain("+$100");
  expect(noStart).toContain("Without OTHER");
  expect(noStart).not.toContain("Partial");
  expect(shown([row({}), row({ market: "OTHER", pnl: null })])).toContain("Partial");
  expect(shown([row({})], ["Journal"])).toContain("Partial");
});
