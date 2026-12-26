import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScreenerTable } from "../client/src/components/screener/table";
import { OVERSCAN, rowWindow, widestRows, WINDOW_OVER } from "../client/src/lib/screener-window";
import { emptyFlags, emptyMetrics, emptyPrice, emptySignals, type ScreenerRow } from "../shared/screener";

/** A run's rows: the n-th is C<n>, each with its own RS so the order is known. */
const rows = (n: number): ScreenerRow[] =>
  Array.from({ length: n }, (_, i) => {
    const tf = emptyMetrics();
    tf["4h"] = { ...tf["4h"], rs: (n - i) / 1000 };
    return { coin: `C${i}`, mark: 1, volume24h: 1e6 * (i + 1), fundingAnnual: 0.1, fundingHourly: 0.00001, openInterest: 1, oiChange: 0.01, leverageDriven: false, tf, flags: emptyFlags(), price: emptyPrice(), signals: emptySignals(), positioning: null, error: null, bars: { "1h": 720, "1d": 640 } };
  });
// The components are compiled for a page that has React at hand.
const table = (list: ScreenerRow[]) => (vi.stubGlobal("React", React), renderToStaticMarkup)(createElement(ScreenerTable, { rows: list, tf: "4h", filter: "all", rvolMin: 1.5, charted: new Set<string>(), onToggleChart: () => {}, onSolo: () => {}, onOpen: () => {} }));
afterEach(() => vi.unstubAllGlobals());
const drawn = (html: string) => (html.match(/data-testid="screener-row-/g) ?? []).length;

describe("the rows of a long table worth drawing", () => {
  it("a short table is drawn whole", () => {
    expect(rowWindow(WINDOW_OVER, 28, -5000, 900)).toEqual({ from: 0, to: WINDOW_OVER });
    expect(rowWindow(0, 28, 0, 900)).toEqual({ from: 0, to: 0 });
  });

  it("at the top of a long one: the rows on screen and a margin, not all of them", () => {
    const w = rowWindow(530, 28, 400, 1000);
    expect(w.from).toBe(0);
    // 600 px of table on screen is 22 rows.
    expect(w.to).toBeGreaterThanOrEqual(22 + OVERSCAN);
    expect(w.to).toBeLessThan(22 + OVERSCAN + 12);
  });

  it("scrolled into the middle: every row on screen is inside it, with the margin each side", () => {
    // The first row starts 5,600 px above the screen: rows 200 to 235 are on it.
    const w = rowWindow(530, 28, -5600, 1000);
    expect(w.from).toBeLessThanOrEqual(200 - OVERSCAN);
    expect(w.to).toBeGreaterThanOrEqual(236 + OVERSCAN);
    expect(w.to - w.from).toBeLessThan(110);
  });

  it("moves in steps: a scroll of one row draws nothing new", () => {
    expect(rowWindow(530, 28, -5600 - 28, 1000)).toEqual(rowWindow(530, 28, -5600, 1000));
  });

  it("at the end and past it, the last rows; above it, the first: never none", () => {
    expect(rowWindow(530, 28, -530 * 28 + 300, 1000).to).toBe(530);
    const past = rowWindow(530, 28, -40000, 1000);
    expect(past.to).toBe(530);
    expect(past.to - past.from).toBeGreaterThan(0);
    const above = rowWindow(530, 28, 9000, 1000);
    expect(above.from).toBe(0);
    expect(above.to).toBeGreaterThan(0);
  });

  it("a row height not measured yet draws the table whole rather than nothing", () => {
    expect(rowWindow(530, 0, 0, 1000)).toEqual({ from: 0, to: 530 });
  });
});

describe("the rows that give the columns their width", () => {
  it("is the row with the widest cell of each column, each once", () => {
    const widths = [
      [3, 5, 1],
      [9, 5, 1],
      [3, 6, 1],
      [3, 5, 1],
    ];
    expect(widestRows(widths, (w) => w)).toEqual([0, 1, 2]);
    expect(widestRows([], (w: number[]) => w)).toEqual([]);
  });

  it("keeps as many of a column's widest as asked, the earlier of two as wide first", () => {
    const widths = [[3], [9], [7], [9], [1]];
    expect(widestRows(widths, (w) => w, [2])).toEqual([1, 3]);
    expect(widestRows(widths, (w) => w, [3])).toEqual([1, 2, 3]);
  });
});

describe("the screener's table", () => {
  it("draws a short table whole, with nothing out of sight", () => {
    const html = table(rows(60));
    expect(drawn(html)).toBe(60);
    expect(html).not.toContain("visibility:collapse");
  });

  it("draws the first rows of 530 and stands the rest as one empty row", () => {
    const html = table(rows(530));
    expect(drawn(html)).toBe(WINDOW_OVER);
    // Strongest first: the top of the table is what is drawn.
    expect(html).toContain('data-testid="screener-row-C0"');
    expect(html).not.toContain('data-testid="screener-row-C400"');
    expect(html).toContain(`height:${(530 - WINDOW_OVER) * 28}px`);
  });

  it("keeps the widest cells of the whole table, out of sight and out of reach", () => {
    const list = rows(530);
    // Far below the screen, the longest name and the biggest volume.
    list[500] = { ...list[500], coin: "xyz:AVERYLONGNAME", volume24h: 123_456_789_012 };
    const html = table(list);
    expect(html).not.toContain('data-testid="screener-row-xyz:AVERYLONGNAME"');
    const sizers = html.split("<tr").filter((tr) => tr.includes("visibility:collapse"));
    expect(sizers.length).toBeGreaterThan(0);
    expect(sizers.length).toBeLessThan(24);
    expect(sizers.some((tr) => tr.includes("xyz:AVERYLONGNAME") && tr.includes("$123.5B"))).toBe(true);
    // A sizer is not a row to click, tab to or find: no test id, no tab stop, inert and hidden from a screen reader.
    for (const tr of sizers) {
      expect(tr).toContain('aria-hidden="true"');
      expect(tr).not.toContain("data-testid");
      expect(tr).toContain("inert");
      expect(tr).not.toContain('tabindex="0"');
      expect((tr.match(/<button/g) ?? []).length).toBe((tr.match(/tabindex="-1"/g) ?? []).length);
    }
  });
});
