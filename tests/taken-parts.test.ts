import { describe, expect, it } from "vitest";
import { takenParts } from "../shared/fills";

const t = (fills: { kind: string; price: number; size: number; time: string }[]) =>
  ({ direction: "long", size: 1, sizeUnit: "base", entryPrice: 100, pointValue: null, fills }) as any;

describe("takenParts", () => {
  it("reads one close filled in pieces as one take, and two takes as two", () => {
    const parts = takenParts(
      t([
        { kind: "partial", price: 110, size: 0.1, time: "2026-01-01T10:00:00.000Z" },
        { kind: "partial", price: 110, size: 0.3, time: "2026-01-01T10:00:00.400Z" },
        { kind: "partial", price: 120, size: 0.2, time: "2026-01-01T11:00:00.000Z" },
      ]),
    );
    expect(parts.map((p) => [p.price, p.size, Math.round(p.pct), Math.round(p.pnl)])).toEqual([
      [110, 0.4, 40, 4],
      [120, 0.2, 20, 4],
    ]);
  });
  it("counts shares against everything that went on, adds included", () => {
    const parts = takenParts(
      t([
        { kind: "add", price: 100, size: 1, time: "2026-01-01T09:00:00.000Z" },
        { kind: "partial", price: 110, size: 0.5, time: "2026-01-01T10:00:00.000Z" },
      ]),
    );
    expect(Math.round(parts[0].pct)).toBe(25);
  });
  it("has nothing for a trade with no partials", () => {
    expect(takenParts(t([]))).toEqual([]);
  });
});
