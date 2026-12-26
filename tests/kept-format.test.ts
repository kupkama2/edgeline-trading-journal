import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keptDateFormat, keptNumberFormat } from "../shared/kept-format";
import { fmtCallDist, fmtCallPrice } from "../shared/call-sheet-view";
import { nyParts } from "../shared/ny-open";
import { fmtDay, fmtWeekday, fmtWhen } from "../client/src/components/call-sheet/bits";

/**
 * The Call Sheet writes its dates and prices from formatters it keeps (shared/kept-format.ts): the text must be
 * what `toLocaleString` wrote before, and no formatter may be built per call again.
 */

/** Count how often a formatter is built, until `stop()`. */
function counting(kind: "DateTimeFormat" | "NumberFormat"): { built: () => number; stop: () => void } {
  const Real = Intl[kind] as any;
  let n = 0;
  const Counted = function (...a: unknown[]) {
    n++;
    return new Real(...a);
  } as any;
  Counted.prototype = Real.prototype;
  (Intl as any)[kind] = Counted;
  return { built: () => n, stop: () => ((Intl as any)[kind] = Real) };
}

const DATE_OPTIONS: [string | undefined, Intl.DateTimeFormatOptions][] = [
  ["en-GB", { weekday: "short", day: "numeric", month: "short" }],
  ["en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" }],
  ["en-GB", { weekday: "short" }],
  ["en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }],
  [undefined, { hour: "2-digit", minute: "2-digit", hour12: false }],
];
// Midnights, the clock changes, a leap day, the far past.
const DATES = ["2026-12-07T12:00:00", "2026-03-29T01:30:00Z", "2026-03-08T07:00:00Z", "2026-10-25T00:59:59Z", "2024-02-29T23:59:59", "2026-01-01T00:00:00", "1999-12-31T23:59:59.999Z", "2026-06-15T00:00:00Z"];

describe("a kept date formatter", () => {
  it("writes what toLocaleString, toLocaleDateString and toLocaleTimeString write", () => {
    for (const [locale, options] of DATE_OPTIONS) {
      const f = keptDateFormat(locale, options);
      for (const iso of DATES) {
        const d = new Date(iso);
        expect(f(d)).toBe(d.toLocaleString(locale, options));
        if (!options.hour) expect(f(d)).toBe(d.toLocaleDateString(locale, options));
        if (!options.weekday) expect(f(d)).toBe(d.toLocaleTimeString(locale, options));
      }
    }
  });

  it("says Invalid Date for a date that is none, as toLocaleString does, and does not throw", () => {
    const bad = new Date("not a day");
    expect(keptDateFormat("en-GB", { weekday: "short" })(bad)).toBe(bad.toLocaleDateString("en-GB", { weekday: "short" }));
    expect(keptDateFormat("en-GB", { weekday: "short" })(bad)).toBe("Invalid Date");
  });

  describe("built once", () => {
    afterEach(() => vi.restoreAllMocks());

    let count: ReturnType<typeof counting> | null = null;
    afterEach(() => count?.stop());

    it("builds one formatter for any number of dates", () => {
      count = counting("DateTimeFormat");
      const f = keptDateFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
      for (let i = 0; i < 500; i++) f(new Date(Date.UTC(2026, 0, 1 + i, 12)));
      expect(count.built()).toBe(1);
    });

    it("builds it again when this device's offset from UTC has moved", () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date("2026-07-01T12:00:00Z"));
        const offset = vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(0);
        const f = keptDateFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
        // The first look, more than a second after this file loaded, sets what the offset is now.
        vi.advanceTimersByTime(5000);
        f(new Date());
        count = counting("DateTimeFormat");
        vi.advanceTimersByTime(5000);
        f(new Date());
        expect(count.built()).toBe(0);
        // The zone is changed: within a second or so the formatter is a new one.
        offset.mockReturnValue(-120);
        vi.advanceTimersByTime(1500);
        f(new Date());
        expect(count.built()).toBe(1);
        vi.advanceTimersByTime(5000);
        f(new Date());
        expect(count.built()).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("notices a zone with the same offset today and another in summer", () => {
      const was = process.env.TZ;
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date("2026-01-14T12:00:00Z"));
        const july = Date.parse("2026-07-01T18:00:00Z");
        process.env.TZ = "America/Phoenix";
        vi.advanceTimersByTime(5000);
        expect(fmtWhen(july)).toBe("Wed 11:00");
        process.env.TZ = "America/Denver";
        vi.advanceTimersByTime(1500);
        expect(fmtWhen(july)).toBe("Wed 12:00");
      } finally {
        if (was === undefined) delete process.env.TZ;
        else process.env.TZ = was;
        vi.useRealTimers();
      }
    });

    it("the New York clock builds its formatter once", () => {
      nyParts(Date.UTC(2026, 0, 14, 13));
      count = counting("DateTimeFormat");
      for (let i = 0; i < 20; i++) nyParts(Date.UTC(2026, 0, 14, 13, i));
      expect(count.built()).toBe(0);
    });
  });
});

