import { describe, expect, it } from "vitest";
import { chatDrawings, chatMarket } from "../client/src/lib/chat-drawings";

const NOW = Date.parse("2026-03-10T12:00:00Z");
const T = NOW / 1000;

describe("chat drawings", () => {
  it("one market for every spelling", () => {
    expect(chatMarket("BINANCE:BTCUSDT")).toBe("BTC");
    expect(chatMarket("eth")).toBe("ETH");
  });

  it("lines, boxes and notes in the library's shape", () => {
    const out = chatDrawings(
      {
        coin: "BTC",
        items: [
          { kind: "line", price: 100, label: "Weekly open", coach: true },
          { kind: "line", price: 90, inferred: true },
          { kind: "box", price: 110, priceTo: 105, from: "2026-03-01", to: "2026-03-05", coach: true, label: "Supply" },
          { kind: "box", price: 120, priceTo: 118 },
          { kind: "note", price: 95, label: "Sweep here", from: "2026-03-09T08:00:00Z" },
        ],
      },
      NOW,
    );
    expect(out.map((d) => d.kind)).toEqual(["horizontal-line", "horizontal-line", "rectangle", "rectangle", "text"]);
    expect(out[0].points[0]).toEqual({ time: T, price: 100 });
    expect(out[0].style.text).toBe("Weekly open");
    expect(out[0].style.color).toBe("#f59e0b");
    expect(out[0].style.lineStyle).toBe("solid");
    expect(out[1].style.lineStyle).toBe("dashed");
    expect(out[2].points).toEqual([
      { time: Date.parse("2026-03-01") / 1000, price: 110 },
      { time: Date.parse("2026-03-05") / 1000, price: 105 },
    ]);
    expect(out[2].style.backgroundColor).toBe("#d500f9");
    // Without dates a box runs from a week back to two days ahead.
    expect(out[3].points.map((p: any) => p.time)).toEqual([T - 7 * 86400, T + 2 * 86400]);
    expect(out[4].text).toBe("Sweep here");
    expect(out[4].points[0].time).toBe(Date.parse("2026-03-09T08:00:00Z") / 1000);
    expect(new Set(out.map((d) => d.id)).size).toBe(5);
  });

  it("drops what does not fit", () => {
    const out = chatDrawings({ items: [{ kind: "line", price: -1 }, { kind: "box", price: 10 }, { kind: "note", price: 10 }, { kind: "line", price: "x" }] }, NOW);
    expect(out).toEqual([]);
  });
});
