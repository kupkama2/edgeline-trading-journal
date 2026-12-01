import { describe, expect, it } from "vitest";
import { callSheetUrl } from "../server/call-sheet";

describe("the Call Sheet link", () => {
  it("is absent until an address is set", () => {
    expect(callSheetUrl(undefined)).toBeNull();
    expect(callSheetUrl("   ")).toBeNull();
  });
  it("takes an https address as it is", () => {
    expect(callSheetUrl(" https://example.com/page/abc ")).toBe("https://example.com/page/abc");
  });
  it("refuses anything that is not a plain https link", () => {
    expect(callSheetUrl("http://example.com/page")).toBeNull();
    expect(callSheetUrl("javascript:alert(1)")).toBeNull();
    expect(callSheetUrl("https://me:secret@example.com/")).toBeNull();
    expect(callSheetUrl("not a link")).toBeNull();
  });
});
