import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { ExcursionChart } from "../client/src/components/excursion-chart";
import { STEP } from "../shared/bar-window";
import type { Excursion } from "../shared/excursion";

const row = (tradeId: number): Excursion => ({
  tradeId, symbol: "BTC", mfeR: 2, maeR: -0.5, actualR: 1, win: true, capture: 0.5,
  leftBehindR: null, postPeakR: null, avoidedR: null, postAdverseR: null, stopped: false,
});

/*
 * No bar may sit straight in the <svg>, and no group may hold more than a step of them: the page's spacing rules make
 * the browser restyle everything beside an element that is added or removed, so with the bars side by side in one
 * parent each step of scrolling restyled all of them.
 */
afterEach(() => vi.unstubAllGlobals());

it("draws the bars in small groups that are all there, also where nothing is drawn", () => {
  vi.stubGlobal("React", React);
  const rows = Array.from({ length: 1_010 }, (_, k) => row(k + 1));
  const html = renderToStaticMarkup(createElement(ExcursionChart, { rows, onSelect: () => {} }));
  const svg = html.slice(html.indexOf("<svg"), html.indexOf("</svg>"));
  const groups = svg.split("<g>").slice(1);
  expect(groups).toHaveLength(Math.ceil(rows.length / STEP));
  const bars = groups.map((g) => g.match(/data-testid="excursion-bar-/g)?.length ?? 0);
  expect(Math.max(...bars)).toBe(STEP);
  expect(bars).toContain(0);
  expect(svg.split("<g>")[0]).not.toContain("excursion-bar-");
  // The last trade is there for Shift+Tab, in the last group.
  expect(groups[groups.length - 1]).toContain('data-testid="excursion-bar-1010"');
});
