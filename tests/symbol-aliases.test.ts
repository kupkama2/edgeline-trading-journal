import { describe, expect, it } from "vitest";
import { aliasOf, resolveHlName } from "@shared/symbol-aliases";

const names = ["BTC", "ETH", "xyz:ANT", "vntl:ANTHROPIC", "io:ANTH", "flx:GOLD", "xyz:GOLD", "xyz:GOOGL"];

describe("symbol aliases", () => {
  it("maps a company name to its ticker", () => {
    expect(aliasOf("Anthropic")).toBe("ANT");
    expect(aliasOf(" google ")).toBe("GOOGL");
    expect(aliasOf("BTC")).toBe("BTC");
  });
  it("opens the xyz market for the name, the ticker or the full name", () => {
    expect(resolveHlName("ANTHROPIC", names)).toBe("xyz:ANT");
    expect(resolveHlName("anthropic", names)).toBe("xyz:ANT");
    expect(resolveHlName("ANT", names)).toBe("xyz:ANT");
    expect(resolveHlName("XYZ:ANT", names)).toBe("xyz:ANT");
    expect(resolveHlName("Alphabet", names)).toBe("xyz:GOOGL");
  });
  it("keeps an exact name on another book when typed in full", () => {
    expect(resolveHlName("VNTL:ANTHROPIC", names)).toBe("vntl:ANTHROPIC");
  });
  it("prefers the main book, then xyz", () => {
    expect(resolveHlName("btc", names)).toBe("BTC");
    expect(resolveHlName("GOLD", names)).toBe("xyz:GOLD");
  });
  it("finds nothing for an unknown name", () => {
    expect(resolveHlName("NOPE", names)).toBeNull();
    expect(resolveHlName("", names)).toBeNull();
  });
});
