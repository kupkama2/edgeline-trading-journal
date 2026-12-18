import { describe, expect, it } from "vitest";
import { SYMBOL_MARKS } from "../client/src/lib/symbol-marks";

describe("the bundled market marks", () => {
  it("has the majors, each a colour and a path", () => {
    for (const t of ["BTC", "ETH", "SOL", "NVDA"]) expect(SYMBOL_MARKS[t]).toBeTruthy();
    for (const [kind, color, path] of Object.values(SYMBOL_MARKS)) {
      expect([0, 1]).toContain(kind);
      expect(color).toMatch(/^#[0-9a-f]{6}$/);
      expect(path.length).toBeGreaterThan(20);
    }
  });
});
