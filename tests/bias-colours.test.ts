import { describe, expect, it } from "vitest";
import { hexToHsl } from "../client/src/lib/chart-theme";

describe("own bullish and bearish colours", () => {
  it("turns a picked colour into the theme's h s% l% form, and refuses anything else", () => {
    expect(hexToHsl("#ff0000")).toBe("0 100% 50%");
    expect(hexToHsl("#22c55e")).toBe("142 71% 45%");
    expect(hexToHsl("#9aa0ac")).toBe("220 10% 64%");
    expect(hexToHsl("#ffffff")).toBe("0 0% 100%");
    expect(hexToHsl("red")).toBeNull();
    expect(hexToHsl("#12345")).toBeNull();
  });
});