const NUMBERS = [0, -0, 1, -1, 0.5, 0.00002915, 0.002915, 0.04567, 0.999999, 1.005, 9.995, 12.3456789, 99.95, 104.25, 999.5, 1234.5678, 48300, 90123.456, 1e9, 1.23e-9, -4567.891, NaN, Infinity];

describe("a kept number formatter", () => {
  it("writes what toLocaleString writes, for every number of digits", () => {
    const price = keptNumberFormat("en-US", (d) => ({ minimumFractionDigits: 0, maximumFractionDigits: d }));
    const dist = keptNumberFormat("en-US", (d) => ({ maximumFractionDigits: d }));
    for (let d = 0; d <= 8; d++) {
      for (const n of NUMBERS) {
        expect(price(n, d)).toBe(n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: d }));
        expect(dist(n, d)).toBe(n.toLocaleString("en-US", { maximumFractionDigits: d }));
      }
    }
  });

  it("a call's price and a distance read as they did", () => {
    expect(fmtCallPrice(90123.456, "BTC")).toBe("90,123");
    expect(fmtCallPrice(3012.26, "ETH")).toBe("3,012.3");
    expect(fmtCallPrice(7012.255, "ES")).toBe((7012.255).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 }));
    expect(fmtCallPrice(0.002915, "PEPE")).toBe("0.002915");
    expect(fmtCallPrice(0.00002915, "PEPE")).toBe("0.00002915");
    expect(fmtCallPrice(1.08456, "EURUSD")).toBe("1.0846");
    expect(fmtCallPrice(null, "BTC")).toBe("n/a");
    expect(fmtCallDist(1234.56, "BTC")).toBe("1,235");
    expect(fmtCallDist(12.345, "SOL")).toBe("12.35");
    expect(fmtCallDist(0.5, "BTC")).toBe("0.5");
    expect(fmtCallDist(0.00456, "XRP")).toBe("0.00456");
    expect(fmtCallDist(0.0000123, "PEPE")).toBe("0.0000123");
    expect(fmtCallDist(undefined, "BTC")).toBe("n/a");
    for (const inst of ["BTC", "ETH", "ES", "EURUSD", "YM", "DXY", "C12"]) {
      for (const n of NUMBERS) {
        const a = Math.abs(n || 0);
        expect(fmtCallPrice(n, inst)).toBe(n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: ({ ES: 2, EURUSD: 4, YM: 0, DXY: 3, BTC: 0, ETH: 1 } as Record<string, number>)[inst] ?? (a === 0 || a >= 1 ? 2 : a >= 0.01 ? 4 : a >= 0.0001 ? 6 : 8) }));
      }
    }
  });

  it("builds one formatter for each number of digits, not one for each number", () => {
    const count = counting("NumberFormat");
    try {
      const f = keptNumberFormat("en-US", (d) => ({ maximumFractionDigits: d }));
      for (let i = 0; i < 500; i++) f(i * 1.37, i % 3);
      expect(count.built()).toBe(3);
    } finally {
      count.stop();
    }
  });
});

describe("the Call Sheet's own code", () => {
  it("writes a call's day and time as it did", () => {
    for (const iso of DATES) {
      const d = new Date(iso);
      expect(fmtWhen(d.getTime())).toBe(d.toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" }));
      const day = iso.slice(0, 10);
      const noon = new Date(`${day}T12:00:00`);
      expect(fmtDay(day)).toBe(noon.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }));
      expect(fmtWeekday(day)).toBe(noon.toLocaleDateString("en-GB", { weekday: "short" }));
    }
    expect(fmtWhen(NaN)).toBe("Invalid Date");
  });

  it("builds no formatter per call: nothing in it formats with toLocaleString and options", () => {
    const root = path.resolve(__dirname, "..");
    const dir = path.join(root, "client/src/components/call-sheet");
    // The Propr page is another's; it draws a handful of rows.
    const files = [...readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && f !== "propr.tsx").map((f) => path.join(dir, f)), path.join(root, "shared/call-sheet-view.ts"), path.join(root, "shared/ny-open.ts")];
    const found = files.flatMap((f) => readFileSync(f, "utf8").split("\n").flatMap((line, i) => (/\.toLocale(Date|Time)?String\(\s*[^)\s]/.test(line) ? [`${path.relative(root, f)}:${i + 1}`] : [])));
    expect(found).toEqual([]);
    // And the New York clock, asked every second by the header, makes its formatter outside the function that reads it.
    expect(readFileSync(path.join(root, "shared/ny-open.ts"), "utf8")).toMatch(/nyFormat \?\?= new Intl\.DateTimeFormat/);
  });
});
