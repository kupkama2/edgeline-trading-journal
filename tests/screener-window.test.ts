import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScreenerTable } from "../client/src/components/screener/table";
import { FIRST_ROWS, OVERSCAN, rowWindow, watchRows, widestRows, WINDOW_OVER, type RowWindow } from "../client/src/lib/screener-window";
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

describe("the window kept up with the page", () => {
  /** A page of 530 rows that scrolls, with rows of these heights drawn: `top` is where the first row starts. */
  const page = (...heights: number[]) => {
    const sum = (n: number) => heights.slice(0, n).reduce((a, h) => a + h, 0);
    const win = Object.assign(new EventTarget(), { innerHeight: 1000 });
    const frames: (() => void)[] = [];
    vi.stubGlobal("window", win);
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => frames.push(f));
    vi.stubGlobal("cancelAnimationFrame", (n: number) => n && (frames[n - 1] = () => {}));
    const at = { top: 400 };
    const body = { getBoundingClientRect: () => ({ top: at.top }), querySelectorAll: () => heights.map((_, i) => ({ getBoundingClientRect: () => ({ top: sum(i), bottom: sum(i + 1) }) })) } as unknown as HTMLElement;
    const seen: [RowWindow, boolean | undefined][] = [];
    const stop = watchRows(530, () => body, (w, printing) => seen.push([w, printing]));
    const frame = () => frames.splice(0).forEach((f) => f());
    return { at, heights, seen, stop, frame, say: (what: string) => win.dispatchEvent(new Event(what)) };
  };

  it("follows a scroll, once a frame, until it is stopped", () => {
    const p = page(28);
    expect(p.seen.map(([w]) => w)).toEqual([{ ...rowWindow(530, 28, 400, 1000), rowH: 28 }]);
    p.at.top = -5600;
    p.say("scroll");
    p.say("scroll");
    p.frame();
    expect(p.seen.slice(1).map(([w]) => w)).toEqual([{ ...rowWindow(530, 28, -5600, 1000), rowH: 28 }]);
    p.say("scroll");
    p.stop();
    p.say("scroll");
    p.frame();
    expect(p.seen).toHaveLength(2);
  });

  it("takes a row's height as it is, not rounded, and off all the drawn rows, not the first", () => {
    expect(page(28.5, 28.5).seen[0][0].rowH).toBe(28.5);
    expect(page(26.5, 26.25, 26.25, 26.25).seen[0][0].rowH).toBe(26.3125);
  });

  it("keeps the height it has for a hair's difference: the empty row above would move the page", () => {
    const p = page(26.5, 26.25, 26.25, 26.25);
    p.heights[0] = 26.25;
    p.say("scroll");
    p.frame();
    expect(p.seen[1][0].rowH).toBe(26.3125);
    p.heights.fill(30);
    p.say("resize");
    p.frame();
    expect(p.seen[2][0].rowH).toBe(30);
  });

  it("draws every row for paper, and goes back to the screen's after", () => {
    const p = page(28);
    p.say("beforeprint");
    expect(p.seen[1]).toEqual([{ from: 0, to: 530, rowH: 28 }, true]);
    p.say("resize");
    p.frame();
    expect(p.seen).toHaveLength(2);
    p.say("afterprint");
    p.frame();
    expect(p.seen[2][0]).toEqual(p.seen[0][0]);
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

  it("scrolled down: an empty row above as tall as the rows it stands for, and each row says its place in the whole", () => {
    // Drawn without a browser, the table starts from where the window starts: put it where a scroll would.
    Object.assign(FIRST_ROWS, { from: 180, to: 260, rowH: 28.5 });
    try {
      const html = table(rows(530));
      expect(drawn(html)).toBe(80);
      expect(html).toContain('data-testid="screener-row-C180"');
      expect(html).not.toContain('data-testid="screener-row-C179"');
      expect(html).toMatch(/<tbody[^>]*><tr aria-hidden="true"><td colSpan="\d+" class="p-0" style="height:5130px">/);
      expect(html).toContain(`height:${270 * 28.5}px`);
      expect(html).toContain('aria-rowcount="531"');
      expect(html).toMatch(/aria-rowindex="182"[^>]*aria-label="Open C180"/);
    } finally {
      Object.assign(FIRST_ROWS, { from: 0, to: WINDOW_OVER, rowH: undefined });
    }
  });

  it("knows Weak from Fast: as many letters, and a wider badge", () => {
    const list = rows(530);
    list[3] = { ...list[3], flags: { ...list[3].flags, "4h": { ...list[3].flags["4h"], movingFast: true } } };
    list[500] = { ...list[500], flags: { ...list[500].flags, "4h": { ...list[500].flags["4h"], weakest: true } } };
    const sizers = table(list).split("<tr").filter((tr) => tr.includes("visibility:collapse"));
    expect(sizers.some((tr) => tr.includes(">Weak<"))).toBe(true);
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
