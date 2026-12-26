import { describe, expect, it } from "vitest";
import { inflateSync } from "node:zlib";
import { tradeChartPng } from "../server/chart-png";
import { handleUpdate, standingR, tradeLines } from "../server/telegram-bot";

describe("a trade's chart for Telegram", () => {
  it("is a PNG of the size asked for", () => {
    const candles = Array.from({ length: 50 }, (_, i) => ({ t: i * 9e5, o: 40 + i * 0.01, c: 40.1 + i * 0.01, h: 40.3 + i * 0.01, l: 39.9 + i * 0.01 }));
    const png = tradeChartPng({ title: "AAA short · 15m · +0.4R", candles, entryAt: 20 * 9e5, lines: [{ price: 41, color: "#e5e7eb", label: "ENTRY" }, { price: 43.5, color: "#ef4444", label: "STOP" }] , width: 400, height: 300 });
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(png.readUInt32BE(16)).toBe(400);
    expect(png.readUInt32BE(20)).toBe(300);
    // The pixels inflate back to a row of three bytes a pixel, plus the filter byte, per row.
    const idat = png.indexOf("IDAT");
    const len = png.readUInt32BE(idat - 4);
    expect(inflateSync(png.subarray(idat + 4, idat + 4 + len)).length).toBe((400 * 3 + 1) * 300);
  });
  it("puts the box on the bars the trade was on for: one just filled is a bar wide, not the whole chart", () => {
    const bar = 9e5;
    const candles = Array.from({ length: 40 }, (_, i) => ({ t: i * bar, o: 100, c: 100, h: 100.1, l: 99.9 }));
    const raw = (p: object) => {
      const png = tradeChartPng({ title: "", candles, lines: [{ price: 90, color: "#000000", label: "" }, { price: 110, color: "#000000", label: "" }], width: 400, height: 300, ...p });
      const idat = png.indexOf("IDAT");
      return inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
    };
    const row = 220 * (400 * 3 + 1) + 1;
    /** Where two pictures differ, across. */
    const differ = (a: Buffer, b: Buffer, at = row) => {
      const xs = Array.from({ length: 400 }, (_, x) => x).filter((x) => a[at + x * 3 + 2] !== b[at + x * 3 + 2]);
      return [xs[0], xs[xs.length - 1]];
    };
    /** How far along the picture the box's colour is, under the entry line. */
    const span = (from: number, to: number | null) => {
      const box = { from, to, entry: 100, stop: 90, target: 110 };
      return differ(raw({ boxes: [box] }), raw({}));
    };
    const slot = (400 - 118 - 10 - 6) / 40;
    const near = (got: number[], want: number[]) => got.forEach((x, i) => expect(Math.abs(x - want[i])).toBeLessThanOrEqual(2));
    // Filled three seconds into the bar that is still forming.
    near(span(39 * bar + 3000, null), [10 + 39 * slot, 400 - 118]);
    near(span(39 * bar + 3000, 39 * bar + 9000), [10 + 39 * slot, 10 + 40 * slot]);
    near(span(10 * bar + 3000, 20 * bar + 3000), [10 + 10 * slot, 10 + 21 * slot]);
    near(span(-bar, 20 * bar), [10, 10 + 21 * slot]);
    // The dashed line where it began, on the same bar (its dots start at the top, 40 down).
    near(differ(raw({ entryAt: 39 * bar + 3000 }), raw({}), 40 * (400 * 3 + 1) + 1), [10 + 39.5 * slot, 10 + 39.5 * slot]);
  });
  it("draws an open trade's entry, its stop as it stands, its targets and the limits still waiting with it", () => {
    const t: any = { id: 1, status: "open", direction: "short", entryPrice: 41, initialStop: 43.5, initialTarget: 36, extraTargets: "[34]", stopMoves: null, setId: "set:a", entryTime: "2026-12-14T08:00:00Z" };
    const { lines, boxes } = tradeLines(t, [{ id: 2, status: "pending", entryPrice: 42, size: 1, setId: "set:a", entryTime: "2026-12-14T07:00:00Z" } as any, { id: 3, status: "pending", entryPrice: 50, size: 1, setId: "set:b", entryTime: "2026-12-14T07:00:00Z" } as any]);
    expect(lines.map((l) => `${l.label} ${l.price}`)).toEqual(["ENTRY 41", "LIMIT 42", "STOP 43.5", "TARGET 36", "TP2 34"]);
    expect(boxes).toEqual([{ from: Date.parse("2026-12-14T07:00:00Z"), entry: 41, stop: 43.5, target: 36, waiting: false }]);
  });
  it("draws a waiting ladder as its limits, nearest first, and the box from their average entry", () => {
    const w = (id: number, entryPrice: number, size: number) => ({ id, status: "pending", direction: "short", entryPrice, size, initialStop: 43.5, initialTarget: 36, stopMoves: null, setId: "set:a", entryTime: "2026-12-14T07:00:00Z" }) as any;
    const all = [w(1, 41, 2), w(2, 40, 1), w(3, 42, 3)];
    const { lines, boxes } = tradeLines(all[0], all);
    const avg = (41 * 2 + 40 + 42 * 3) / 6;
    expect(lines.map((l) => l.label)).toEqual(["AVG", "1", "2", "3", "STOP", "TARGET"]);
    expect(lines.slice(1, 4).map((l) => l.price)).toEqual([40, 41, 42]);
    expect(lines[0].price).toBeCloseTo(avg, 9);
    expect(boxes[0]).toMatchObject({ stop: 43.5, target: 36, waiting: true });
    expect(boxes[0].entry).toBeCloseTo(avg, 9);
  });
});

describe("the chat answering", () => {
  it("reads where a trade stands in R", () => {
    expect(standingR({ direction: "short", entryPrice: 41, initialStop: 43.5 }, 40)).toBeCloseTo(0.4, 9);
    expect(standingR({ direction: "long", entryPrice: 100, initialStop: 90 }, 95)).toBeCloseTo(-0.5, 9);
    expect(standingR({ direction: "long", entryPrice: 100, initialStop: null }, 95)).toBeNull();
  });
  it("does nothing without its chat set, whoever writes", async () => {
    await expect(handleUpdate({ message: { chat: { id: "" }, text: "positions" } })).resolves.toBeUndefined();
    await expect(handleUpdate({ callback_query: { id: "1", data: "y:5", message: { chat: { id: "" }, message_id: 1 } } })).resolves.toBeUndefined();
  });
});
